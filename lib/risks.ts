// ─── Project risk log ─────────────────────────────────────────────────────────
//
// Each project's risks live as a JSON array in one Long Text field on the
// NetSuite project (job), the same way PM notes live in custentity_user_notes.
// No Supabase table: the team has no access to run migrations there.
//
// The field is custentity_loop_risk_log, a Long Text entity field applied to
// Project, created by hand in NetSuite (Dec 2026). If it is ever missing, the
// Risk log column shows the NetSuite error instead of risks.
//
// Client-safe: no server imports here.

export const RISK_FIELD = "custentity_loop_risk_log";

export const LIKELIHOODS = ["Likely", "Possible", "Unlikely"] as const;
export const IMPACTS     = ["High", "Medium", "Low"] as const;

export type Likelihood = (typeof LIKELIHOODS)[number];
export type Impact     = (typeof IMPACTS)[number];
export type RiskRating = "High" | "Medium" | "Low";
export type RiskStatus = "Open" | "Closed";

export interface Risk {
  /** The risk's # — 1, 2, 3… per project, never reused. */
  num:         number;
  /** YYYY-MM-DD */
  raised:      string;
  description: string;
  /** Free text: what happens if the risk materialises. Distinct from `impact`, the level. */
  impactNote:  string;
  likelihood:  Likelihood;
  impact:      Impact;
  /** Free text: the planned actions to mitigate the risk. */
  mitigation:  string;
  action:      string;
  /** NetSuite employee id. The name is kept too, so a departed owner still reads. */
  ownerId:     number | null;
  ownerName:   string;
  /** YYYY-MM-DD, or "" */
  nextCheck:   string;
  status:      RiskStatus;
  /** YYYY-MM-DD — set when Closed. */
  closed:      string;
  resolution:  string;
}

/** Rating = likelihood × impact, per the PMO's matrix. Derived, never stored. */
const MATRIX: Record<Likelihood, Record<Impact, RiskRating>> = {
  Likely:   { High: "High",   Medium: "High",   Low: "Medium" },
  Possible: { High: "High",   Medium: "Medium", Low: "Low"    },
  Unlikely: { High: "Medium", Medium: "Low",    Low: "Low"    },
};

export const riskRating = (l: Likelihood, i: Impact): RiskRating => MATRIX[l][i];

export const RATING_RANK: Record<RiskRating, number> = { High: 0, Medium: 1, Low: 2 };

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown) => (typeof v === "string" && ISO_DAY.test(v) ? v : "");
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * One risk cleaned to the shape above, or null when it can't be a risk (no
 * description, unknown likelihood/impact). Used both on what NetSuite holds and
 * on what the browser sends, so a hand-edited field can't break the page.
 */
export function cleanRisk(v: unknown): Risk | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const description = text(r.description, 2000);
  const likelihood  = LIKELIHOODS.find(x => x === r.likelihood);
  const impact      = IMPACTS.find(x => x === r.impact);
  if (!description || !likelihood || !impact) return null;
  const num     = typeof r.num === "number" && Number.isInteger(r.num) && r.num > 0 ? r.num : 0;
  const ownerId = typeof r.ownerId === "number" && Number.isInteger(r.ownerId) ? r.ownerId : null;
  const status: RiskStatus = r.status === "Closed" ? "Closed" : "Open";
  return {
    num,
    raised:     day(r.raised),
    description,
    impactNote: text(r.impactNote, 2000),
    likelihood,
    impact,
    mitigation: text(r.mitigation, 2000),
    action:     text(r.action, 2000),
    ownerId,
    ownerName:  text(r.ownerName, 200),
    nextCheck:  day(r.nextCheck),
    status,
    closed:     status === "Closed" ? day(r.closed) : "",
    resolution: status === "Closed" ? text(r.resolution, 2000) : "",
  };
}

/** The field's raw text → risks. Anything unreadable is dropped, not thrown. */
export function parseRisks(raw: string | null | undefined): Risk[] {
  if (!raw?.trim()) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr)
      ? arr.map(cleanRisk).filter((r): r is Risk => !!r && r.num > 0)
      : [];
  } catch {
    return [];
  }
}
