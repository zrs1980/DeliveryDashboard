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
//                custrecord_loop_idea_user_story  Long Text  (shown as "Business case")
//                custrecord_loop_idea_dod         Long Text
//                custrecord_loop_idea_priority    Free-Form Text
//                custrecord_loop_idea_status      Free-Form Text
//                custrecord_loop_idea_jira_link   Free-Form Text
//                custrecord_loop_idea_rejection   Long Text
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
  status:      "custrecord_loop_idea_status",
  jiraLink:    "custrecord_loop_idea_jira_link",
  rejection:   "custrecord_loop_idea_rejection",
} as const;

/** Highest first. Stored as text, so changing the list needs no NetSuite change. */
export const IDEA_PRIORITIES = ["High", "Medium", "Low"] as const;
export type IdeaPriority = (typeof IDEA_PRIORITIES)[number];
export const DEFAULT_PRIORITY: IdeaPriority = "Medium";

/** Every new idea starts at the first one; the rest are set by editing it. Stored as text. */
export const IDEA_STATUSES = [
  "To Review", "In Review", "Approved to include in Jira board", "Added in Jira Board", "Rejected",
] as const;
export type IdeaStatus = (typeof IDEA_STATUSES)[number];
/** The only status that carries a Jira board link. */
export const JIRA_STATUS: IdeaStatus = "Added in Jira Board";
/** The only status that carries a rejection reason — and requires one. */
export const REJECTED_STATUS: IdeaStatus = "Rejected";

export const statusOf = (v: unknown): IdeaStatus =>
  IDEA_STATUSES.find(s => s.toLowerCase() === String(v ?? "").trim().toLowerCase()) ?? IDEA_STATUSES[0];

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
  status:       IdeaStatus;
  /** Empty unless status is JIRA_STATUS. */
  jiraLink:     string;
  /** Empty unless status is REJECTED_STATUS. */
  rejection:    string;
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
    ...statusFields(r.status, r.jiraLink, r.rejection),
  };
}

/** Status plus the two fields that depend on it, each kept only under its own status. */
export function statusFields(status: unknown, jiraLink: unknown, rejection: unknown) {
  const s = statusOf(status);
  return {
    status:    s,
    jiraLink:  s === JIRA_STATUS ? text(jiraLink, 300) : "",
    rejection: s === REJECTED_STATUS ? text(rejection, 4000) : "",
  };
}
