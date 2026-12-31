import { runSuiteQL, runSuiteQLAll, patchRecord } from "@/lib/netsuite";
import { getStaffRoster, nameFor } from "@/lib/roster";

/**
 * Inline edits on the Support Cases tab: priority, status and assignee,
 * written to the NetSuite supportcase record through the integration user.
 *
 * ⚠ NetSuite answers 204 to a PATCH it then partly ignores, so every write is
 * read back with SuiteQL and compared field by field before it counts as saved.
 */

export interface CaseOption { id: string; name: string }

export interface CaseEditOptions {
  statuses: CaseOption[];
  priorities: CaseOption[];
  assignees: CaseOption[];
  /** Set when a list had to fall back to what existing cases already use. */
  notes: string[];
}

export interface CaseEditInput {
  statusId?: string;
  priorityId?: string;
  /** null = unassign. */
  assignedId?: string | null;
}

export interface CaseEditResult {
  id: string;
  status: string;
  statusId: string | null;
  priority: string;
  priorityId: string | null;
  assigned: string;
  assignedId: string | null;
  lastModified: string;
}

const isId = (v: unknown): v is string => typeof v === "string" && /^\d+$/.test(v);

/** Validates the PATCH body. Returns an error message or the clean input. */
export function parseCaseEdit(body: unknown): CaseEditInput | string {
  if (!body || typeof body !== "object") return "Body must be a JSON object";
  const b = body as Record<string, unknown>;
  const out: CaseEditInput = {};
  if (b.statusId !== undefined) {
    if (!isId(b.statusId)) return "statusId must be a numeric id";
    out.statusId = b.statusId;
  }
  if (b.priorityId !== undefined) {
    if (!isId(b.priorityId)) return "priorityId must be a numeric id";
    out.priorityId = b.priorityId;
  }
  if (b.assignedId !== undefined) {
    if (b.assignedId !== null && !isId(b.assignedId)) return "assignedId must be a numeric id or null";
    out.assignedId = b.assignedId as string | null;
  }
  if (Object.keys(out).length === 0) return "Nothing to change: send statusId, priorityId or assignedId";
  return out;
}

// ─── Options ──────────────────────────────────────────────────────────────────

const byName = (a: CaseOption, b: CaseOption) => a.name.localeCompare(b.name);

/**
 * The full list from the setup table, or — if that table can't be read by the
 * integration role — every value existing cases already carry. The fallback
 * can miss a value no case uses yet, so it is reported in `notes`.
 */
async function listOrDistinct(table: string, column: "status" | "priority", notes: string[]): Promise<CaseOption[]> {
  try {
    const rows = await runSuiteQLAll<{ id: string; name: string | null }>(
      `SELECT id, name FROM ${table} WHERE isinactive = 'F' ORDER BY id`,
    );
    if (rows.length > 0) return rows.map(r => ({ id: String(r.id), name: r.name ?? `#${r.id}` }));
  } catch (e) {
    console.warn(`[support-case-edit] ${table} unreadable, using values in use`, e);
  }
  notes.push(`${column} list is limited to values existing cases already use`);
  const rows = await runSuiteQLAll<{ id: string; name: string | null }>(`
    SELECT DISTINCT sc.${column} AS id, BUILTIN.DF(sc.${column}) AS name
    FROM supportcase sc
    WHERE sc.${column} IS NOT NULL
  `);
  return rows.map(r => ({ id: String(r.id), name: r.name ?? `#${r.id}` })).sort(byName);
}

/**
 * Assignees: active employees flagged as support reps — the only people
 * NetSuite accepts in supportcase.assigned. If the flag can't be queried the
 * whole active roster is offered and NetSuite's own error explains a refusal.
 */
async function listAssignees(notes: string[]): Promise<CaseOption[]> {
  try {
    const rows = await runSuiteQLAll<{ id: string; firstname: string | null; lastname: string | null; entityid: string | null }>(`
      SELECT id, firstname, lastname, entityid
      FROM employee
      WHERE issupportrep = 'T' AND isinactive = 'F'
    `);
    if (rows.length > 0) {
      return rows
        .map(r => ({ id: String(r.id), name: `${r.firstname ?? ""} ${r.lastname ?? ""}`.trim() || r.entityid || `#${r.id}` }))
        .sort(byName);
    }
  } catch (e) {
    console.warn("[support-case-edit] employee.issupportrep unreadable, offering the roster", e);
  }
  notes.push("assignee list is the whole staff roster; NetSuite only accepts support reps");
  const roster = await getStaffRoster();
  return roster.members
    .filter(m => !m.isInactive)
    .map(m => ({ id: String(m.id), name: m.name }))
    .sort(byName);
}

export async function fetchCaseEditOptions(): Promise<CaseEditOptions> {
  const notes: string[] = [];
  const [statuses, priorities, assignees] = await Promise.all([
    listOrDistinct("supportcasestatus", "status", notes),
    listOrDistinct("supportcasepriority", "priority", notes),
    listAssignees(notes),
  ]);
  return { statuses, priorities, assignees, notes };
}

// ─── Write ────────────────────────────────────────────────────────────────────

async function readCase(id: number): Promise<CaseEditResult | null> {
  const rows = await runSuiteQL<{
    id: string; status_id: string | null; status: string | null;
    priority_id: string | null; priority: string | null;
    assigned_id: string | null; lastmodifieddate: string;
  }>(`
    SELECT sc.id,
           sc.status AS status_id,   BUILTIN.DF(sc.status)   AS status,
           sc.priority AS priority_id, BUILTIN.DF(sc.priority) AS priority,
           sc.assigned AS assigned_id,
           sc.lastmodifieddate
    FROM supportcase sc
    WHERE sc.id = ?
  `, [id]);
  const r = rows[0];
  if (!r) return null;
  const roster = await getStaffRoster();
  const str = (v: string | null) => (v == null || v === "" ? null : String(v));
  return {
    id: String(r.id),
    statusId: str(r.status_id),
    status: r.status || "Unknown",
    priorityId: str(r.priority_id),
    priority: r.priority || "—",
    assignedId: str(r.assigned_id),
    // Same naming as /api/cases so the row reads the same after a reload.
    assigned: r.assigned_id ? nameFor(roster, parseInt(r.assigned_id)) : "Unassigned",
    lastModified: r.lastmodifieddate,
  };
}

export class CaseEditError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function updateCase(id: number, input: CaseEditInput): Promise<CaseEditResult> {
  const fields: Record<string, unknown> = {};
  if (input.statusId)   fields.status   = { id: input.statusId };
  if (input.priorityId) fields.priority = { id: input.priorityId };
  if (input.assignedId !== undefined) fields.assigned = input.assignedId ? { id: input.assignedId } : null;

  const before = await readCase(id);
  if (!before) throw new CaseEditError(`Case ${id} not found`, 404);

  await patchRecord("supportcase", id, fields);

  const after = await readCase(id);
  if (!after) throw new CaseEditError(`Case ${id} disappeared after the update`, 502);

  const ignored: string[] = [];
  if (input.statusId   && after.statusId   !== input.statusId)   ignored.push("status");
  if (input.priorityId && after.priorityId !== input.priorityId) ignored.push("priority");
  if (input.assignedId !== undefined && after.assignedId !== (input.assignedId ?? null)) ignored.push("assignee");
  if (ignored.length) {
    throw new CaseEditError(
      `NetSuite accepted the update but did not apply the ${ignored.join(", ")} change. ` +
      `Check the case in NetSuite (a workflow or a required field may be blocking it).`,
      502,
    );
  }
  return after;
}
