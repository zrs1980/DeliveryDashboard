"use client";
import { useState, useEffect, useMemo, useCallback } from "react";
import { useSession } from "next-auth/react";
import { C, STATUS_STYLES } from "@/lib/constants";
import { LinkBtn } from "@/components/ui/LinkBtn";
import { NotesPanel } from "@/components/dashboard/NotesPanel";
import { isBlocked, isClientPending, isMilestone, isDone, isCancelled, taskBucket, startOfToday, deriveTaskRollup, type CUStatus } from "@/lib/clickup";
import { PostToSlackModal } from "@/components/dashboard/PostToSlackModal";
import { DeliverablesReportModal } from "@/components/dashboard/DeliverablesReportModal";
import { CreateTaskModal } from "@/components/dashboard/CreateTaskModal";
import { TaskCommentsModal } from "@/components/dashboard/TaskCommentsModal";
import { TaskDescriptionModal, taskDescription } from "@/components/dashboard/TaskDescriptionModal";
import { TaskCasesTable, isOpenCase, samePerson, caseMatchesProject, casePriorityRank, type TaskCase } from "@/components/dashboard/TaskCases";
import type { Project, CUTask, ProjectNote } from "@/lib/types";

// ─── Types ────────────────────────────────────────────────────────────────────

type TabId = "overdue" | "this_week" | "next_week" | "upcoming" | "milestones" | "blocked" | "client" | "cases";

/**
 * Accepts an updater as well as a plain array. The status dropdown writes twice
 * for one edit — optimistically, then again with whatever ClickUp reports back —
 * and a plain array built from the render-time `projects` would make the second
 * write discard the first, along with any other edit made in between.
 */
type ProjectsUpdate = Project[] | ((prev: Project[]) => Project[]);

interface Props {
  projects: Project[];
  onProjectsChange: (updated: ProjectsUpdate) => void;
  initialTab?: TabId;
  /** NetSuite support cases (the page's /api/cases load) for the Cases sub-tab. */
  cases?: TaskCase[];
  casesError?: string | null;
}

interface TaskRow {
  task: CUTask;
  project: Project;
}

/** An inline title / priority / due-date / assignee edit. Omitted = unchanged, null = clear. */
interface TaskFieldsPatch {
  name?:      string;
  priority?:  number | null;
  dueDate?:   number | null;
  /** The full new assignee list; changeFields turns it into ClickUp's add/rem delta. */
  assignees?: CUTask["assignees"];
}

// ─── Tab definitions ──────────────────────────────────────────────────────────

const TAB_DEFS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: "overdue",    label: "Overdue",    icon: "🔴" },
  { id: "this_week",  label: "This Week",  icon: "📅" },
  { id: "next_week",  label: "Next Week",  icon: "📆" },
  { id: "upcoming",   label: "Upcoming",   icon: "🗓" },
  { id: "milestones", label: "Milestones", icon: "★" },
  { id: "blocked",    label: "Blocked",    icon: "⚠" },
  { id: "client",     label: "Client",     icon: "🤝" },
  // NetSuite support cases, not ClickUp tasks — filterForTab returns none for it.
  { id: "cases",      label: "Cases",      icon: "🎫" },
];

/** Case priority filter — NetSuite's three, matched on casePriorityRank. */
const CASE_PRIORITY_OPTIONS = [
  { value: "1",    label: "High" },
  { value: "2",    label: "Medium" },
  { value: "3",    label: "Low" },
  { value: "none", label: "No priority" },
];

/** Lists per /api/clickup/statuses request (the route caps at 40). */
const STATUS_LISTS_PER_REQUEST = 10;

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * The timeline sub-tab a task sits under, by due date. taskBucket never calls a
 * done task overdue (right for the overdue badge), which would drop every
 * past-due done task into This Week; with "Show Done" ticked it belongs under
 * Overdue, where its due date puts it.
 *
 * A task due earlier THIS week (Mon–today) stays under This Week, done or not:
 * only tasks due before this Monday count as Overdue here. Its date still shows
 * red, from taskBucket.
 */
function timelineBucket(task: CUTask) {
  if (task.due_date) {
    const due = parseInt(task.due_date);
    const mon = new Date();
    mon.setHours(0, 0, 0, 0);
    mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
    if (due >= mon.getTime() && due < startOfToday()) return "this_week";
  }
  if (isDone(task) && task.due_date && parseInt(task.due_date) < startOfToday()) return "overdue";
  return taskBucket(task);
}

/**
 * Done tasks are hidden on every sub-tab unless the "Show Done" box is ticked,
 * and cancelled tasks unless "Show Cancelled" is.
 */
function filterForTab(rows: TaskRow[], tabId: TabId, showDone: boolean, showCancelled: boolean): TaskRow[] {
  const shown = (task: CUTask) =>
    (showDone || !isDone(task)) && (showCancelled || !isCancelled(task));
  switch (tabId) {
    case "overdue":
      return rows.filter(({ task }) => timelineBucket(task) === "overdue" && shown(task));
    case "this_week":
      return rows.filter(({ task }) => timelineBucket(task) === "this_week" && shown(task));
    case "next_week":
      return rows.filter(({ task }) => timelineBucket(task) === "next_week" && shown(task));
    case "upcoming":
      return rows.filter(({ task }) => timelineBucket(task) === "upcoming" && shown(task));
    case "milestones":
      return rows.filter(({ task }) => isMilestone(task) && shown(task));
    case "blocked":
      return rows.filter(({ task }) => isBlocked(task) && shown(task));
    case "client":
      return rows.filter(({ task }) => isClientPending(task) && shown(task));
    default:
      return [];
  }
}

function formatDue(dueDateMs: string | null): string {
  if (!dueDateMs) return "—";
  return new Date(parseInt(dueDateMs)).toLocaleDateString("en-AU", {
    day: "numeric",
    month: "short",
  });
}

function firstName(username: string): string {
  return username.split(" ")[0] ?? username;
}

// ─── Sorting ──────────────────────────────────────────────────────────────────

type SortKey = "status" | "priority" | "task" | "client" | "assignees" | "due" | "scheduled";
type SortDir = "asc" | "desc";

/** The table's order until a header is clicked (and after a third click). */
const DEFAULT_SORT_KEY: SortKey = "priority";

/**
 * Fixed rather than built from the loaded tasks (unlike the status filter):
 * ClickUp's four priorities are the same on every list, and "No priority" is
 * the one most worth finding.
 */
const PRIORITY_OPTIONS = [
  { value: "1",    label: "Urgent" },
  { value: "2",    label: "High" },
  { value: "3",    label: "Normal" },
  { value: "4",    label: "Low" },
  { value: "none", label: "No priority" },
];

/** ClickUp's rank, 1 = urgent … 4 = low. Null when no priority is set. */
function priorityRank(task: CUTask): number | null {
  const n = parseInt(task.priority?.orderindex ?? "");
  return isNaN(n) ? null : n;
}

/**
 * The value a column sorts on. Null means "no value" — those rows go LAST in
 * both directions, so flipping a sort never buries the tasks that have one
 * under a block of blanks.
 */
function sortValue(row: TaskRow, key: SortKey, scheduledMap: Map<string, string>): string | number | null {
  const { task, project } = row;
  switch (key) {
    case "status":    return statusLabel(task.status.status).toLowerCase();
    case "priority":  return priorityRank(task);
    case "task":      return task.name.toLowerCase();
    case "client":    return project.client.toLowerCase() || null;
    case "assignees": return task.assignees.map(a => firstName(a.username)).join(", ").toLowerCase() || null;
    case "due":       return task.due_date ? parseInt(task.due_date) : null;
    case "scheduled": {
      const s = scheduledMap.get(task.id);
      return s ? new Date(s).getTime() : null;
    }
  }
}

function sortRows(rows: TaskRow[], key: SortKey, dir: SortDir, scheduledMap: Map<string, string>): TaskRow[] {
  const sign = dir === "asc" ? 1 : -1;
  // Decorate once rather than recomputing values inside the comparator.
  return rows
    .map((row, i) => ({ row, i, v: sortValue(row, key, scheduledMap) }))
    .sort((a, b) => {
      if (a.v === null && b.v === null) return a.i - b.i;
      if (a.v === null) return 1;
      if (b.v === null) return -1;
      const c = typeof a.v === "number" && typeof b.v === "number"
        ? a.v - b.v
        : String(a.v).localeCompare(String(b.v));
      return c !== 0 ? c * sign : a.i - b.i;   // ties keep their original order
    })
    .map(d => d.row);
}

// ─── Priority ─────────────────────────────────────────────────────────────────

/**
 * ClickUp's four priorities as its API writes them back — used to update the row
 * optimistically before the response lands. Colours are ClickUp's defaults, so
 * the flag reads as it does there; not a RAG signal — the label carries meaning.
 */
const CU_PRIORITIES: Record<number, NonNullable<CUTask["priority"]>> = {
  1: { id: "1", priority: "urgent", color: "#f50000", orderindex: "1" },
  2: { id: "2", priority: "high",   color: "#f8ae00", orderindex: "2" },
  3: { id: "3", priority: "normal", color: "#6fddff", orderindex: "3" },
  4: { id: "4", priority: "low",    color: "#d8d8d8", orderindex: "4" },
};

/** The flag, editable in place: a native <select> styled as the flag and label. */
function PrioritySelect({
  task,
  saving,
  onChange,
}: {
  task: CUTask;
  saving: boolean;
  onChange: (next: number | null) => void;
}) {
  const rank = priorityRank(task);
  const p    = task.priority;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 3, whiteSpace: "nowrap" }}>
      <span style={{ color: p?.color || C.mid, fontSize: 12 }}>⚑</span>
      <select
        value={rank ?? ""}
        disabled={saving}
        onChange={e => onChange(e.target.value ? parseInt(e.target.value) : null)}
        title={saving ? "Saving…" : "Change priority in ClickUp"}
        style={{
          appearance: "none",
          WebkitAppearance: "none",
          border: "1px solid transparent",
          borderRadius: 3,
          background: "transparent",
          padding: "1px 3px",
          fontSize: 11,
          fontFamily: C.font,
          color: rank ? C.textMid : C.textSub,
          cursor: saving ? "wait" : "pointer",
          opacity: saving ? 0.55 : 1,
        }}
        onMouseEnter={e => { e.currentTarget.style.borderColor = C.border; }}
        onMouseLeave={e => { e.currentTarget.style.borderColor = "transparent"; }}
      >
        <option value="">—</option>
        {PRIORITY_OPTIONS.filter(o => o.value !== "none").map(o => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </span>
  );
}

// ─── Due date ─────────────────────────────────────────────────────────────────

function pad2(n: number): string { return String(n).padStart(2, "0"); }

/** Unix-ms string → local "YYYY-MM-DD" for <input type="date">. Local, never toISOString. */
function dueInputValue(dueDateMs: string | null): string {
  if (!dueDateMs) return "";
  const d = new Date(parseInt(dueDateMs));
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Local "YYYY-MM-DD" → Unix ms at local NOON. Noon rather than midnight so the
 * date reads the same in ClickUp for anyone within ±11h of the person who set it.
 */
function dueFromInput(value: string): number | null {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return new Date(parseInt(m[1]), parseInt(m[2]) - 1, parseInt(m[3]), 12).getTime();
}

/**
 * The due date, editable in place. Shows the short date as before; clicking it
 * opens the browser's date picker. Clearing the picker removes the due date.
 */
function DueDateInput({
  task,
  saving,
  overdue,
  onChange,
}: {
  task: CUTask;
  saving: boolean;
  overdue: boolean;
  onChange: (next: number | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const color = overdue ? C.red : C.textMid;

  if (!editing) {
    return (
      <button
        type="button"
        disabled={saving}
        onClick={() => setEditing(true)}
        title={saving ? "Saving…" : "Change due date in ClickUp"}
        style={{
          background: "none",
          border: "1px solid transparent",
          borderRadius: 3,
          padding: "1px 4px",
          margin: "0 -4px",
          fontSize: 12,
          fontFamily: C.font,
          fontWeight: overdue ? 600 : 400,
          color,
          cursor: saving ? "wait" : "pointer",
          opacity: saving ? 0.55 : 1,
          whiteSpace: "nowrap",
        }}
        onMouseEnter={e => { e.currentTarget.style.borderColor = C.border; }}
        onMouseLeave={e => { e.currentTarget.style.borderColor = "transparent"; }}
      >
        {formatDue(task.due_date)}
      </button>
    );
  }

  const current = dueInputValue(task.due_date);
  // Commit on blur rather than on every change: typing a date into the field
  // fires change events for each partial value, and each would be a ClickUp write.
  return (
    <input
      type="date"
      autoFocus
      defaultValue={current}
      onBlur={e => {
        setEditing(false);
        const v = e.target.value;
        if (v === current) return;
        onChange(v ? dueFromInput(v) : null);
      }}
      onKeyDown={e => {
        if (e.key === "Enter")  e.currentTarget.blur();
        if (e.key === "Escape") { e.currentTarget.value = current; e.currentTarget.blur(); }
      }}
      style={{
        fontSize: 11,
        fontFamily: C.font,
        padding: "1px 3px",
        border: `1px solid ${C.blue}`,
        borderRadius: 3,
        color: C.text,
        background: C.surface,
      }}
    />
  );
}

// ─── AssigneeEditor ──────────────────────────────────────────────────────────

type Assignee = CUTask["assignees"][number];

/**
 * Members per ClickUp list, shared by every row on that list. A failed lookup
 * is dropped from the cache so the next open retries.
 */
const listMembersCache = new Map<string, Promise<Assignee[]>>();

function loadListMembers(listId: string): Promise<Assignee[]> {
  let p = listMembersCache.get(listId);
  if (!p) {
    p = fetch(`/api/clickup/tasks?listId=${encodeURIComponent(listId)}&members=only`)
      .then(async r => {
        const d = await r.json();
        if (!r.ok) throw new Error(d?.error ?? `Request failed (${r.status})`);
        return (d.members ?? []).map((m: { id: number; username: string }) => ({ id: m.id, username: m.username, color: "" }));
      });
    p.catch(() => listMembersCache.delete(listId));
    listMembersCache.set(listId, p);
  }
  return p;
}

/**
 * The assignees, editable in place. Clicking opens a tick list of the task's
 * ClickUp list members; nothing is written until Save, so ticking three people
 * is one ClickUp write rather than three.
 */
function AssigneeEditor({
  task,
  saving,
  onChange,
}: {
  task: CUTask;
  saving: boolean;
  onChange: (next: Assignee[]) => void;
}) {
  const [pos, setPos]         = useState<{ top: number; left: number } | null>(null);
  const [members, setMembers] = useState<Assignee[] | null>(null);
  const [error, setError]     = useState<string | null>(null);
  const [picked, setPicked]   = useState<number[]>([]);
  const [query, setQuery]     = useState("");

  const names = task.assignees.map(a => firstName(a.username)).join(", ");

  const open = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    // Keep the panel on screen when the column sits near the right edge.
    setPos({ top: r.bottom + 2, left: Math.min(r.left, window.innerWidth - 270) });
    setPicked(task.assignees.map(a => a.id));
    setQuery("");
    setError(null);
    const listId = task.list?.id;
    if (!listId) { setError("This task has no ClickUp list id."); return; }
    loadListMembers(listId)
      .then(setMembers)
      .catch(err => setError(err instanceof Error ? err.message : "Couldn't load list members"));
  };

  const save = () => {
    setPos(null);
    const before = task.assignees.map(a => a.id).sort().join(",");
    if ([...picked].sort().join(",") === before) return;
    // Current assignees who aren't list members (e.g. guests) still need a name.
    const known = new Map([...task.assignees, ...(members ?? [])].map(a => [a.id, a]));
    onChange(picked.map(id => known.get(id)).filter((a): a is Assignee => !!a));
  };

  // Members plus anyone already assigned who isn't on the member list, so they
  // can still be un-ticked.
  const options = useMemo(() => {
    const all = [...(members ?? [])];
    for (const a of task.assignees) if (!all.some(m => m.id === a.id)) all.push(a);
    const q = query.trim().toLowerCase();
    return q ? all.filter(m => m.username.toLowerCase().includes(q)) : all;
  }, [members, task.assignees, query]);

  return (
    <>
      <button
        type="button"
        disabled={saving}
        onClick={open}
        title={saving ? "Saving…" : "Change assignees in ClickUp"}
        style={{
          background: "none", border: "1px solid transparent", borderRadius: 3,
          padding: "1px 4px", margin: "0 -4px", fontSize: 12, fontFamily: C.font,
          color: names ? C.textMid : C.textSub, cursor: saving ? "wait" : "pointer",
          opacity: saving ? 0.55 : 1, whiteSpace: "nowrap", textAlign: "left",
        }}
        onMouseEnter={e => { e.currentTarget.style.borderColor = C.border; }}
        onMouseLeave={e => { e.currentTarget.style.borderColor = "transparent"; }}
      >
        {names || "—"}
      </button>

      {pos && (
        <>
          {/* Click outside = cancel. */}
          <div onClick={() => setPos(null)} style={{ position: "fixed", inset: 0, zIndex: 60 }} />
          <div
            onKeyDown={e => { if (e.key === "Escape") setPos(null); }}
            style={{
              position: "fixed", top: pos.top, left: pos.left, zIndex: 61, width: 260,
              background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6,
              boxShadow: C.shMd, fontFamily: C.font, fontSize: 12, color: C.text,
            }}
          >
            <div style={{ padding: 6, borderBottom: `1px solid ${C.border}` }}>
              <input
                autoFocus
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); save(); } }}
                placeholder="Search people…"
                style={{
                  width: "100%", boxSizing: "border-box", padding: "4px 6px", fontSize: 12,
                  fontFamily: C.font, border: `1px solid ${C.border}`, borderRadius: 4,
                }}
              />
            </div>
            <div style={{ maxHeight: 220, overflowY: "auto" }}>
              {error && <div style={{ padding: "6px 8px", color: C.red }}>{error}</div>}
              {!error && !members && <div style={{ padding: "6px 8px", color: C.textSub }}>Loading members…</div>}
              {members && options.length === 0 && (
                <div style={{ padding: "6px 8px", color: C.textSub }}>No matching members.</div>
              )}
              {members && options.map(m => (
                <label
                  key={m.id}
                  style={{
                    display: "flex", alignItems: "center", gap: 8, padding: "5px 8px", cursor: "pointer",
                    background: picked.includes(m.id) ? C.blueBg : "transparent",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={picked.includes(m.id)}
                    onChange={() => setPicked(prev => prev.includes(m.id) ? prev.filter(x => x !== m.id) : [...prev, m.id])}
                  />
                  {m.username}
                </label>
              ))}
            </div>
            <div style={{
              display: "flex", justifyContent: "flex-end", gap: 6,
              padding: 6, borderTop: `1px solid ${C.border}`,
            }}>
              <button
                onClick={() => setPos(null)}
                style={{
                  padding: "3px 10px", fontSize: 12, borderRadius: 4, cursor: "pointer", fontFamily: C.font,
                  border: `1px solid ${C.border}`, background: C.surface, color: C.textMid,
                }}
              >
                Cancel
              </button>
              <button
                onClick={save}
                disabled={!members}
                style={{
                  padding: "3px 10px", fontSize: 12, fontWeight: 700, borderRadius: 4, fontFamily: C.font,
                  border: "none", background: members ? C.blue : C.textSub, color: "#fff",
                  cursor: members ? "pointer" : "not-allowed",
                }}
              >
                Save
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}

// ─── Bulk edit ───────────────────────────────────────────────────────────────

type AssigneeMode = "add" | "remove" | "replace";

/** One edit for every ticked task. Omitted = unchanged; priority / dueDate null = clear. */
interface BulkPatch {
  status?:    string;
  priority?:  number | null;
  dueDate?:   number | null;
  assignees?: { mode: AssigneeMode; people: Assignee[] };
}

/**
 * The bar shown above the table while tasks are ticked. Each field starts at
 * "no change"; Apply sends only the ones that were set.
 *
 * Status options are the union of the ticked tasks' lists' statuses — lists
 * don't all share one set, so a status missing from some lists is marked and
 * those tasks are skipped rather than failing in ClickUp.
 */
function BulkEditBar({
  rows,
  statusesByList,
  busy,
  onApply,
  onClear,
}: {
  rows: TaskRow[];
  statusesByList: Record<string, CUStatus[]>;
  busy: boolean;
  /** Resolves false when nothing was sent (e.g. the confirm was cancelled). */
  onApply: (patch: BulkPatch) => Promise<boolean>;
  onClear: () => void;
}) {
  const [status, setStatus]     = useState("");
  // "" = no change, "clear" = remove the priority, "1"–"4" = ClickUp's rank.
  const [priority, setPriority] = useState("");
  const [due, setDue]           = useState("");
  const [clearDue, setClearDue] = useState(false);
  const [mode, setMode]         = useState<AssigneeMode>("add");
  const [people, setPeople]     = useState<Assignee[]>([]);
  const [pickerPos, setPickerPos] = useState<{ top: number; left: number } | null>(null);
  const [members, setMembers]   = useState<Assignee[] | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [query, setQuery]       = useState("");

  const listIds = useMemo(
    () => Array.from(new Set(rows.map(r => r.task.list?.id).filter((id): id is string => !!id))),
    [rows],
  );

  const statusOptions = useMemo(() => {
    const byKey = new Map<string, { status: string; order: number; lists: number }>();
    let known = 0;
    for (const id of listIds) {
      const list = statusesByList[id];
      if (!list?.length) continue;
      known++;
      for (const s of list) {
        const key = s.status.toLowerCase();
        const cur = byKey.get(key);
        if (cur) { cur.lists++; cur.order = Math.min(cur.order, s.orderindex); }
        else byKey.set(key, { status: s.status, order: s.orderindex, lists: 1 });
      }
    }
    return Array.from(byKey.values())
      .sort((a, b) => a.order - b.order || a.status.localeCompare(b.status))
      .map(o => ({ value: o.status, label: statusLabel(o.status) + (o.lists < known ? " (not on every list)" : "") }));
  }, [listIds, statusesByList]);

  const openPicker = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setPickerPos({ top: r.bottom + 2, left: Math.min(r.left, window.innerWidth - 270) });
    setQuery("");
    setMemberError(null);
    setMembers(null);
    Promise.all(listIds.map(loadListMembers))
      .then(lists => {
        // Members of any ticked task's list, plus anyone already assigned (e.g.
        // guests), so Remove can reach them too.
        const all = new Map<number, Assignee>();
        for (const m of lists.flat()) all.set(m.id, m);
        for (const r of rows) for (const a of r.task.assignees) if (!all.has(a.id)) all.set(a.id, a);
        setMembers(Array.from(all.values()).sort((a, b) => a.username.localeCompare(b.username)));
      })
      .catch(err => setMemberError(err instanceof Error ? err.message : "Couldn't load list members"));
  };

  const togglePerson = (m: Assignee) =>
    setPeople(prev => prev.some(p => p.id === m.id) ? prev.filter(p => p.id !== m.id) : [...prev, m]);

  const shownMembers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (members ?? []).filter(m => !q || m.username.toLowerCase().includes(q));
  }, [members, query]);

  const patch: BulkPatch = {};
  if (status) patch.status = status;
  if (priority) patch.priority = priority === "clear" ? null : parseInt(priority);
  if (clearDue) patch.dueDate = null;
  else if (due) { const ms = dueFromInput(due); if (ms) patch.dueDate = ms; }
  if (people.length) patch.assignees = { mode, people };
  const hasChange = Object.keys(patch).length > 0;

  const apply = async () => {
    if (!(await onApply(patch))) return;
    setStatus(""); setPriority(""); setDue(""); setClearDue(false); setPeople([]); setMode("add");
  };

  const label: React.CSSProperties = {
    fontSize: 10, fontWeight: 700, color: C.textSub, textTransform: "uppercase",
    letterSpacing: "0.04em", marginRight: 5,
  };
  const ctl: React.CSSProperties = {
    fontSize: 12, padding: "3px 6px", borderRadius: 5, border: `1px solid ${C.border}`,
    background: C.surface, color: C.text, fontFamily: C.font,
  };
  const n = rows.length;

  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap",
      background: C.blueBg, border: `1px solid ${C.blueBd}`, borderTop: "none",
      padding: "8px 12px", fontSize: 12, color: C.text,
    }}>
      <span style={{ fontWeight: 700, color: C.blue }}>{n} task{n === 1 ? "" : "s"} selected</span>

      <span style={{ display: "flex", alignItems: "center" }}>
        <span style={label}>Status</span>
        <select value={status} disabled={busy} onChange={e => setStatus(e.target.value)} style={ctl}>
          <option value="">— no change —</option>
          {statusOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </span>

      <span style={{ display: "flex", alignItems: "center" }}>
        <span style={label}>Priority</span>
        <select value={priority} disabled={busy} onChange={e => setPriority(e.target.value)} style={ctl}>
          <option value="">— no change —</option>
          {PRIORITY_OPTIONS.filter(o => o.value !== "none").map(o => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
          <option value="clear">Clear priority</option>
        </select>
      </span>

      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ ...label, marginRight: 0 }}>Due</span>
        <input
          type="date"
          value={due}
          disabled={busy || clearDue}
          onChange={e => setDue(e.target.value)}
          style={{ ...ctl, opacity: clearDue ? 0.5 : 1 }}
        />
        <label style={{ display: "flex", alignItems: "center", gap: 4, color: C.textMid, cursor: "pointer" }}>
          <input type="checkbox" checked={clearDue} disabled={busy} onChange={e => setClearDue(e.target.checked)} />
          Clear
        </label>
      </span>

      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ ...label, marginRight: 0 }}>Assignees</span>
        <select value={mode} disabled={busy} onChange={e => setMode(e.target.value as AssigneeMode)} style={ctl}>
          <option value="add">Add</option>
          <option value="remove">Remove</option>
          <option value="replace">Replace with</option>
        </select>
        <button
          type="button"
          disabled={busy || listIds.length === 0}
          onClick={openPicker}
          title={people.map(p => p.username).join(", ") || "Choose people"}
          style={{ ...ctl, cursor: "pointer", maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {people.length ? people.map(p => firstName(p.username)).join(", ") : "Choose people…"}
        </button>
      </span>

      <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
        <button
          type="button"
          onClick={apply}
          disabled={busy || !hasChange}
          style={{
            padding: "4px 12px", fontSize: 12, fontWeight: 700, borderRadius: 5, border: "none",
            fontFamily: C.font, color: "#fff",
            background: busy || !hasChange ? C.textSub : C.blue,
            cursor: busy ? "wait" : hasChange ? "pointer" : "not-allowed",
          }}
        >
          {busy ? "Updating…" : `Update ${n} task${n === 1 ? "" : "s"}`}
        </button>
        <button
          type="button"
          onClick={onClear}
          disabled={busy}
          style={{ background: "none", border: "none", color: C.textMid, cursor: "pointer", fontSize: 12, fontFamily: C.font, textDecoration: "underline" }}
        >
          Clear selection
        </button>
      </span>

      {pickerPos && (
        <>
          <div onClick={() => setPickerPos(null)} style={{ position: "fixed", inset: 0, zIndex: 60 }} />
          <div
            onKeyDown={e => { if (e.key === "Escape") setPickerPos(null); }}
            style={{
              position: "fixed", top: pickerPos.top, left: pickerPos.left, zIndex: 61, width: 260,
              background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6,
              boxShadow: C.shMd, fontFamily: C.font, fontSize: 12, color: C.text,
            }}
          >
            <div style={{ padding: 6, borderBottom: `1px solid ${C.border}` }}>
              <input
                autoFocus
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Search people…"
                style={{
                  width: "100%", boxSizing: "border-box", padding: "4px 6px", fontSize: 12,
                  fontFamily: C.font, border: `1px solid ${C.border}`, borderRadius: 4,
                }}
              />
            </div>
            <div style={{ maxHeight: 220, overflowY: "auto" }}>
              {memberError && <div style={{ padding: "6px 8px", color: C.red }}>{memberError}</div>}
              {!memberError && !members && <div style={{ padding: "6px 8px", color: C.textSub }}>Loading members…</div>}
              {members && shownMembers.length === 0 && (
                <div style={{ padding: "6px 8px", color: C.textSub }}>No matching members.</div>
              )}
              {members && shownMembers.map(m => {
                const on = people.some(p => p.id === m.id);
                return (
                  <label
                    key={m.id}
                    style={{
                      display: "flex", alignItems: "center", gap: 8, padding: "5px 8px", cursor: "pointer",
                      background: on ? C.blueBg : "transparent",
                    }}
                  >
                    <input type="checkbox" checked={on} onChange={() => togglePerson(m)} />
                    {m.username}
                  </label>
                );
              })}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", padding: 6, borderTop: `1px solid ${C.border}` }}>
              <button
                onClick={() => setPickerPos(null)}
                style={{
                  padding: "3px 10px", fontSize: 12, fontWeight: 700, borderRadius: 4, fontFamily: C.font,
                  border: "none", background: C.blue, color: "#fff", cursor: "pointer",
                }}
              >
                Done
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Runs `fn` over `items`, at most `limit` at a time — ClickUp allows ~100 calls a minute. */
async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

// ─── StatusBadge ─────────────────────────────────────────────────────────────

/** Badge colours, falling back to neutral for a status STATUS_STYLES doesn't know. */
function statusStyle(status: string) {
  return STATUS_STYLES[status.toLowerCase()]
    ?? { bg: C.alt, color: C.textMid, bd: C.border, label: statusLabel(status) };
}

/**
 * Display form of a status name.
 *
 * ClickUp stores these lower-case ("in progress", "requires ns support") and
 * these lists carry 19 of them, so the raw values make for an unreadable
 * dropdown. STATUS_STYLES supplies a proper label for the seven it knows;
 * everything else is title-cased rather than shown as ClickUp stores it.
 */
function statusLabel(status: string): string {
  const known = STATUS_STYLES[status.toLowerCase()];
  if (known) return known.label;
  return status.replace(/\b[a-z]/g, ch => ch.toUpperCase());
}

function StatusBadge({ status }: { status: string }) {
  const sty = statusStyle(status);
  return (
    <span style={{
      display: "inline-block",
      fontSize: 10,
      fontWeight: 600,
      borderRadius: 3,
      padding: "1px 5px",
      background: sty.bg,
      color: sty.color,
      border: `1px solid ${sty.bd}`,
      whiteSpace: "nowrap",
    }}>
      {sty.label}
    </span>
  );
}

// ─── StatusSelect — the badge, editable in place ─────────────────────────────

/**
 * Renders as the same coloured badge, but is a native <select> so the whole
 * cell is the hit target and keyboard/screen-reader behaviour comes for free.
 *
 * Falls back to a read-only badge when the list's statuses haven't loaded (or
 * failed to load): offering an empty dropdown would imply the task cannot be
 * moved, when in fact we just don't know the options yet.
 */
function StatusSelect({
  task,
  statuses,
  saving,
  onChange,
}: {
  task:     CUTask;
  statuses: CUStatus[] | undefined;
  saving:   boolean;
  onChange: (next: string) => void;
}) {
  const current = task.status.status;
  const sty     = statusStyle(current);

  if (!statuses || statuses.length === 0) {
    return <StatusBadge status={current} />;
  }

  // ClickUp is case-insensitive about status names but echoes its own casing.
  // Match case-insensitively so the select doesn't fall to a blank value when
  // the task carries "In Review" and the list defines "in review".
  const match = statuses.find(s => s.status.toLowerCase() === current.toLowerCase());

  return (
    <select
      value={match?.status ?? ""}
      disabled={saving}
      onChange={e => { if (e.target.value) onChange(e.target.value); }}
      title={saving ? "Saving…" : `${current} — change to update ClickUp`}
      style={{
        appearance:   "none",
        WebkitAppearance: "none",
        maxWidth:     "100%",
        fontSize:     10,
        fontWeight:   600,
        fontFamily:   C.font,
        borderRadius: 3,
        padding:      "1px 5px",
        background:   sty.bg,
        color:        sty.color,
        border:       `1px solid ${sty.bd}`,
        cursor:       saving ? "wait" : "pointer",
        opacity:      saving ? 0.55 : 1,
        textOverflow: "ellipsis",
        overflow:     "hidden",
        whiteSpace:   "nowrap",
      }}
    >
      {/* Only reachable if the task's status isn't among the list's — keeps the
          real value visible instead of silently showing a blank control. */}
      {!match && <option value="">{statusLabel(current)}</option>}
      {statuses.map(s => (
        <option key={s.status} value={s.status}>{statusLabel(s.status)}</option>
      ))}
    </select>
  );
}

// ─── Table header ─────────────────────────────────────────────────────────────

const COLUMNS: Array<{ key: SortKey | null; label: string }> = [
  { key: "status",    label: "Status" },
  { key: "priority",  label: "Priority" },
  { key: "task",      label: "Task" },
  { key: "client",    label: "Client" },
  { key: "assignees", label: "Assignees" },
  { key: "due",       label: "Due" },
  { key: "scheduled", label: "Scheduled" },
  { key: null,        label: "Links" },
];

/** A checkbox that can show "some ticked" — indeterminate is a DOM property, not an attribute. */
function TriCheckbox({ checked, mixed, onChange, title }: {
  checked: boolean; mixed: boolean; onChange: (on: boolean) => void; title: string;
}) {
  return (
    <input
      type="checkbox"
      checked={checked}
      ref={el => { if (el) el.indeterminate = mixed && !checked; }}
      onChange={e => onChange(e.target.checked)}
      title={title}
      aria-label={title}
      style={{ cursor: "pointer", accentColor: C.blue, margin: 0 }}
    />
  );
}

function TableHead({
  sortKey,
  sortDir,
  onSort,
  allSelected,
  someSelected,
  onSelectAll,
}: {
  sortKey: SortKey | null;
  sortDir: SortDir;
  onSort: (key: SortKey) => void;
  allSelected: boolean;
  someSelected: boolean;
  onSelectAll: (on: boolean) => void;
}) {
  const th: React.CSSProperties = {
    padding: "6px 10px",
    fontSize: 11,
    fontWeight: 700,
    color: C.textMid,
    textAlign: "left",
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    background: C.alt,
    borderBottom: `1px solid ${C.border}`,
    whiteSpace: "nowrap",
  };
  return (
    <thead>
      <tr>
        <th style={{ ...th, padding: "6px 0 6px 10px" }}>
          <TriCheckbox
            checked={allSelected}
            mixed={someSelected}
            onChange={onSelectAll}
            title={allSelected ? "Untick every task shown" : "Tick every task shown"}
          />
        </th>
        {COLUMNS.map(({ key, label }) => {
          if (!key) return <th key={label} style={th}>{label}</th>;
          const active = sortKey === key;
          return (
            <th
              key={label}
              onClick={() => onSort(key)}
              title={`Sort by ${label.toLowerCase()}`}
              aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
              style={{ ...th, cursor: "pointer", userSelect: "none", color: active ? C.blue : th.color }}
            >
              {label}
              <span style={{ marginLeft: 4, fontSize: 9, color: active ? C.blue : C.mid }}>
                {active ? (sortDir === "asc" ? "▲" : "▼") : "↕"}
              </span>
            </th>
          );
        })}
      </tr>
    </thead>
  );
}

// ─── Task table row ───────────────────────────────────────────────────────────

function TaskTableRow({
  task,
  project,
  isAlt,
  scheduledAt,
  statuses,
  saving,
  onStatusChange,
  onFieldChange,
  onOpenComments,
  onOpenDescription,
  selected,
  onToggleSelect,
}: {
  task: CUTask;
  project: Project;
  isAlt: boolean;
  selected: boolean;
  onToggleSelect: (taskId: string) => void;
  scheduledAt?: string | null;
  statuses: CUStatus[] | undefined;
  saving: boolean;
  onStatusChange: (task: CUTask, next: string) => void;
  onFieldChange: (task: CUTask, fields: TaskFieldsPatch) => void;
  onOpenComments: (task: CUTask) => void;
  onOpenDescription: (task: CUTask) => void;
}) {
  const [hovered, setHovered] = useState(false);
  // Inline title edit: ✏️ opens an input; Enter or leaving the field saves,
  // Esc cancels. An unchanged or blank title writes nothing.
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft]     = useState(task.name);

  const startEditName = () => { setNameDraft(task.name); setEditingName(true); };
  const commitName = () => {
    setEditingName(false);
    const next = nameDraft.trim();
    if (next && next !== task.name) onFieldChange(task, { name: next });
  };

  // Subtasks: the parent is on the same ClickUp list, so it's among the
  // project's loaded tasks. If it isn't (e.g. filtered out server-side), the
  // link still works by id — only the name is missing.
  // Viewport position of the pop-over. Fixed, not absolute: the table sits in an
  // overflowX:auto wrapper, which would clip it on the bottom rows.
  const [showParent, setShowParent] = useState<{ top: number; left: number } | null>(null);
  const parentTask = task.parent ? project.tasks.find(t => t.id === task.parent) : undefined;
  const parentUrl  = parentTask?.url || (task.parent ? `https://app.clickup.com/t/${task.parent}` : "");

  const blocked    = isBlocked(task);
  const client     = isClientPending(task) && !isDone(task);
  const milestone  = isMilestone(task);
  const done       = isDone(task);

  const rowBg = hovered
    ? "#E8EEF8"
    : selected
    ? C.blueBg
    : isAlt
    ? C.alt
    : C.surface;

  const td: React.CSSProperties = {
    padding: "0 10px",
    height: 36,
    verticalAlign: "middle",
    borderBottom: `1px solid ${C.border}`,
    fontSize: 12,
    color: done ? C.textSub : C.text,
  };

  return (
    <tr
      style={{ background: rowBg, transition: "background 0.1s" }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => { setHovered(false); setShowParent(null); }}
    >
      {/* Bulk-edit selection */}
      <td style={{ ...td, padding: "0 0 0 10px" }}>
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onToggleSelect(task.id)}
          aria-label={`Select "${task.name}"`}
          style={{ cursor: "pointer", accentColor: C.blue, margin: 0 }}
        />
      </td>

      {/* Status */}
      <td style={td}>
        <StatusSelect
          task={task}
          statuses={statuses}
          saving={saving}
          onChange={next => onStatusChange(task, next)}
        />
      </td>

      {/* Priority */}
      <td style={td}>
        <PrioritySelect
          task={task}
          saving={saving}
          onChange={priority => onFieldChange(task, { priority })}
        />
      </td>

      {/* Task name */}
      <td style={{ ...td, maxWidth: 320 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
          {milestone && (
            <span title="Milestone" style={{ color: C.purple, fontWeight: 700, fontSize: 13, flexShrink: 0 }}>★</span>
          )}
          {blocked && (
            <span title="Blocked" style={{ color: C.red, fontWeight: 700, fontSize: 12, flexShrink: 0 }}>⚠</span>
          )}
          {client && !blocked && (
            <span title="Awaiting client" style={{ color: C.orange, fontSize: 12, flexShrink: 0 }}>👤</span>
          )}
          {editingName ? (
            <input
              autoFocus
              value={nameDraft}
              onChange={e => setNameDraft(e.target.value)}
              onBlur={commitName}
              onKeyDown={e => {
                if (e.key === "Enter")  { e.preventDefault(); commitName(); }
                if (e.key === "Escape") { e.preventDefault(); setEditingName(false); }
              }}
              style={{
                flex: 1, minWidth: 0, fontSize: 12, fontFamily: C.font,
                padding: "2px 6px", borderRadius: 4,
                border: `1px solid ${C.blueBd}`, outline: "none", color: C.text,
              }}
            />
          ) : (
            <>
              <a
                href={task.url}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  color: done ? C.textSub : C.blue,
                  textDecoration: "none",
                  fontWeight: done ? 400 : 500,
                  fontSize: 12,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  display: "block",
                  opacity: done ? 0.7 : 1,
                }}
                title={task.name}
              >
                {task.name}
              </a>
              {task.parent && (
                <span style={{ flexShrink: 0 }}>
                  <button
                    onClick={e => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setShowParent(v => (v ? null : { top: r.bottom + 2, left: r.left }));
                    }}
                    title={parentTask ? `Subtask of: ${parentTask.name}` : "Subtask — show the parent task"}
                    aria-label="Show parent task"
                    style={{
                      background: "none", border: "none", padding: "0 2px",
                      fontSize: 12, lineHeight: 1, cursor: "pointer",
                      color: C.purple, fontWeight: 700, opacity: showParent || hovered ? 1 : 0.6,
                    }}
                  >
                    ⤴
                  </button>
                  {showParent && (
                    <div style={{
                      position: "fixed", top: showParent.top, left: showParent.left, zIndex: 50,
                      minWidth: 220, maxWidth: 360, padding: "8px 10px",
                      background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6,
                      boxShadow: C.shMd, fontSize: 12, whiteSpace: "normal",
                    }}>
                      <div style={{
                        fontSize: 10, fontWeight: 700, color: C.textSub,
                        textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 3,
                      }}>
                        Parent task
                      </div>
                      <a
                        href={parentUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: C.blue, fontWeight: 600, textDecoration: "none", wordBreak: "break-word" }}
                      >
                        ↗ {parentTask?.name ?? `Open in ClickUp (${task.parent})`}
                      </a>
                    </div>
                  )}
                </span>
              )}
              <button
                onClick={startEditName}
                disabled={saving}
                title="Edit the task title"
                aria-label="Edit title"
                style={{
                  flexShrink: 0, background: "none", border: "none", padding: "0 2px",
                  fontSize: 11, lineHeight: 1, cursor: saving ? "not-allowed" : "pointer",
                  opacity: hovered ? 0.8 : 0.35,
                }}
              >
                ✏️
              </button>
            </>
          )}
          {/* Only on tasks that have one — an icon that opens "no description"
              on most rows would teach people to stop clicking it. */}
          {taskDescription(task) && (
            <button
              onClick={() => onOpenDescription(task)}
              title="View the ClickUp description"
              aria-label="View description"
              style={{
                flexShrink: 0, background: "none", border: "none", padding: "0 2px",
                fontSize: 12, lineHeight: 1, cursor: "pointer", opacity: 0.75,
              }}
            >
              📝
            </button>
          )}
        </div>
      </td>

      {/* Client */}
      <td style={{ ...td, color: C.textMid }}>
        <span style={{
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          display: "block",
          maxWidth: 128,
        }} title={project.client}>
          {project.client}
        </span>
      </td>

      {/* Assignees */}
      <td style={{ ...td, color: C.textMid }}>
        <AssigneeEditor
          task={task}
          saving={saving}
          onChange={assignees => onFieldChange(task, { assignees })}
        />
      </td>

      {/* Due date */}
      <td style={{ ...td, whiteSpace: "nowrap" }}>
        <DueDateInput
          task={task}
          saving={saving}
          overdue={taskBucket(task) === "overdue" && !done}
          onChange={dueDate => onFieldChange(task, { dueDate })}
        />
      </td>

      {/* Scheduled */}
      <td style={{ ...td, whiteSpace: "nowrap" }}>
        {scheduledAt ? (
          <span style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 3,
            fontSize: 10,
            fontWeight: 600,
            borderRadius: 3,
            padding: "1px 5px",
            background: C.greenBg,
            color: C.green,
            border: `1px solid ${C.greenBd}`,
          }}>
            📅 {new Date(scheduledAt).toLocaleDateString("en-AU", { day: "numeric", month: "short" })}
          </span>
        ) : (
          <span style={{ color: C.textSub, fontSize: 11 }}>—</span>
        )}
      </td>

      {/* Links */}
      <td style={td}>
        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <button
            onClick={() => onOpenComments(task)}
            title="Read and post ClickUp comments"
            style={{
              fontSize: 10,
              fontWeight: 600,
              fontFamily: C.font,
              borderRadius: 4,
              padding: "1px 5px",
              background: C.alt,
              color: C.textMid,
              border: `1px solid ${C.border}`,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            💬
          </button>
          <LinkBtn
            href={task.url}
            color={C.blue}
            bg={C.blueBg}
            bd={C.blueBd}
            label="CU"
          />
        </div>
      </td>
    </tr>
  );
}

// ─── Group header row ─────────────────────────────────────────────────────────

function GroupHeaderRow({ label, allSelected, someSelected, onSelectAll }: {
  label: string;
  allSelected: boolean;
  someSelected: boolean;
  onSelectAll: (on: boolean) => void;
}) {
  return (
    <tr>
      <td style={{ padding: "4px 0 4px 10px", background: "#DDEAF8", borderBottom: `1px solid ${C.border}`, borderTop: `1px solid ${C.border}` }}>
        <TriCheckbox
          checked={allSelected}
          mixed={someSelected}
          onChange={onSelectAll}
          title={`Tick every task shown for ${label}`}
        />
      </td>
      <td
        colSpan={COLUMNS.length}
        style={{
          padding: "4px 10px",
          background: "#DDEAF8",
          borderBottom: `1px solid ${C.border}`,
          borderTop: `1px solid ${C.border}`,
          fontSize: 11,
          fontWeight: 700,
          color: C.textMid,
          textTransform: "uppercase",
          letterSpacing: "0.05em",
        }}
      >
        {label}
      </td>
    </tr>
  );
}

// ─── Task table body ──────────────────────────────────────────────────────────

function TaskTable({
  rows,
  groupByProject,
  scheduledMap,
  statusesByList,
  savingTaskId,
  onStatusChange,
  onFieldChange,
  onOpenComments,
  onOpenDescription,
  selectedIds,
  busyIds,
  onToggleSelect,
  onSelectMany,
}: {
  rows: TaskRow[];
  groupByProject: boolean;
  selectedIds: Set<string>;
  busyIds: Set<string>;
  onToggleSelect: (taskId: string) => void;
  onSelectMany: (taskIds: string[], on: boolean) => void;
  scheduledMap: Map<string, string>;
  statusesByList: Record<string, CUStatus[]>;
  savingTaskId: string | null;
  onStatusChange: (task: CUTask, next: string) => void;
  onFieldChange: (task: CUTask, fields: TaskFieldsPatch) => void;
  onOpenComments: (task: CUTask) => void;
  onOpenDescription: (task: CUTask) => void;
}) {
  // Default: priority, Urgent first, no-priority last. Click a header to sort
  // ascending, again for descending, a third time to go back to the default.
  const [sortKey, setSortKey] = useState<SortKey | null>(DEFAULT_SORT_KEY);
  const [sortDir, setSortDir] = useState<SortDir>("asc");

  const onSort = (key: SortKey) => {
    if (sortKey !== key)     { setSortKey(key); setSortDir("asc"); }
    else if (sortDir === "asc") setSortDir("desc");
    else                     { setSortKey(DEFAULT_SORT_KEY); setSortDir("asc"); }
  };

  const sortedRows = useMemo(
    () => (sortKey ? sortRows(rows, sortKey, sortDir, scheduledMap) : rows),
    [rows, sortKey, sortDir, scheduledMap],
  );

  if (rows.length === 0) {
    return (
      <div style={{
        padding: "40px 0",
        textAlign: "center",
        color: C.textSub,
        fontSize: 13,
      }}>
        No tasks in this category.
      </div>
    );
  }

  let rowIndex = 0;
  const tickedCount = rows.filter(r => selectedIds.has(r.task.id)).length;

  const renderRow = (task: CUTask, project: Project, alt: boolean) => (
    <TaskTableRow
      key={task.id}
      task={task}
      project={project}
      isAlt={alt}
      scheduledAt={scheduledMap.get(task.id)}
      statuses={task.list?.id ? statusesByList[task.list.id] : undefined}
      saving={savingTaskId === task.id || busyIds.has(task.id)}
      selected={selectedIds.has(task.id)}
      onToggleSelect={onToggleSelect}
      onStatusChange={onStatusChange}
      onFieldChange={onFieldChange}
      onOpenComments={onOpenComments}
      onOpenDescription={onOpenDescription}
    />
  );

  const buildRows = (): React.ReactNode[] => {
    if (!groupByProject) {
      return sortedRows.map(({ task, project }) => {
        const alt = rowIndex % 2 === 1;
        rowIndex++;
        return renderRow(task, project, alt);
      });
    }

    // Group by project. The group ORDER comes from the unsorted rows, so sorting
    // reorders tasks inside each project rather than shuffling the projects.
    const groups = new Map<number, TaskRow[]>();
    const order: number[] = [];
    for (const row of rows) {
      if (!groups.has(row.project.id)) {
        groups.set(row.project.id, []);
        order.push(row.project.id);
      }
    }
    for (const row of sortedRows) groups.get(row.project.id)!.push(row);

    const result: React.ReactNode[] = [];
    for (const projectId of order) {
      const projectRows = groups.get(projectId)!;
      const projectLabel = projectRows[0].project.client;
      const ids = projectRows.map(r => r.task.id);
      const ticked = ids.filter(id => selectedIds.has(id)).length;
      result.push(
        <GroupHeaderRow
          key={`grp-${projectId}`}
          label={projectLabel}
          allSelected={ticked === ids.length}
          someSelected={ticked > 0}
          onSelectAll={on => onSelectMany(ids, on)}
        />,
      );
      rowIndex = 0;
      for (const { task, project } of projectRows) {
        const alt = rowIndex % 2 === 1;
        rowIndex++;
        result.push(renderRow(task, project, alt));
      }
    }
    return result;
  };

  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{
        width: "100%",
        borderCollapse: "collapse",
        tableLayout: "fixed",
        fontFamily: C.font,
      }}>
        <colgroup>
          <col style={{ width: 30 }} />
          <col style={{ width: 90 }} />
          <col style={{ width: 90 }} />
          <col />
          <col style={{ width: 140 }} />
          <col style={{ width: 120 }} />
          <col style={{ width: 85 }} />
          <col style={{ width: 100 }} />
          {/* Links now carries the comments button alongside CU/NS. */}
          <col style={{ width: 140 }} />
        </colgroup>
        <TableHead
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={onSort}
          allSelected={tickedCount > 0 && tickedCount === rows.length}
          someSelected={tickedCount > 0}
          onSelectAll={on => onSelectMany(rows.map(r => r.task.id), on)}
        />
        <tbody>{buildRows()}</tbody>
      </table>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export function TaskCommandCenter({ projects, onProjectsChange, initialTab, cases = [], casesError = null }: Props) {
  const { data: session } = useSession();
  const [tab, setTab]                       = useState<TabId>(initialTab ?? "overdue");

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);
  const [selectedProject, setSelectedProject] = useState<number | null>(null);

  // Dropdown order only — a copy, because `projects` drives the rest of this view
  // (and its parent) in go-live order, which the grouped task lists rely on.
  // Client first, then project, so a customer's projects sit together and in a
  // stable order rather than however NetSuite returned them.
  const projectOptions = useMemo(
    () => [...projects].sort((a, b) =>
      a.client.localeCompare(b.client, undefined, { sensitivity: "base" }) ||
      a.projectName.localeCompare(b.projectName, undefined, { sensitivity: "base" })),
    [projects],
  );
  const [selectedResource, setSelectedResource] = useState<string>("");
  const [selectedStatus, setSelectedStatus]   = useState<string>("");
  const [showDone, setShowDone]               = useState(false);
  const [showCancelled, setShowCancelled]     = useState(false);
  // "" = all, "none" = no priority set, otherwise ClickUp's orderindex "1"–"4".
  const [selectedPriority, setSelectedPriority] = useState<string>("");
  // Cases have their own status/priority vocabularies, so the Status and Priority
  // dropdowns switch to these while the Cases sub-tab is open.
  const [caseStatus, setCaseStatus]           = useState<string>("");
  const [casePriority, setCasePriority]       = useState<string>("");
  const [groupByProject, setGroupByProject]   = useState<boolean>(false);
  const [myWork, setMyWork]                   = useState<boolean>(false);
  const [scheduleFilter, setScheduleFilter]   = useState<"all" | "scheduled" | "unscheduled">("all");
  // Map of task_id → scheduled_at ISO string
  const [scheduledMap, setScheduledMap]       = useState<Map<string, string>>(new Map());
  const [slackModalOpen, setSlackModalOpen]   = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);

  // ── ClickUp write state ──
  const [statusesByList, setStatusesByList] = useState<Record<string, CUStatus[]>>({});
  const [savingTaskId,   setSavingTaskId]   = useState<string | null>(null);
  const [actionError,    setActionError]    = useState<string | null>(null);
  const [commentTask,    setCommentTask]    = useState<CUTask | null>(null);
  const [descTask,       setDescTask]       = useState<CUTask | null>(null);

  // ── Bulk edit ──
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusyIds, setBulkBusyIds] = useState<Set<string>>(new Set());
  const [bulkNotice,  setBulkNotice]  = useState<{ ok: boolean; text: string } | null>(null);

  // Ticks belong to the sub-tab they were made on; carrying them to another
  // would apply an edit to tasks the PM can't see.
  useEffect(() => { setSelectedIds(new Set()); }, [tab]);

  const toggleSelect = useCallback((taskId: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId); else next.add(taskId);
      return next;
    });
  }, []);

  const selectMany = useCallback((taskIds: string[], on: boolean) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      for (const id of taskIds) { if (on) next.add(id); else next.delete(id); }
      return next;
    });
  }, []);

  useEffect(() => {
    fetch("/api/calendar/scheduled")
      .then(r => r.json())
      .then((data: { tasks?: Array<{ task_id: string; scheduled_at: string }> }) => {
        const map = new Map<string, string>();
        for (const t of data.tasks ?? []) {
          map.set(t.task_id, t.scheduled_at);
        }
        setScheduledMap(map);
      })
      .catch(() => {});
  }, [session]);

  // ── Status options per ClickUp list ──
  // Statuses belong to the LIST, not the task, so the inline dropdown needs one
  // lookup per distinct list on screen. Batched into a single request: as
  // separate calls this is a dozen round trips every time the tab opens.
  const listIdsKey = useMemo(
    () => Array.from(new Set(
      projects.flatMap(p => p.tasks.map(t => t.list?.id).filter((id): id is string => !!id)),
    )).sort().join(","),
    [projects],
  );

  useEffect(() => {
    if (!listIdsKey) return;
    let cancelled = false;

    // Small chunks, so one slow or rate-limited batch can't time out the whole
    // lookup (and the route's MAX_LISTS cap can never drop lists). Failed lists
    // are retried once; until then the cell uses statusesSeenByList below.
    const fetchChunk = (ids: string[]) =>
      fetch(`/api/clickup/statuses?listIds=${encodeURIComponent(ids.join(","))}`)
        .then(r => r.json())
        .then((d: { statuses?: Record<string, CUStatus[]>; failed?: Record<string, string>; error?: string }) => {
          if (d.error) throw new Error(d.error);
          if (!cancelled && d.statuses && Object.keys(d.statuses).length) {
            setStatusesByList(prev => ({ ...prev, ...d.statuses }));
          }
          return Object.keys(d.failed ?? {});
        })
        .catch(e => { console.warn("[Tasks] list statuses request failed:", e); return ids; });

    const ids = listIdsKey.split(",");
    (async () => {
      let failed: string[] = [];
      for (let i = 0; i < ids.length && !cancelled; i += STATUS_LISTS_PER_REQUEST) {
        failed = failed.concat(await fetchChunk(ids.slice(i, i + STATUS_LISTS_PER_REQUEST)));
      }
      if (!failed.length || cancelled) return;
      await new Promise(r => setTimeout(r, 3000));
      if (cancelled) return;
      const still = await fetchChunk(failed);
      if (still.length) console.warn("[Tasks] statuses unavailable for lists (using statuses seen on tasks):", still);
    })();
    return () => { cancelled = true; };
  }, [listIdsKey]);

  /**
   * Fallback status options per list: the statuses its loaded tasks are in.
   *
   * Incomplete — a list status nothing currently sits in won't be offered — but
   * it keeps the Status cell editable when ClickUp's list lookup fails, rather
   * than dropping to a read-only badge (which is what kept happening). Replaced
   * by the full list as soon as the lookup succeeds.
   */
  const statusesSeenByList = useMemo(() => {
    const out: Record<string, CUStatus[]> = {};
    for (const p of projects) {
      for (const t of p.tasks) {
        const listId = t.list?.id;
        const name   = t.status?.status;
        if (!listId || !name) continue;
        const arr = (out[listId] ??= []);
        if (!arr.some(s => s.status.toLowerCase() === name.toLowerCase())) {
          arr.push({ status: name, color: t.status.color ?? "", orderindex: arr.length, type: "custom" });
        }
      }
    }
    return out;
  }, [projects]);

  const statusOptionsByList = useMemo(
    () => ({ ...statusesSeenByList, ...statusesByList }),
    [statusesSeenByList, statusesByList],
  );

  /**
   * Write one task's status into the in-memory Project graph.
   *
   * Re-derives blocked / clientPending / milestones / pct from the updated task
   * list via the same helper /api/projects uses, so a task moved out of "On Hold"
   * here also leaves Portfolio's Blocked KPI — those are stored arrays, not live
   * predicates, and would otherwise stay stale until the next Refresh Data.
   */
  const applyTask = useCallback((taskId: string, update: (t: CUTask) => CUTask) => {
    onProjectsChange(prev => prev.map(p => {
      if (!p.tasks.some(t => t.id === taskId)) return p;
      const tasks = p.tasks.map(t => (t.id === taskId ? update(t) : t));
      return { ...p, tasks, ...deriveTaskRollup(tasks) };
    }));
  }, [onProjectsChange]);

  const applyStatus = useCallback((taskId: string, status: string) => {
    applyTask(taskId, t => ({ ...t, status: { ...t.status, status } }));
  }, [applyTask]);

  /**
   * Inline priority / due-date edit. Same shape as changeStatus: optimistic, then
   * whatever ClickUp reports back, reverting with a banner on failure. A new due
   * date re-buckets the row immediately (it may move to another sub-tab).
   */
  const changeFields = useCallback(async (task: CUTask, fields: TaskFieldsPatch) => {
    const previous = { name: task.name, priority: task.priority ?? null, due_date: task.due_date, assignees: task.assignees };
    const optimistic: Partial<CUTask> = {};
    if (fields.name      !== undefined) optimistic.name = fields.name;
    if (fields.priority  !== undefined) optimistic.priority = fields.priority ? CU_PRIORITIES[fields.priority] : null;
    if (fields.dueDate   !== undefined) optimistic.due_date = fields.dueDate != null ? String(fields.dueDate) : null;
    if (fields.assignees !== undefined) optimistic.assignees = fields.assignees;

    // ClickUp takes assignee changes as a delta, not the whole list.
    const { assignees: nextAssignees, ...rest } = fields;
    const payload: Record<string, unknown> = { taskId: task.id, ...rest };
    if (nextAssignees !== undefined) {
      const before = new Set(task.assignees.map(a => a.id));
      const after  = new Set(nextAssignees.map(a => a.id));
      payload.assignees = {
        add: [...after].filter(id => !before.has(id)),
        rem: [...before].filter(id => !after.has(id)),
      };
    }

    setSavingTaskId(task.id);
    setActionError(null);
    applyTask(task.id, t => ({ ...t, ...optimistic }));

    try {
      const res = await fetch("/api/clickup/task-fields", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);

      const landed: Partial<CUTask> = {};
      if (fields.name      !== undefined && data.name) landed.name = data.name;
      if (fields.priority  !== undefined) landed.priority = data.priority ?? null;
      if (fields.dueDate   !== undefined) landed.due_date = data.due_date ?? null;
      if (fields.assignees !== undefined && Array.isArray(data.assignees)) landed.assignees = data.assignees;
      applyTask(task.id, t => ({ ...t, ...landed }));
    } catch (e) {
      applyTask(task.id, t => ({ ...t, ...previous }));
      const what = fields.name !== undefined ? "title"
        : fields.priority !== undefined ? "priority"
        : fields.assignees !== undefined ? "assignees" : "due date";
      setActionError(
        `Could not change the ${what} of "${task.name}": ${e instanceof Error ? e.message : "unknown error"}`,
      );
    } finally {
      setSavingTaskId(null);
    }
  }, [applyTask]);

  const changeStatus = useCallback(async (task: CUTask, next: string) => {
    const previous = task.status.status;
    // Case-insensitive: lists spell the same status differently from the task
    // ("Closed" vs "closed"), and an exact compare would fire a pointless write
    // when the PM reselects the status the task is already in.
    if (next.toLowerCase() === previous.toLowerCase()) return;

    setSavingTaskId(task.id);
    setActionError(null);
    applyStatus(task.id, next);   // optimistic — the row re-buckets immediately

    try {
      const res = await fetch("/api/clickup/task-status", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ taskId: task.id, status: next }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);

      // Render what ClickUp reports, not what we asked for — a list automation
      // can land the task somewhere else entirely.
      if (data.status && data.status !== next) applyStatus(task.id, data.status);
    } catch (e) {
      applyStatus(task.id, previous);
      setActionError(
        `Could not move "${task.name}" to ${next}: ${e instanceof Error ? e.message : "unknown error"}`,
      );
    } finally {
      setSavingTaskId(null);
    }
  }, [applyStatus]);

  /**
   * One edit across every ticked task. Each task is still its own ClickUp write
   * (ClickUp has no bulk endpoint), run a few at a time; a failure reverts that
   * task only and is listed, and the failed tasks stay ticked for a retry.
   */
  const applyBulk = useCallback(async (rows: TaskRow[], patch: BulkPatch) => {
    const parts: string[] = [];
    if (patch.status)                parts.push(`status → ${statusLabel(patch.status)}`);
    if (patch.priority !== undefined) parts.push(`priority → ${patch.priority ? CU_PRIORITIES[patch.priority].priority : "none"}`);
    if (patch.dueDate !== undefined)  parts.push(`due date → ${patch.dueDate ? formatDue(String(patch.dueDate)) : "none"}`);
    if (patch.assignees) {
      const names = patch.assignees.people.map(p => p.username).join(", ");
      parts.push(patch.assignees.mode === "add" ? `add ${names}`
        : patch.assignees.mode === "remove" ? `remove ${names}` : `assignees → ${names}`);
    }
    if (!parts.length || !rows.length) return false;
    const n = rows.length;
    if (!window.confirm(`Update ${n} task${n === 1 ? "" : "s"} in ClickUp?\n\n${parts.join("\n")}`)) return false;

    setBulkNotice(null);
    setActionError(null);
    setBulkBusyIds(new Set(rows.map(r => r.task.id)));

    let updated = 0, unchanged = 0;
    const skipped: string[] = [];
    const failed: Array<{ id: string; text: string }> = [];

    await runPool(rows, 3, async ({ task: t }) => {
      const payload: Record<string, unknown> = { taskId: t.id };
      const optimistic: Partial<CUTask> = {};
      const previous: Partial<CUTask> = {};

      if (patch.priority !== undefined && priorityRank(t) !== patch.priority) {
        payload.priority = patch.priority;
        optimistic.priority = patch.priority ? CU_PRIORITIES[patch.priority] : null;
        previous.priority = t.priority ?? null;
      }
      if (patch.dueDate !== undefined) {
        const next = patch.dueDate != null ? String(patch.dueDate) : null;
        if (dueInputValue(next) !== dueInputValue(t.due_date)) {
          payload.dueDate = patch.dueDate;
          optimistic.due_date = next;
          previous.due_date = t.due_date;
        }
      }
      if (patch.assignees) {
        const picked = new Set(patch.assignees.people.map(p => p.id));
        const current = t.assignees;
        const nextList = patch.assignees.mode === "add"
          ? [...current, ...patch.assignees.people.filter(p => !current.some(a => a.id === p.id))]
          : patch.assignees.mode === "remove"
          ? current.filter(a => !picked.has(a.id))
          : patch.assignees.people;
        const before = new Set(current.map(a => a.id));
        const after  = new Set(nextList.map(a => a.id));
        const add = [...after].filter(id => !before.has(id));
        const rem = [...before].filter(id => !after.has(id));
        if (add.length || rem.length) {
          payload.assignees = { add, rem };
          optimistic.assignees = nextList;
          previous.assignees = current;
        }
      }

      // Status: use the list's own spelling. A list known not to carry the
      // status is skipped; one whose statuses never loaded is tried anyway.
      let status: string | undefined;
      if (patch.status) {
        const list = t.list?.id ? statusesByList[t.list.id] : undefined;
        const match = list?.find(s => s.status.toLowerCase() === patch.status!.toLowerCase());
        if (list?.length && !match) {
          skipped.push(t.name);
        } else {
          const target = match?.status ?? patch.status;
          if (target.toLowerCase() !== t.status.status.toLowerCase()) {
            status = target;
            optimistic.status = { ...t.status, status: target };
            previous.status = t.status;
          }
        }
      }

      const fieldsChanging = Object.keys(payload).length > 1;
      if (!fieldsChanging && !status) { unchanged++; return; }

      applyTask(t.id, x => ({ ...x, ...optimistic }));
      const landed: Partial<CUTask> = {};
      try {
        if (fieldsChanging) {
          const res = await fetch("/api/clickup/task-fields", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
          if ("priority" in payload) landed.priority = data.priority ?? null;
          if ("dueDate" in payload)  landed.due_date = data.due_date ?? null;
          if ("assignees" in payload && Array.isArray(data.assignees)) landed.assignees = data.assignees;
          // Fields are in; if the status write then fails, only the status reverts.
          delete previous.priority; delete previous.due_date; delete previous.assignees;
        }
        if (status) {
          const res = await fetch("/api/clickup/task-status", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ taskId: t.id, status }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
          if (data.status) landed.status = { ...t.status, status: data.status };
        }
        applyTask(t.id, x => ({ ...x, ...landed }));
        updated++;
      } catch (e) {
        applyTask(t.id, x => ({ ...x, ...landed, ...previous }));
        failed.push({ id: t.id, text: `"${t.name}": ${e instanceof Error ? e.message : "unknown error"}` });
      }
    });

    setBulkBusyIds(new Set());
    setSelectedIds(new Set(failed.map(f => f.id)));

    const lines = [`Updated ${updated} task${updated === 1 ? "" : "s"} in ClickUp.`];
    if (unchanged) lines.push(`${unchanged} already had these values.`);
    if (skipped.length) lines.push(`${skipped.length} skipped — their list has no "${statusLabel(patch.status ?? "")}" status: ${skipped.join(", ")}.`);
    if (failed.length) lines.push(`${failed.length} failed (still ticked): ${failed.map(f => f.text).join(" · ")}`);
    setBulkNotice({ ok: failed.length === 0, text: lines.join(" ") });
    return true;
  }, [applyTask, statusesByList]);

  const visibleProjects = selectedProject
    ? projects.filter(p => p.id === selectedProject)
    : projects;

  const sessionName = session?.user?.name ?? "";

  // Leaf tasks only: a task that has subtasks is a container, and the work is
  // in its children (super parent → parent → child shows only the child).
  // Measured against the project's FULL task list, so a parent stays hidden
  // even when its children are filtered out of view (done, other assignee…).
  const allRows: TaskRow[] = visibleProjects.flatMap(p => {
    const hasChildren = new Set(p.tasks.map(t => t.parent).filter((id): id is string => !!id));
    return p.tasks
      .filter(t => !hasChildren.has(t.id))
      .filter(t => !selectedResource || t.assignees.some(a => a.username === selectedResource))
      // Case-insensitive: the same status is spelled differently across lists
      // ("In Review" / "in review"), and an exact match would silently split one
      // status into two half-empty filter entries.
      .filter(t => !selectedStatus || t.status.status.toLowerCase() === selectedStatus)
      .filter(t => !selectedPriority || String(priorityRank(t) ?? "none") === selectedPriority)
      .filter(t => !myWork || !sessionName || t.assignees.some(a =>
        a.username.toLowerCase() === sessionName.toLowerCase()
      ))
      .filter(t => {
        if (scheduleFilter === "scheduled")   return scheduledMap.has(t.id);
        if (scheduleFilter === "unscheduled") return !scheduledMap.has(t.id);
        return true;
      })
      .map(t => ({ task: t, project: p }));
  });

  const openCases = useMemo(() => cases.filter(isOpenCase), [cases]);

  // ── Cases sub-tab rows ──
  // The shared filters apply here too: picking a resource shows their ClickUp
  // tasks on the other sub-tabs and their NetSuite cases on this one. Names are
  // matched with samePerson because the two systems spell people separately.
  const caseRows: TaskCase[] = openCases
    .filter(c => !selectedProject || visibleProjects.some(p => caseMatchesProject(c, p)))
    .filter(c => !selectedResource || samePerson(c.assigned, selectedResource))
    .filter(c => !caseStatus || c.status.toLowerCase() === caseStatus)
    .filter(c => !casePriority || String(casePriorityRank(c.priority) ?? "none") === casePriority)
    .filter(c => !myWork || !sessionName || samePerson(c.assigned, sessionName));

  const caseStatusOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const c of openCases) {
      const key = c.status.toLowerCase();
      if (key && !seen.has(key)) seen.set(key, c.status);
    }
    return Array.from(seen.entries())
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
  }, [openCases]);

  // ClickUp assignees plus anyone who only holds cases (e.g. a support consultant
  // with no ClickUp tasks). A case assignee who IS a ClickUp user is not listed
  // twice — the ClickUp spelling wins, and matches their cases via samePerson.
  const allResources = useMemo(() => {
    const names = Array.from(new Set(
      projects.flatMap(p => p.tasks.flatMap(t => t.assignees.map(a => a.username)))
    ));
    for (const c of openCases) {
      if (!c.assigned || c.assigned === "Unassigned") continue;
      if (!names.some(n => samePerson(n, c.assigned))) names.push(c.assigned);
    }
    return names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  }, [projects, openCases]);

  const onCasesTab = tab === "cases";

  /**
   * Statuses actually present on the loaded tasks, keyed lower-case with the
   * first-seen spelling kept for display.
   *
   * Deliberately built from the tasks rather than from `statusesByList`: a list
   * can define a dozen statuses nothing currently sits in, and offering those
   * fills the filter with options that can only ever return zero rows.
   */
  const statusOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const p of projects) {
      for (const t of p.tasks) {
        // Done and cancelled tasks are shown via their own boxes, not this filter.
        if (isDone(t) || isCancelled(t)) continue;
        const key = t.status.status.toLowerCase();
        if (key && !seen.has(key)) seen.set(key, t.status.status);
      }
    }
    return Array.from(seen.entries())
      .map(([key, raw]) => ({ key, label: statusLabel(raw) }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
  }, [projects]);

  // Precompute counts for each tab
  const tabCounts: Record<TabId, number> = {
    overdue:    filterForTab(allRows, "overdue", showDone, showCancelled).length,
    this_week:  filterForTab(allRows, "this_week", showDone, showCancelled).length,
    next_week:  filterForTab(allRows, "next_week", showDone, showCancelled).length,
    upcoming:   filterForTab(allRows, "upcoming", showDone, showCancelled).length,
    milestones: filterForTab(allRows, "milestones", showDone, showCancelled).length,
    blocked:    filterForTab(allRows, "blocked", showDone, showCancelled).length,
    client:     filterForTab(allRows, "client", showDone, showCancelled).length,
    cases:      caseRows.length,
  };

  const activeRows = filterForTab(allRows, tab, showDone, showCancelled);
  // Only ticks on rows still on screen count: a filter change can hide a ticked task.
  const selectedRows = activeRows.filter(r => selectedIds.has(r.task.id));

  const totalDone = allRows.filter(({ task }) => isDone(task)).length;

  const selectStyle: React.CSSProperties = {
    fontSize: 12,
    padding: "4px 8px",
    borderRadius: 5,
    border: `1px solid ${C.border}`,
    background: C.surface,
    color: C.text,
    fontFamily: C.font,
  };

  const labelStyle: React.CSSProperties = {
    fontSize: 11,
    fontWeight: 700,
    color: C.textSub,
    textTransform: "uppercase",
    marginRight: 6,
  };

  return (
    <div style={{ fontFamily: C.font }}>

      {/* ── Filter bar ── */}
      <div style={{ display: "flex", gap: 16, alignItems: "center", marginBottom: 14, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center" }}>
          <label style={labelStyle}>Project</label>
          <select
            value={selectedProject ?? ""}
            onChange={e => setSelectedProject(e.target.value ? parseInt(e.target.value) : null)}
            style={selectStyle}
          >
            <option value="">All Projects</option>
            {/* `label` is already "Customer — Project Name". Showing the client
                alone made the several projects a customer can have at once
                indistinguishable in this list. */}
            {projectOptions.map(p => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </div>

        <div style={{ display: "flex", alignItems: "center" }}>
          <label style={labelStyle}>Resource</label>
          <select
            value={selectedResource}
            onChange={e => setSelectedResource(e.target.value)}
            style={selectStyle}
          >
            <option value="">All</option>
            {allResources.map(r => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </div>

        <div style={{ display: "flex", alignItems: "center" }}>
          <label style={labelStyle}>Status</label>
          <select
            value={onCasesTab ? caseStatus : selectedStatus}
            onChange={e => (onCasesTab ? setCaseStatus : setSelectedStatus)(e.target.value)}
            style={selectStyle}
          >
            <option value="">All</option>
            {(onCasesTab ? caseStatusOptions : statusOptions).map(s => (
              <option key={s.key} value={s.key}>{s.label}</option>
            ))}
          </select>
        </div>

        <div style={{ display: "flex", alignItems: "center" }}>
          <label style={labelStyle}>Priority</label>
          <select
            value={onCasesTab ? casePriority : selectedPriority}
            onChange={e => (onCasesTab ? setCasePriority : setSelectedPriority)(e.target.value)}
            style={selectStyle}
          >
            <option value="">All</option>
            {(onCasesTab ? CASE_PRIORITY_OPTIONS : PRIORITY_OPTIONS).map(p => (
              <option key={p.value} value={p.value}>{p.label}</option>
            ))}
          </select>
        </div>

        {/* Calendar scheduling and project grouping are ClickUp-task concepts. */}
        {!onCasesTab && <div style={{ display: "flex", alignItems: "center" }}>
          <label style={labelStyle}>Schedule</label>
          <select
            value={scheduleFilter}
            onChange={e => setScheduleFilter(e.target.value as "all" | "scheduled" | "unscheduled")}
            style={selectStyle}
          >
            <option value="all">All</option>
            <option value="scheduled">Scheduled</option>
            <option value="unscheduled">Unscheduled</option>
          </select>
        </div>}

        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: myWork ? C.blue : C.textMid, cursor: "pointer", userSelect: "none", fontWeight: myWork ? 700 : 400 }}>
          <input
            type="checkbox"
            checked={myWork}
            onChange={e => setMyWork(e.target.checked)}
            style={{ cursor: "pointer", accentColor: C.blue }}
          />
          My Work
        </label>

        {!onCasesTab && <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: C.textMid, cursor: "pointer", userSelect: "none" }}>
          <input
            type="checkbox"
            checked={groupByProject}
            onChange={e => setGroupByProject(e.target.checked)}
            style={{ cursor: "pointer" }}
          />
          Group by Project
        </label>}

        {!onCasesTab && <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: C.textMid, cursor: "pointer", userSelect: "none" }}>
          <input
            type="checkbox"
            checked={showDone}
            onChange={e => setShowDone(e.target.checked)}
            style={{ cursor: "pointer" }}
          />
          Show Done
        </label>}

        {!onCasesTab && <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: C.textMid, cursor: "pointer", userSelect: "none" }}>
          <input
            type="checkbox"
            checked={showCancelled}
            onChange={e => setShowCancelled(e.target.checked)}
            style={{ cursor: "pointer" }}
          />
          Show Cancelled
        </label>}

        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 12, color: C.textSub }}>
            {onCasesTab
              ? `${caseRows.length} open case${caseRows.length === 1 ? "" : "s"}`
              : `${totalDone} / ${allRows.length} done`}
          </span>
          {!onCasesTab && <button
            onClick={() => setCreateModalOpen(true)}
            title="Create a new task in the project's ClickUp list"
            style={{
              display:      "flex",
              alignItems:   "center",
              gap:          5,
              padding:      "4px 11px",
              fontSize:     12,
              fontWeight:   700,
              borderRadius: 5,
              border:       `1px solid ${C.blueBd}`,
              background:   C.blueBg,
              color:        C.blue,
              cursor:       "pointer",
              fontFamily:   C.font,
              whiteSpace:   "nowrap",
            }}
          >
            + Create Task
          </button>}
          {!onCasesTab && <button
            onClick={() => setSlackModalOpen(true)}
            title="Prepend current view to Weekly Deliverables canvas in #oxide"
            style={{
              display:      "flex",
              alignItems:   "center",
              gap:          5,
              padding:      "4px 11px",
              fontSize:     12,
              fontWeight:   700,
              borderRadius: 5,
              border:       `1px solid #3CB371`,
              background:   "#E8F8EE",
              color:        "#1A7A45",
              cursor:       "pointer",
              fontFamily:   C.font,
              whiteSpace:   "nowrap",
            }}
          >
            ↗ Post Open Deliverables to Slack
          </button>}
          {!onCasesTab && <button
            onClick={() => setReportModalOpen(true)}
            disabled={!selectedProject}
            title={selectedProject
              ? "Post this week's done and pending deliverables to the project's Slack channel"
              : "Pick a project first — the report goes to that project's Slack channel"}
            style={{
              display:      "flex",
              alignItems:   "center",
              gap:          5,
              padding:      "4px 11px",
              fontSize:     12,
              fontWeight:   700,
              borderRadius: 5,
              border:       `1px solid #3CB371`,
              background:   "#E8F8EE",
              color:        "#1A7A45",
              cursor:       selectedProject ? "pointer" : "not-allowed",
              opacity:      selectedProject ? 1 : 0.5,
              fontFamily:   C.font,
              whiteSpace:   "nowrap",
            }}
          >
            ↗ Post Deliverables Week End Report
          </button>}
        </div>
      </div>

      {/* ── Tab bar ── */}
      <div style={{
        display: "flex",
        gap: 0,
        borderBottom: `2px solid ${C.border}`,
        marginBottom: 0,
        overflowX: "auto",
      }}>
        {TAB_DEFS.map(t => {
          const count   = tabCounts[t.id];
          const active  = tab === t.id;
          const isAlert = t.id === "overdue" || t.id === "blocked";
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              style={{
                padding: "8px 14px",
                fontSize: 13,
                fontWeight: 600,
                fontFamily: C.font,
                background: "none",
                border: "none",
                borderBottom: active ? `2px solid ${C.blue}` : "2px solid transparent",
                color: active
                  ? C.blue
                  : (isAlert && count > 0 ? C.red : C.textMid),
                cursor: "pointer",
                marginBottom: -2,
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {t.icon} {t.label} ({count})
            </button>
          );
        })}
      </div>

      {/* ── Bulk edit ── */}
      {!onCasesTab && selectedRows.length > 0 && (
        <BulkEditBar
          rows={selectedRows}
          statusesByList={statusOptionsByList}
          busy={bulkBusyIds.size > 0}
          onApply={patch => applyBulk(selectedRows, patch)}
          onClear={() => setSelectedIds(new Set())}
        />
      )}
      {bulkNotice && (
        <div style={{
          display: "flex", alignItems: "flex-start", gap: 10,
          background: bulkNotice.ok ? C.blueBg : C.redBg,
          border: `1px solid ${bulkNotice.ok ? C.blueBd : C.redBd}`,
          borderTop: "none", padding: "9px 12px", fontSize: 12,
          color: bulkNotice.ok ? C.blue : C.red,
        }}>
          <span style={{ flex: 1 }}>{bulkNotice.ok ? "✓" : "⚠"} {bulkNotice.text}</span>
          <button
            onClick={() => setBulkNotice(null)}
            style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", fontSize: 15, lineHeight: 1, padding: 0 }}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      {/* ── Status write error ── */}
      {/* Sits above the table because the row it refers to has already reverted
          to its old status — without this the click just appears to do nothing. */}
      {actionError && (
        <div style={{
          display: "flex", alignItems: "flex-start", gap: 10,
          background: C.redBg,
          border: `1px solid ${C.redBd}`,
          borderTop: "none",
          padding: "9px 12px",
          fontSize: 12,
          color: C.red,
        }}>
          <span style={{ flex: 1 }}>⚠ {actionError}</span>
          <button
            onClick={() => setActionError(null)}
            style={{ background: "none", border: "none", color: C.red, cursor: "pointer", fontSize: 15, lineHeight: 1, padding: 0 }}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}

      {/* ── Table ── */}
      <div style={{
        background: C.surface,
        border: `1px solid ${C.border}`,
        borderTop: "none",
        borderRadius: "0 0 8px 8px",
        overflow: "hidden",
        boxShadow: C.sh,
      }}>
        {onCasesTab ? (
          <TaskCasesTable cases={caseRows} error={casesError} />
        ) : (
          <TaskTable
            rows={activeRows}
            groupByProject={groupByProject}
            scheduledMap={scheduledMap}
            statusesByList={statusOptionsByList}
            savingTaskId={savingTaskId}
            onStatusChange={changeStatus}
            onFieldChange={changeFields}
            onOpenComments={setCommentTask}
            onOpenDescription={setDescTask}
            selectedIds={selectedIds}
            busyIds={bulkBusyIds}
            onToggleSelect={toggleSelect}
            onSelectMany={selectMany}
          />
        )}
      </div>

      {/* ── ClickUp description ── */}
      {descTask && (
        <TaskDescriptionModal task={descTask} onClose={() => setDescTask(null)} />
      )}

      {/* ── ClickUp comments ── */}
      {commentTask && (
        <TaskCommentsModal
          taskId={commentTask.id}
          taskName={commentTask.name}
          taskUrl={commentTask.url}
          onClose={() => setCommentTask(null)}
        />
      )}

      {/* ── Post to Slack modal ── */}
      {slackModalOpen && (
        <PostToSlackModal
          rows={activeRows}
          tabLabel={TAB_DEFS.find(t => t.id === tab)?.label ?? tab}
          projectLabel={
            selectedProject
              ? (projects.find(p => p.id === selectedProject)?.client ?? "Selected Project")
              : "All Projects"
          }
          canvasId={
            selectedProject
              ? (projects.find(p => p.id === selectedProject)?.slackCanvasId ?? null)
              : null
          }
          projectId={selectedProject}
          onClose={() => setSlackModalOpen(false)}
        />
      )}

      {/* ── Create task modal ── */}
      {createModalOpen && (
        <CreateTaskModal
          projects={projectOptions}
          defaultProjectId={selectedProject}
          onClose={() => setCreateModalOpen(false)}
          // Add the new task to its project straight away, so it shows in the
          // list without a Refresh Data.
          onCreated={(projectId, task) => onProjectsChange(prev => prev.map(p => {
            if (p.id !== projectId || p.tasks.some(t => t.id === task.id)) return p;
            const tasks = [...p.tasks, task];
            return { ...p, tasks, ...deriveTaskRollup(tasks) };
          }))}
        />
      )}

      {/* ── Deliverables week-end report modal ── */}
      {reportModalOpen && selectedProject && (() => {
        const proj = projects.find(p => p.id === selectedProject);
        if (!proj) return null;
        // Exactly the rows on screen: the selected section under the current
        // filters, so done tasks only appear when "Show Done" is ticked.
        const sectionTasks = activeRows
          .filter(r => r.project.id === proj.id)
          .map(r => r.task);
        return (
          <DeliverablesReportModal
            project={proj}
            tasks={sectionTasks}
            sectionLabel={TAB_DEFS.find(t => t.id === tab)?.label ?? tab}
            onClose={() => setReportModalOpen(false)}
          />
        );
      })()}

      {/* ── Notes panel (single project selected) ── */}
      {selectedProject && (() => {
        const proj = projects.find(p => p.id === selectedProject);
        if (!proj) return null;
        return (
          <div style={{
            marginTop: 20,
            background: C.surface,
            borderRadius: 8,
            border: `1px solid ${C.border}`,
            overflow: "hidden",
            boxShadow: C.sh,
          }}>
            <div style={{
              padding: "10px 16px",
              borderBottom: `1px solid ${C.border}`,
              fontWeight: 700,
              fontSize: 13,
              color: C.text,
            }}>
              Project Notes — {proj.client}
            </div>
            <NotesPanel
              projectId={proj.id}
              notes={proj.notes}
              onNotesChange={updated =>
                onProjectsChange(projects.map(p => p.id === proj.id ? { ...p, notes: updated } : p))
              }
            />
          </div>
        );
      })()}

    </div>
  );
}
