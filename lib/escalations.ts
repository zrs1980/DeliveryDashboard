// ─── Project escalation log ───────────────────────────────────────────────────
//
// Every time a project takes its escalation path, the PM logs it here: when,
// what the issue was, who raised it, who it went to, and the outcome. The
// Projects tab's Escalation log column shows how many times that has happened.
//
// Stored like the risk log (lib/risks.ts): a JSON array in one Long Text field
// on the NetSuite project (job). No Supabase table — the team has no access to
// run migrations there.
//
// The field is custentity_loop_escalation_log, a Long Text entity field applied
// to Project, which must be created by hand in NetSuite. Until it exists the
// Escalation log column shows the NetSuite error instead of entries.
//
// Client-safe: no server imports here.

export const ESCALATION_FIELD = "custentity_loop_escalation_log";

export interface Escalation {
  /** The escalation's # — 1, 2, 3… per project, never reused. */
  num:      number;
  /** YYYY-MM-DD */
  date:     string;
  issue:    string;
  /** Free text: escalations are often raised by the client, not just staff. */
  raisedBy: string;
  /** Free text: who the escalation went to. */
  wentTo:   string;
  /** Free text; empty while the escalation is still being worked. */
  outcome:  string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown) => (typeof v === "string" && ISO_DAY.test(v) ? v : "");
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * One escalation cleaned to the shape above, or null when it can't be one (no
 * issue). Used both on what NetSuite holds and on what the browser sends, so a
 * hand-edited field can't break the page.
 */
export function cleanEscalation(v: unknown): Escalation | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const issue = text(r.issue, 2000);
  if (!issue) return null;
  return {
    num:      typeof r.num === "number" && Number.isInteger(r.num) && r.num > 0 ? r.num : 0,
    date:     day(r.date),
    issue,
    raisedBy: text(r.raisedBy, 200),
    wentTo:   text(r.wentTo, 200),
    outcome:  text(r.outcome, 2000),
  };
}

/** The field's raw text → escalations. Anything unreadable is dropped, not thrown. */
export function parseEscalations(raw: string | null | undefined): Escalation[] {
  if (!raw?.trim()) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr)
      ? arr.map(cleanEscalation).filter((e): e is Escalation => !!e && e.num > 0)
      : [];
  } catch {
    return [];
  }
}
