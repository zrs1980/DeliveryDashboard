// ─── My Time — NetSuite + Supabase helpers for /api/my-time/* ────────────────
//
// Server-only. The access boundary and the "own time only" rule live in
// lib/my-time-access.ts; everything here takes the already-resolved employee id.
//
// ⚠ VERIFIED, NOT ASSUMED. NetSuite answers 204 to writes it then ignores (see
// /api/time-entries/approve). Every create and update is read back, and only
// reported as saved once NetSuite shows the entry, on this employee, with these
// hours.
//
// ⚠ ONLY NUMERIC VALUES ARE INTERPOLATED INTO SUITEQL. runSuiteQL substitutes
// `?` naively, so a memo containing "?" would corrupt the query. Memos only
// ever go to the REST record API as JSON.

import { runSuiteQL, runSuiteQLAll, postRecord, patchRecord, deleteRecord } from "@/lib/netsuite";
import { getSupabaseAdmin } from "@/lib/supabase";
import type { MyTimeEntry, MyTimeInput } from "@/lib/my-time-types";

if (typeof window !== "undefined") {
  throw new Error("lib/my-time.ts is server-only.");
}

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "2026-11-02" → "11/02/2026", the literal format the other timebill routes use. */
export function nsDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${m}/${d}/${y}`;
}

const isLockedLabel = (l: string) => ["approved", "rejected"].includes(l.trim().toLowerCase());

// ─── Reading ──────────────────────────────────────────────────────────────────

interface Row {
  id: string; trandate: string; project_id: string; project_name: string | null;
  task_id: string | null; memo: string | null; hours: string;
  isbillable: string | null; approval_label: string | null;
}

async function readRows(where: string): Promise<MyTimeEntry[]> {
  const rows = await runSuiteQLAll<Row>(`
    SELECT
      tb.id,
      TO_CHAR(tb.trandate, 'YYYY-MM-DD') AS trandate,
      tb.customer                        AS project_id,
      BUILTIN.DF(tb.customer)            AS project_name,
      tb.casetaskevent                   AS task_id,
      tb.memo,
      tb.hours,
      tb.isbillable,
      BUILTIN.DF(tb.approvalstatus)      AS approval_label
    FROM timebill tb
    WHERE tb.timetype = 'A' AND ${where}
    ORDER BY tb.trandate ASC, tb.id ASC
  `);

  // Task titles resolved separately (as in /api/time-entries) so a failure costs
  // the Task column, not the list. casetaskevent can also be a support case.
  const taskIds = [...new Set(rows.map(r => r.task_id).filter((t): t is string => !!t && /^\d+$/.test(t)))];
  const title: Record<string, string> = {};
  if (taskIds.length) {
    try {
      const ts = await runSuiteQLAll<{ id: string; title: string | null }>(
        `SELECT id, title FROM projecttask WHERE id IN (${taskIds.join(",")})`);
      for (const t of ts) title[t.id] = (t.title ?? "").trim();
      const caseIds = taskIds.filter(id => !(id in title));
      if (caseIds.length) {
        const cs = await runSuiteQLAll<{ id: string; casenumber: string | null; title: string | null }>(
          `SELECT id, casenumber, title FROM supportcase WHERE id IN (${caseIds.join(",")})`);
        for (const c of cs) title[c.id] = `Case #${c.casenumber ?? c.id}${c.title ? ` — ${c.title.trim()}` : ""}`;
      }
    } catch (err) {
      console.error("[my-time] task title lookup failed:", err);
    }
  }

  return rows.map(r => {
    const label = (r.approval_label ?? "").trim();
    return {
      id:             Number(r.id),
      date:           r.trandate,
      projectId:      Number(r.project_id),
      projectName:    (r.project_name ?? "").trim() || `Project ${r.project_id}`,
      taskId:         r.task_id ? Number(r.task_id) : null,
      taskName:       r.task_id ? (title[r.task_id] ?? null) : null,
      hours:          parseFloat(r.hours) || 0,
      memo:           (r.memo ?? "").trim(),
      isBillable:     r.isbillable === "T",
      approvalStatus: label || "Pending Approval",
      locked:         isLockedLabel(label),
    };
  });
}

/** The employee's own actual time between two inclusive ISO dates. */
export function readMyEntries(employeeId: number, from: string, to: string): Promise<MyTimeEntry[]> {
  return readRows(`
    tb.employee = ${Number(employeeId)}
    AND tb.trandate >= TO_DATE('${nsDate(from)}', 'MM/DD/YYYY')
    AND tb.trandate <= TO_DATE('${nsDate(to)}',   'MM/DD/YYYY')`);
}

/** One entry, only if it belongs to this employee. */
export async function readMyEntry(employeeId: number, id: number): Promise<MyTimeEntry | null> {
  const rows = await readRows(`tb.id = ${Number(id)} AND tb.employee = ${Number(employeeId)}`);
  return rows[0] ?? null;
}

// ─── Validation ───────────────────────────────────────────────────────────────

export function parseInput(raw: unknown): { input?: MyTimeInput; error?: string } {
  const o = (raw ?? {}) as Record<string, unknown>;
  const date      = String(o.date ?? "");
  const projectId = Number(o.projectId);
  const taskId    = Number(o.taskId);
  const hours     = Math.round(Number(o.hours) * 100) / 100;
  const memo      = String(o.memo ?? "").trim();

  if (!ISO_DATE.test(date) || isNaN(new Date(date + "T00:00:00").getTime())) return { error: "Date is missing" };
  if (!Number.isInteger(projectId) || projectId <= 0) return { error: "Project is missing" };
  if (!Number.isInteger(taskId) || taskId <= 0)       return { error: "Project task is missing" };
  if (!(hours > 0) || hours > 24)                     return { error: "Hours must be more than 0 and at most 24" };
  if (!memo)                                          return { error: "Description is missing" };
  if (memo.length > 4000)                             return { error: "Description is too long" };

  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 1024) : null);
  return {
    input: {
      date, projectId, taskId, hours, memo,
      isBillable:       o.isBillable === true,
      calendarEventId:  str(o.calendarEventId),
      recurringEventId: str(o.recurringEventId),
    },
  };
}

/**
 * The task must be on the project and be a leaf: NetSuite doesn't take time on
 * a summary task. Checked here so the error names the cause, rather than
 * surfacing whatever NetSuite says about it.
 */
export async function checkTask(projectId: number, taskId: number): Promise<string | null> {
  const [own, kids] = await Promise.all([
    runSuiteQL<{ id: string }>(`SELECT id FROM projecttask WHERE id = ? AND project = ?`, [taskId, projectId]),
    runSuiteQL<{ n: string }>(`SELECT COUNT(*) AS n FROM projecttask WHERE parent = ?`, [taskId]),
  ]);
  if (own.length === 0) return "That task isn't on the chosen project";
  if (Number(kids[0]?.n ?? 0) > 0) return "That task is a summary task — pick one of the tasks under it";
  return null;
}

/**
 * The service item from the employee's own latest entry on this task (else this
 * project). Copied so a billable entry carries the same item as the employee's
 * earlier ones; omitted when there is none, leaving NetSuite's own default.
 */
async function lastItem(employeeId: number, projectId: number, taskId: number): Promise<string | null> {
  try {
    const rows = await runSuiteQL<{ item: string | null; same_task: string }>(`
      SELECT tb.item, CASE WHEN tb.casetaskevent = ? THEN 1 ELSE 0 END AS same_task
      FROM timebill tb
      WHERE tb.employee = ? AND tb.customer = ? AND tb.timetype = 'A' AND tb.item IS NOT NULL
      ORDER BY same_task DESC, tb.trandate DESC
      FETCH FIRST 1 ROW ONLY
    `, [taskId, employeeId, projectId]);
    return rows[0]?.item ?? null;
  } catch (err) {
    console.error("[my-time] service item lookup failed (sending none):", err);
    return null;
  }
}

// ─── Writing ──────────────────────────────────────────────────────────────────

/** 1.5 → "1:30". Some accounts expose timebill.hours as a duration string. */
const hhmm = (h: number) => {
  const total = Math.round(h * 60);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/**
 * Write `fields` with hours as a number; if NetSuite rejects the hours value,
 * retry once with "H:MM". Not knowing which form this account takes, the first
 * real save settles it and the fallback costs nothing when it isn't needed.
 */
async function writeWithHours(
  write: (fields: Record<string, unknown>) => Promise<string | void>,
  fields: Record<string, unknown>,
  hours: number,
): Promise<string | void> {
  try {
    return await write({ ...fields, hours });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/\b400\b/.test(msg) && /hours|duration/i.test(msg)) {
      return await write({ ...fields, hours: hhmm(hours) });
    }
    throw err;
  }
}

function baseFields(input: MyTimeInput): Record<string, unknown> {
  return {
    tranDate:      input.date,
    customer:      { id: String(input.projectId) },
    caseTaskEvent: { id: String(input.taskId) },
    memo:          input.memo,
    isBillable:    input.isBillable,
  };
}

const sameHours = (a: number, b: number) => Math.abs(a - b) < 0.01;

/** Create one entry for this employee, then confirm NetSuite holds it. */
export async function createEntry(employeeId: number, input: MyTimeInput): Promise<MyTimeEntry> {
  const taskError = await checkTask(input.projectId, input.taskId);
  if (taskError) throw new Error(taskError);

  const item = await lastItem(employeeId, input.projectId, input.taskId);
  const fields = {
    ...baseFields(input),
    employee: { id: String(employeeId) },
    ...(item ? { item: { id: item } } : {}),
  };
  const newId = await writeWithHours(f => postRecord("timebill", f), fields, input.hours);
  const id = Number(newId);

  const saved = await readMyEntry(employeeId, id);
  if (!saved) throw new Error(`NetSuite returned entry ${id} but it can't be read back on your employee record`);
  if (!sameHours(saved.hours, input.hours)) {
    throw new Error(`NetSuite saved entry ${id} with ${saved.hours}h instead of ${input.hours}h — check it in NetSuite`);
  }
  return saved;
}

/** Change one of this employee's entries; refuses approved/rejected ones. */
export async function updateEntry(employeeId: number, id: number, input: MyTimeInput): Promise<MyTimeEntry> {
  const current = await readMyEntry(employeeId, id);
  if (!current) throw new Error("Entry not found on your employee record");
  if (current.locked) throw new Error(`Entry is ${current.approvalStatus} — it can't be changed from here`);

  if (current.taskId !== input.taskId || current.projectId !== input.projectId) {
    const taskError = await checkTask(input.projectId, input.taskId);
    if (taskError) throw new Error(taskError);
  }
  await writeWithHours(f => patchRecord("timebill", id, f), baseFields(input), input.hours);

  const saved = await readMyEntry(employeeId, id);
  if (!saved) throw new Error("Entry can't be read back after the update");
  const applied = sameHours(saved.hours, input.hours) && saved.date === input.date
    && saved.taskId === input.taskId && saved.memo === input.memo.trim();
  if (!applied) throw new Error("NetSuite accepted the update but the entry didn't change — its approval workflow may block edits. Change it in NetSuite.");
  return saved;
}

export async function removeEntry(employeeId: number, id: number): Promise<void> {
  const current = await readMyEntry(employeeId, id);
  if (!current) throw new Error("Entry not found on your employee record");
  if (current.locked) throw new Error(`Entry is ${current.approvalStatus} — it can't be deleted from here`);
  await deleteRecord("timebill", id);
  if (await readMyEntry(employeeId, id)) throw new Error("NetSuite accepted the delete but the entry is still there");
}

// ─── Calendar links (Supabase) ────────────────────────────────────────────────
//
// Tables from supabase/my-time-schema.sql. Optional: if they don't exist yet,
// entries still save; meetings just won't show as logged or pre-fill next week.

export async function linkEvent(email: string, input: MyTimeInput, timebillId: number): Promise<void> {
  const db = getSupabaseAdmin();
  try {
    if (input.calendarEventId) {
      const { error } = await db.from("my_time_event_links").upsert(
        { user_email: email, event_id: input.calendarEventId, timebill_id: timebillId },
        { onConflict: "user_email,event_id,timebill_id" });
      if (error) throw error;
    }
    if (input.recurringEventId) {
      const { error } = await db.from("my_time_series_defaults").upsert({
        user_email: email, recurring_event_id: input.recurringEventId,
        project_id: input.projectId, task_id: input.taskId, updated_at: new Date().toISOString(),
      }, { onConflict: "user_email,recurring_event_id" });
      if (error) throw error;
    }
  } catch (err) {
    console.error("[my-time] saving the calendar link failed (entry itself is saved):", err);
  }
}

export async function unlinkEntry(email: string, timebillId: number): Promise<void> {
  try {
    await getSupabaseAdmin().from("my_time_event_links").delete()
      .eq("user_email", email).eq("timebill_id", timebillId);
  } catch (err) {
    console.error("[my-time] removing the calendar link failed:", err);
  }
}
