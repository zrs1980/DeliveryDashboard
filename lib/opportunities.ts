// ─── Project opportunities log ────────────────────────────────────────────────
//
// Opportunities the team spots on a project: the real need, what solving it is
// worth, and what we could do about it. The Projects tab shows the log as a
// column on both the Implementation/Service and the Support list.
//
// Not the CRM's deals or NetSuite's Opportunity transactions — nothing here
// creates either. These are ideas waiting to be reviewed.
//
// Stored like the risk and escalation logs: a JSON array in one Long Text field
// on the NetSuite project (job). The field, custentity_loop_opportunity_log,
// must be created by hand in NetSuite and applied to Project. Until it exists
// the pop-up shows the NetSuite error instead of entries.
//
// Client-safe: no server imports here.

export const OPPORTUNITY_FIELD = "custentity_loop_opportunity_log";

/** Every new opportunity starts at the first entry; the rest are set by editing it. */
export const OPPORTUNITY_STATUSES = [
  "To review", "Approved (SR pending)", "Rejected", "SR created in Noodle",
] as const;
export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number];

/** The only status that carries a Noodle SR number. */
export const SR_CREATED_STATUS: OpportunityStatus = "SR created in Noodle";

export interface Opportunity {
  /** The opportunity's # — 1, 2, 3… per project, never reused. */
  num:         number;
  /** YYYY-MM-DD */
  date:        string;
  /** Free text: who is submitting the opportunity. */
  submittedBy: string;
  /** The real need. */
  opportunity: string;
  /** The problem it solves or the value it would provide. */
  value:       string;
  /** What should we do? */
  solution:    string;
  status:      OpportunityStatus;
  /** Noodle service request number; empty unless status is SR_CREATED_STATUS. */
  noodleSr:    string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown) => (typeof v === "string" && ISO_DAY.test(v) ? v : "");
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * One opportunity cleaned to the shape above, or null when it can't be one (no
 * need described). Used both on what NetSuite holds and on what the browser
 * sends, so a hand-edited field can't break the page.
 */
export function cleanOpportunity(v: unknown): Opportunity | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const opportunity = text(r.opportunity, 2000);
  if (!opportunity) return null;
  const status = OPPORTUNITY_STATUSES.find(s => s === r.status) ?? OPPORTUNITY_STATUSES[0];
  return {
    num:         typeof r.num === "number" && Number.isInteger(r.num) && r.num > 0 ? r.num : 0,
    date:        day(r.date),
    submittedBy: text(r.submittedBy, 200),
    opportunity,
    value:       text(r.value, 2000),
    solution:    text(r.solution, 2000),
    status,
    noodleSr:    status === SR_CREATED_STATUS ? text(r.noodleSr, 100) : "",
  };
}

/** The field's raw text → opportunities. Anything unreadable is dropped, not thrown. */
export function parseOpportunities(raw: string | null | undefined): Opportunity[] {
  if (!raw?.trim()) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr)
      ? arr.map(cleanOpportunity).filter((o): o is Opportunity => !!o && o.num > 0)
      : [];
  } catch {
    return [];
  }
}
