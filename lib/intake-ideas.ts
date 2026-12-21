// ─── Intake ideas ─────────────────────────────────────────────────────────────
//
// Improvements and enhancements spotted by the delivery team or raised by a
// customer, logged on the Intake Ideas tab before anyone decides to build them.
//
// Unlike the per-project logs (risks, escalations, opportunities), an idea is
// not tied to a project, so it is not a JSON array on `job`. Each idea is one
// row of a NetSuite custom record type, created by hand in NetSuite:
//
//   Record type  customrecord_loop_intake_idea   ("Include Name Field" ticked —
//                                                  the Name is the idea name)
//   Fields       custrecord_loop_idea_date        Date
//                custrecord_loop_idea_customer    List/Record → Customer
//                custrecord_loop_idea_submitted_by Free-Form Text
//                custrecord_loop_idea_user_story  Long Text
//                custrecord_loop_idea_dod         Long Text
//                custrecord_loop_idea_priority    Free-Form Text
//
// Until it exists the tab shows the NetSuite error instead of ideas.
//
// Client-safe: no server imports here.

export const IDEA_RECORD = "customrecord_loop_intake_idea";

export const IDEA_FIELDS = {
  date:        "custrecord_loop_idea_date",
  customer:    "custrecord_loop_idea_customer",
  submittedBy: "custrecord_loop_idea_submitted_by",
  userStory:   "custrecord_loop_idea_user_story",
  dod:         "custrecord_loop_idea_dod",
  priority:    "custrecord_loop_idea_priority",
} as const;

/** Highest first. Stored as text, so changing the list needs no NetSuite change. */
export const IDEA_PRIORITIES = ["High", "Medium", "Low"] as const;
export type IdeaPriority = (typeof IDEA_PRIORITIES)[number];
export const DEFAULT_PRIORITY: IdeaPriority = "Medium";

export interface IntakeIdea {
  /** NetSuite internal id of the custom record; 0 for a new idea. */
  id:           number;
  /** YYYY-MM-DD */
  date:         string;
  /** Customer who raised it; null = raised internally by the delivery team. */
  customerId:   number | null;
  /** NetSuite's display name for the customer (read only). */
  customerName: string;
  /** Free text: who logged it. Defaults to the signed-in user. */
  submittedBy:  string;
  name:         string;
  /** The narrative: the problem, the value, the points of view. */
  userStory:    string;
  /** Definition of done. */
  dod:          string;
  priority:     IdeaPriority;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const posInt = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
};

export const priorityOf = (v: unknown): IdeaPriority =>
  IDEA_PRIORITIES.find(p => p.toLowerCase() === String(v ?? "").trim().toLowerCase()) ?? DEFAULT_PRIORITY;

/**
 * An idea cleaned to the shape above, or null when it has no name. Used on
 * what the browser sends; NetSuite rows go through the same limits.
 */
export function cleanIdea(v: unknown): IntakeIdea | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const name = text(r.name, 250);
  if (!name) return null;
  return {
    id:           posInt(r.id) ?? 0,
    date:         typeof r.date === "string" && ISO_DAY.test(r.date) ? r.date : "",
    customerId:   posInt(r.customerId),
    customerName: text(r.customerName, 300),
    submittedBy:  text(r.submittedBy, 200),
    name,
    userStory:    text(r.userStory, 20000),
    dod:          text(r.dod, 20000),
    priority:     priorityOf(r.priority),
  };
}
