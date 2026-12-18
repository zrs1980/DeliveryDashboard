"use client";
import { useEffect, useState } from "react";
import { C } from "@/lib/constants";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { LinkBtn } from "@/components/ui/LinkBtn";
import { HealthSelect, healthColors } from "@/components/health/HealthBadge";
import { NotesPanel } from "@/components/dashboard/NotesPanel";
import { TaskModal } from "@/components/dashboard/TaskModal";
import { fmtH, fmtPct, fmtD } from "@/lib/health";
import { isDone, isBlocked } from "@/lib/clickup";
import { STATUS_STYLES } from "@/lib/constants";
import type { Project, ProjectHealth, ProjectNote, ProjectPhase, CUTask } from "@/lib/types";
import { ProjectTaskPanel } from "@/components/dashboard/ProjectTaskPanel";
import { isOpenCase, caseMatchesProject, casePriorityRank, type TaskCase } from "@/components/dashboard/TaskCases";
import { supportTier, scopeKey, type CaseScopeResult } from "@/lib/support-scope";
import { RiskLogModal, ratingStyle } from "@/components/dashboard/RiskLogModal";
import { riskRating, RATING_RANK, type Risk } from "@/lib/risks";
import { EscalationLogModal } from "@/components/dashboard/EscalationLogModal";
import type { Escalation } from "@/lib/escalations";
import { OpportunityLogModal } from "@/components/dashboard/OpportunityLogModal";
import type { Opportunity } from "@/lib/opportunities";

interface Props {
  projects: Project[];
  phases: ProjectPhase[];
  onProjectsChange: (updated: Project[]) => void;
  /**
   * "support" — the Projects tab's Support projects list: no PM, Billable, Phase
   * or Go-Live columns; Progress is hours consumed; Hours shows
   * consumed / total for MSAs only and Hours Left is MSA-only; adds Open Cases
   * and Renewal Date; sorts by type first.
   */
  variant?: "delivery" | "support";
  /** NetSuite support cases, for the Support list's Open Cases column. */
  cases?: TaskCase[];
}

type SortKey =
  | "health"
  | "client"
  | "pm"
  | "type"
  | "pct"
  | "actual"
  | "billable"
  | "rem"
  | "phase"
  | "golive"
  | "kickoff"
  | "renewal"
  | "cases"
  | "notes";

type SortDir = "asc" | "desc";

// ─── Helpers ──────────────────────────────────────────────────────────────────

const hColor = (h: ProjectHealth) => healthColors(h).color;

// Ascending puts Critical first, then On Hold; "Not set" sorts last.
const healthRank = (h: ProjectHealth) =>
  h === "red" ? 0 : h === "yellow" ? 1 : h === "green" ? 2 : h === "hold" ? 3 : 4;

// Hours Left column: total budget − billable hours logged. Same total as the
// Billable column (actual + rem = budget_hours), so the two cells reconcile.
const billableLeft = (p: Project) => p.actual + p.rem - p.billableHours;

// ── Support projects ──
// Every type shows this month's logged time; only MSAs are measured against
// their monthly allowance (custentity9) — Progress, consumed / total, Hours Left.
const isMsa = (p: Project) => !!p.support && /managed service/i.test(p.projectType);

/** Hours Left at or below this is flagged. */
const LOW_HOURS_LEFT = 5;

/** custentity9 − actual time this month, MSAs only; null otherwise. */
const monthLeft = (p: Project): number | null =>
  isMsa(p) && p.support!.monthlyHours != null
    ? p.support!.monthlyHours - p.support!.monthActual
    : null;

/** Hours consumed as the Support Hours column shows them: this month's actual time, every type. */
const supportConsumed = (p: Project) => p.support?.monthActual ?? 0;

/**
 * Open cases for one project. A case's company is either the project's job or
 * its customer — the same rule the Tasks tab uses — so a customer-level case
 * counts against each of that customer's projects listed here.
 */
const openCasesFor = (p: Project, cases: TaskCase[]) =>
  cases.filter(c => isOpenCase(c) && caseMatchesProject(c, p))
    .sort((a, b) => (casePriorityRank(a.priority) ?? 9) - (casePriorityRank(b.priority) ?? 9)
      || Number(b.caseNumber) - Number(a.caseNumber));

/** Open cases on this project whose Authorized contact box is unticked. */
const unauthorizedCasesFor = (p: Project, cases: TaskCase[]) =>
  openCasesFor(p, cases).filter(c => c.authorizedContact === false);

/** Whether the Authorized contact flag was read at all (false when the field is missing). */
const authorizedKnown = (cases: TaskCase[]) => cases.some(c => c.authorizedContact != null);

const NS_CASE_URL = (id: string) =>
  `https://3550424.app.netsuite.com/app/crm/support/supportcase.nl?id=${id}&whence=`;

/**
 * Support Progress, MSAs only: this month's actual / custentity9. Null (shown
 * as "—") for every other type, or with no monthly hours set.
 */
const consumedShare = (p: Project): number | null => {
  if (!isMsa(p)) return null;
  const m = p.support!.monthlyHours;
  return m && m > 0 ? p.support!.monthActual / m : null;
};

/** Share of the current month elapsed, for the Support Progress marker. */
const monthElapsed = () => {
  const now  = new Date();
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return now.getDate() / days;
};

/** Sort order on the Support tab: MSA, then the support tiers, then General Consulting. */
const supportTypeRank = (t: string) => {
  const s = t.toLowerCase();
  return s.includes("managed service") ? 0
    : s.includes("support") ? 1
    : s.includes("general consulting") ? 2
    : 3;
};

/** A missing value sorts last whichever way the column is sorted. */
const nullsLast = (a: number | null, b: number | null, mult: number) =>
  a === null && b === null ? 0 : a === null ? 1 : b === null ? -1 : (a - b) * mult;

// Type chip label. Support projects carry NetSuite's jobtype name, so anything
// else is abbreviated to its initials ("Managed Services Agreement" → "MSA");
// the full name is the chip's tooltip.
const typeShort = (t: string) =>
  t === "Implementation" ? "Impl"
  : t === "Service" ? "Svc"
  : t.split(/\s+/).filter(Boolean).map(w => w[0].toUpperCase()).join("") || "—";

/**
 * The Phase column: the latest phase whose NetSuite status is In Progress
 * (projecttask.status reads "PROGRESS"). "Latest" = highest task id, i.e. the
 * phase created furthest down the plan. No In Progress phase → no phase shown;
 * hours are deliberately not used to guess one.
 */
function getActivePhase(phases: ProjectPhase[], projectId: number): ProjectPhase | null {
  const inProgress = phases.filter(ph =>
    ph.projectId === projectId && (ph.phaseStatus ?? "").toUpperCase().includes("PROGRESS"),
  );
  if (inProgress.length === 0) return null;
  return inProgress.reduce((a, b) => b.phaseId > a.phaseId ? b : a);
}

function sortProjects(
  projects: Project[],
  phases: ProjectPhase[],
  key: SortKey,
  dir: SortDir,
  variant: "delivery" | "support",
  cases: TaskCase[],
): Project[] {
  const multiplier = dir === "asc" ? 1 : -1;
  const support    = variant === "support";
  // The Hours / Hours Left figures each row actually shows.
  const hoursShown = (p: Project) => support ? supportConsumed(p) : p.actual;
  const leftShown  = (p: Project) => support ? monthLeft(p) : billableLeft(p);

  return [...projects].sort((a, b) => {
    let cmp = 0;

    switch (key) {
      case "health":
        cmp = healthRank(a.health) - healthRank(b.health);
        break;
      case "client":
        cmp = a.client.localeCompare(b.client);
        break;
      case "pm":
        cmp = a.pm.localeCompare(b.pm);
        break;
      case "type":
        cmp = support
          ? supportTypeRank(a.projectType) - supportTypeRank(b.projectType)
            || a.projectType.localeCompare(b.projectType)
            || a.client.localeCompare(b.client)
          : a.projectType.localeCompare(b.projectType)
            || a.client.localeCompare(b.client);
        break;
      case "pct":
        if (support) return nullsLast(consumedShare(a), consumedShare(b), multiplier);
        cmp = a.pct - b.pct;
        break;
      case "actual":
        cmp = hoursShown(a) - hoursShown(b);
        break;
      case "billable":
        cmp = a.billableHours - b.billableHours;
        break;
      case "rem":
        return nullsLast(leftShown(a), leftShown(b), multiplier);
      case "renewal":
        return nullsLast(a.support?.renewalDaysLeft ?? null, b.support?.renewalDaysLeft ?? null, multiplier);
      case "cases":
        cmp = openCasesFor(a, cases).length - openCasesFor(b, cases).length;
        break;
      case "phase": {
        const phA = getActivePhase(phases, a.id)?.phaseName ?? "";
        const phB = getActivePhase(phases, b.id)?.phaseName ?? "";
        cmp = phA.localeCompare(phB);
        break;
      }
      case "kickoff":
        // Projects without a kick-off date (and Service projects) sort last.
        if (!a.kickoffDate && !b.kickoffDate) cmp = 0;
        else if (!a.kickoffDate) cmp = 1;
        else if (!b.kickoffDate) cmp = -1;
        else cmp = a.kickoffDate.localeCompare(b.kickoffDate);
        break;
      case "golive":
        if (a.daysLeft === null && b.daysLeft === null) cmp = 0;
        else if (a.daysLeft === null) cmp = 1;
        else if (b.daysLeft === null) cmp = -1;
        else cmp = a.daysLeft - b.daysLeft;
        break;
      case "notes":
        cmp = a.notes.length - b.notes.length;
        break;
    }

    return cmp * multiplier;
  });
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const CELL: React.CSSProperties = {
  padding: "10px 12px",
  verticalAlign: "middle",
};

function thStyle(
  active: boolean,
  hovered: boolean
): React.CSSProperties {
  return {
    padding: "8px 12px",
    textAlign: "left",
    fontSize: 11,
    fontWeight: 700,
    color: active ? C.text : C.textSub,
    textTransform: "uppercase",
    letterSpacing: "0.05em",
    borderBottom: `1px solid ${C.border}`,
    whiteSpace: "nowrap",
    cursor: "pointer",
    userSelect: "none",
    background: hovered ? "#EEF1F5" : "transparent",
    transition: "background 0.1s",
  };
}

// ─── Metrics panel ────────────────────────────────────────────────────────────

function RiskBadge({ label, color, bg, bd }: { label: string; color: string; bg: string; bd: string }) {
  return (
    <span style={{
      fontSize: 11, fontWeight: 700, borderRadius: 5, padding: "2px 8px",
      background: bg, color, border: `1px solid ${bd}`,
    }}>
      {label}
    </span>
  );
}

function MetricsPanel({ p, phases, onTaskClick }: { p: Project; phases: ProjectPhase[]; onTaskClick: (tasks: CUTask[], title: string) => void }) {
  const totalH = p.actual + p.rem;
  const spi = p.burnRate > 0.01 ? (p.pct / p.burnRate).toFixed(2) : "—";
  const cpi = spi; // hour-based — same as SPI

  const totalTasks = p.tasks.length;
  const doneTasks  = p.tasks.filter(isDone).length;
  const openTasks  = totalTasks - doneTasks;
  const now        = Date.now();
  const overdueTasks = p.tasks.filter(t =>
    !isDone(t) && t.due_date && parseInt(t.due_date) < now
  ).length;

  const shownMilestones = p.milestones.slice(0, 3);
  const shownNotes      = [...p.notes]
    .sort((a, b) => b.ts.localeCompare(a.ts))
    .slice(0, 2);

  const sectionLabel: React.CSSProperties = {
    fontSize: 11, fontWeight: 700, color: C.textSub,
    textTransform: "uppercase", letterSpacing: "0.06em",
    marginBottom: 6,
  };

  const metric: React.CSSProperties = {
    display: "flex", flexDirection: "column", gap: 2,
    minWidth: 80,
  };

  const metricVal: React.CSSProperties = {
    fontFamily: C.mono, fontSize: 14, fontWeight: 700, color: C.text,
  };

  const metricLabel: React.CSSProperties = {
    fontSize: 10, color: C.textSub, textTransform: "uppercase", letterSpacing: "0.05em",
  };

  const divider: React.CSSProperties = {
    width: 1, background: C.border, alignSelf: "stretch", margin: "0 4px",
  };

  return (
    <div style={{
      padding: "16px 20px",
      background: "#F2F5FB",
      borderTop: `1px dashed ${C.border}`,
      display: "grid",
      gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
      gap: "20px 28px",
    }}>

      {/* Earned Value */}
      <div>
        <div style={sectionLabel}>Earned Value</div>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <div style={metric}>
            <span style={metricVal}>{fmtH(totalH)}</span>
            <span style={metricLabel}>BAC (Budget)</span>
          </div>
          <div style={metric}>
            <span style={metricVal}>{fmtH(p.actual)}</span>
            <span style={metricLabel}>Actual Cost</span>
          </div>
          <div style={metric}>
            <span style={{ ...metricVal, color: p.rem < 20 ? C.red : p.rem < 50 ? C.yellow : C.green }}>
              {fmtH(p.rem)}
            </span>
            <span style={metricLabel}>ETC (Remaining)</span>
          </div>
          <div style={metric}>
            <span style={{
              ...metricVal,
              color: typeof spi === "string" || parseFloat(spi) >= 0.9
                ? C.green
                : parseFloat(spi) >= 0.7 ? C.yellow : C.red,
            }}>
              {spi}
            </span>
            <span style={metricLabel}>SPI</span>
          </div>
          <div style={metric}>
            <span style={{
              ...metricVal,
              color: typeof cpi === "string" || parseFloat(cpi) >= 0.9
                ? C.green
                : parseFloat(cpi) >= 0.7 ? C.yellow : C.red,
            }}>
              {cpi}
            </span>
            <span style={metricLabel}>CPI</span>
          </div>
        </div>
      </div>

      {/* Task Health */}
      <div>
        <div style={sectionLabel}>Task Health</div>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <div style={metric}>
            <span style={metricVal}>{totalTasks}</span>
            <span style={metricLabel}>Total</span>
          </div>
          <div style={metric}>
            <span style={{ ...metricVal, color: C.green }}>{doneTasks}</span>
            <span style={metricLabel}>Done</span>
          </div>
          <div style={metric}>
            <span style={{ ...metricVal, color: C.blue }}>{openTasks}</span>
            <span style={metricLabel}>Open</span>
          </div>

          {/* Clickable: Overdue */}
          {(() => {
            const overdue = p.tasks.filter(t => !isDone(t) && !!t.due_date && parseInt(t.due_date) < now);
            return (
              <div style={metric}>
                <button
                  onClick={() => overdue.length > 0 && onTaskClick(overdue, `Overdue Tasks — ${p.client}`)}
                  style={{
                    ...metricVal, color: overdue.length > 0 ? C.red : C.textSub,
                    background: "none", border: "none", padding: 0, cursor: overdue.length > 0 ? "pointer" : "default",
                    fontFamily: C.mono, textDecoration: overdue.length > 0 ? "underline" : "none",
                    textDecorationStyle: "dotted", textUnderlineOffset: 3,
                  }}
                >
                  {overdue.length}
                </button>
                <span style={metricLabel}>Overdue</span>
              </div>
            );
          })()}

          {/* Clickable: Blocked */}
          <div style={metric}>
            <button
              onClick={() => p.blocked.length > 0 && onTaskClick(p.blocked, `Blocked Tasks — ${p.client}`)}
              style={{
                ...metricVal, color: p.blocked.length > 0 ? C.red : C.textSub,
                background: "none", border: "none", padding: 0, cursor: p.blocked.length > 0 ? "pointer" : "default",
                fontFamily: C.mono, textDecoration: p.blocked.length > 0 ? "underline" : "none",
                textDecorationStyle: "dotted", textUnderlineOffset: 3,
              }}
            >
              {p.blocked.length}
            </button>
            <span style={metricLabel}>Blocked</span>
          </div>

          {/* Clickable: Client Pending */}
          <div style={metric}>
            <button
              onClick={() => p.clientPending.length > 0 && onTaskClick(p.clientPending, `Client Pending — ${p.client}`)}
              style={{
                ...metricVal, color: p.clientPending.length > 0 ? C.yellow : C.textSub,
                background: "none", border: "none", padding: 0, cursor: p.clientPending.length > 0 ? "pointer" : "default",
                fontFamily: C.mono, textDecoration: p.clientPending.length > 0 ? "underline" : "none",
                textDecorationStyle: "dotted", textUnderlineOffset: 3,
              }}
            >
              {p.clientPending.length}
            </button>
            <span style={metricLabel}>Client Pending</span>
          </div>
        </div>
      </div>

      {/* Risk Flags */}
      <div>
        <div style={sectionLabel}>Risk Flags</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {p.rem < 20 && (
            <RiskBadge label="Low Budget" color={C.red} bg={C.redBg} bd={C.redBd} />
          )}
          {p.isOverdue && (
            <RiskBadge label="Overdue" color={C.red} bg={C.redBg} bd={C.redBd} />
          )}
          {p.blocked.length > 0 && (
            <RiskBadge label="Blocked Tasks" color={C.orange} bg={C.orangeBg} bd={C.orangeBd} />
          )}
          {p.clientPending.length > 0 && (
            <RiskBadge label="Client Pending" color={C.yellow} bg={C.yellowBg} bd={C.yellowBd} />
          )}
          {!p.goliveDate && (
            <RiskBadge label="No Go-Live Date" color={C.textMid} bg={C.alt} bd={C.border} />
          )}
          {p.rem >= 20 && !p.isOverdue && p.blocked.length === 0 && p.clientPending.length === 0 && p.goliveDate && (
            <span style={{ fontSize: 12, color: C.green, fontWeight: 600 }}>No active flags</span>
          )}
        </div>
      </div>

      {/* Milestones */}
      {shownMilestones.length > 0 && (
        <div>
          <div style={sectionLabel}>Milestones</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            {shownMilestones.map(m => {
              const st = m.status.status.toLowerCase();
              const style = STATUS_STYLES[st] ?? { bg: C.alt, color: C.textMid, bd: C.border, label: m.status.status };
              return (
                <div key={m.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{
                    fontSize: 10, fontWeight: 700, borderRadius: 4, padding: "1px 6px",
                    background: style.bg, color: style.color, border: `1px solid ${style.bd}`,
                    whiteSpace: "nowrap",
                  }}>
                    {style.label}
                  </span>
                  <span style={{ fontSize: 12, color: C.text }}>{m.name}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* PM Notes */}
      {shownNotes.length > 0 && (
        <div style={{ gridColumn: "1 / -1" }}>
          <div style={sectionLabel}>PM Notes (recent)</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {shownNotes.map(note => (
              <div
                key={note.id}
                style={{
                  background: C.surface, border: `1px solid ${C.border}`,
                  borderRadius: 6, padding: "8px 12px",
                }}
              >
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 4 }}>
                  <span style={{
                    fontSize: 11, fontWeight: 700, color: C.blue,
                    background: C.blueBg, border: `1px solid ${C.blueBd}`,
                    borderRadius: 4, padding: "1px 6px",
                  }}>
                    {note.author || "PM"}
                  </span>
                  <span style={{ fontSize: 11, color: C.textSub }}>
                    {new Date(note.ts).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 12, color: C.text, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
                  {note.text}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Sortable TH ──────────────────────────────────────────────────────────────

function SortTh({
  col,
  sortKey,
  sortDir,
  onSort,
  children,
  style: extraStyle,
}: {
  col: SortKey;
  sortKey: SortKey;
  sortDir: SortDir;
  onSort: (k: SortKey) => void;
  children: React.ReactNode;
  style?: React.CSSProperties;
}) {
  const [hovered, setHovered] = useState(false);
  const active = col === sortKey;

  return (
    <th
      onClick={() => onSort(col)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ ...thStyle(active, hovered), ...extraStyle }}
    >
      {children}
      {active && (
        <span style={{ marginLeft: 4, fontSize: 10 }}>
          {sortDir === "asc" ? "↑" : "↓"}
        </span>
      )}
    </th>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export function ProjectTable({ projects, phases, onProjectsChange, variant = "delivery", cases = [] }: Props) {
  const support = variant === "support";
  // Support opens sorted by type: MSA → support tiers → General Consulting.
  const [sortKey, setSortKey]       = useState<SortKey>("type");
  const [sortDir, setSortDir]       = useState<SortDir>("asc");
  const [expandedNotes, setExpandedNotes] = useState<Set<number>>(new Set());
  const [expandedMetrics, setExpandedMetrics] = useState<Set<number>>(new Set());
  const [expandedTasks, setExpandedTasks] = useState<Set<number>>(new Set());
  const [hoveredRow, setHoveredRow] = useState<number | null>(null);
  const [taskModal, setTaskModal]   = useState<{ tasks: CUTask[]; title: string } | null>(null);
  const [editingGoLive, setEditingGoLive] = useState<number | null>(null);
  const [goLiveDraft, setGoLiveDraft]     = useState<string>("");
  const [goLiveSaving, setGoLiveSaving]   = useState<number | null>(null);
  const [statusSaving, setStatusSaving]   = useState<number | null>(null);
  const [editingKickoff, setEditingKickoff] = useState<number | null>(null);
  const [kickoffDraft, setKickoffDraft]     = useState<string>("");
  const [kickoffSaving, setKickoffSaving]   = useState<number | null>(null);
  // Open Cases list for one project, positioned fixed beside its button (the
  // table wrapper scrolls horizontally, so an absolute pop-over would clip).
  const [casesPop, setCasesPop] = useState<{ projectId: number; top: number; left: number; kind: "open" | "scope" | "unauth" } | null>(null);

  // Out of Scope column: open cases on support projects, each checked by Claude
  // against its project's agreement (/api/support/case-scope). Keyed case|tier.
  const [scope, setScope] = useState<{ loading: boolean; error: string | null; byKey: Record<string, CaseScopeResult> }>(
    { loading: false, error: null, byKey: {} });
  const scopeItems = support
    ? [...new Map(projects.flatMap(p => {
        const tier = supportTier(p.projectType);
        return tier ? openCasesFor(p, cases).map(c => [scopeKey(c.id, tier), { caseId: c.id, tier }] as const) : [];
      })).values()]
    : [];
  const scopeSig = scopeItems.map(i => scopeKey(i.caseId, i.tier)).sort().join(",");
  useEffect(() => {
    if (!support || !scopeSig) return;
    let cancelled = false;
    setScope(s => ({ ...s, loading: true, error: null }));
    fetch("/api/support/case-scope", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: scopeItems }),
    })
      .then(async r => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
        return j as { results: CaseScopeResult[] };
      })
      .then(j => {
        if (cancelled) return;
        const byKey: Record<string, CaseScopeResult> = {};
        for (const r of j.results) byKey[scopeKey(r.caseId, r.tier)] = r;
        setScope({ loading: false, error: null, byKey });
      })
      .catch(e => { if (!cancelled) setScope(s => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) })); });
    return () => { cancelled = true; };
    // scopeSig stands in for scopeItems, which is rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [support, scopeSig]);

  // Risk log column (delivery only): every shown project's log in one request,
  // read from custentity_loop_risk_log. A failure leaves the column usable —
  // the pop-up shows the error rather than an empty log.
  const [riskLog, setRiskLog] = useState<{ loading: boolean; error: string | null; byId: Record<string, Risk[]> }>(
    { loading: false, error: null, byId: {} });
  const [riskModal, setRiskModal] = useState<number | null>(null);
  const riskSig = support ? "" : projects.map(p => p.id).sort((a, b) => a - b).join(",");
  useEffect(() => {
    if (!riskSig) return;
    let cancelled = false;
    setRiskLog(s => ({ ...s, loading: true, error: null }));
    fetch(`/api/projects/risks?projectIds=${riskSig}`)
      .then(async r => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
        return j as { risks: Record<string, Risk[]> };
      })
      .then(j => { if (!cancelled) setRiskLog({ loading: false, error: null, byId: j.risks ?? {} }); })
      .catch(e => { if (!cancelled) setRiskLog(s => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) })); });
    return () => { cancelled = true; };
  }, [riskSig]);

  // Escalation log column (delivery only): same shape as the risk log, read from
  // custentity_loop_escalation_log. The chip shows how many times each project
  // has taken its escalation path.
  const [escLog, setEscLog] = useState<{ loading: boolean; error: string | null; byId: Record<string, Escalation[]> }>(
    { loading: false, error: null, byId: {} });
  const [escModal, setEscModal] = useState<number | null>(null);
  useEffect(() => {
    if (!riskSig) return;
    let cancelled = false;
    setEscLog(s => ({ ...s, loading: true, error: null }));
    fetch(`/api/projects/escalations?projectIds=${riskSig}`)
      .then(async r => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
        return j as { escalations: Record<string, Escalation[]> };
      })
      .then(j => { if (!cancelled) setEscLog({ loading: false, error: null, byId: j.escalations ?? {} }); })
      .catch(e => { if (!cancelled) setEscLog(s => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) })); });
    return () => { cancelled = true; };
  }, [riskSig]);

  // Opportunities Log column (both variants, so not keyed on riskSig): read from
  // custentity_loop_opportunity_log, same shape as the logs above.
  const [oppLog, setOppLog] = useState<{ loading: boolean; error: string | null; byId: Record<string, Opportunity[]> }>(
    { loading: false, error: null, byId: {} });
  const [oppModal, setOppModal] = useState<number | null>(null);
  const oppSig = projects.map(p => p.id).sort((a, b) => a - b).join(",");
  useEffect(() => {
    if (!oppSig) return;
    let cancelled = false;
    setOppLog(s => ({ ...s, loading: true, error: null }));
    fetch(`/api/projects/opportunities?projectIds=${oppSig}`)
      .then(async r => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
        return j as { opportunities: Record<string, Opportunity[]> };
      })
      .then(j => { if (!cancelled) setOppLog({ loading: false, error: null, byId: j.opportunities ?? {} }); })
      .catch(e => { if (!cancelled) setOppLog(s => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) })); });
    return () => { cancelled = true; };
  }, [oppSig]);

  /** Open cases on this project that the check judged billable or needing a SOW. */
  const outOfScopeFor = (p: Project) => {
    const tier = supportTier(p.projectType);
    if (!tier) return [];
    return openCasesFor(p, cases)
      .map(c => ({ c, r: scope.byKey[scopeKey(c.id, tier)] }))
      .filter((x): x is { c: TaskCase; r: CaseScopeResult } => !!x.r && x.r.verdict !== "in_scope");
  };

  function handleSort(col: SortKey) {
    if (col === sortKey) {
      setSortDir(d => d === "asc" ? "desc" : "asc");
    } else {
      setSortKey(col);
      // Default direction: health asc = red first, most others asc is natural
      setSortDir("asc");
    }
  }

  function toggleNotes(id: number) {
    setExpandedNotes(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function toggleMetrics(id: number) {
    setExpandedMetrics(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function toggleTasks(id: number) {
    setExpandedTasks(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function handleNotesChange(projectId: number, updated: ProjectNote[]) {
    onProjectsChange(
      projects.map(p => p.id === projectId ? { ...p, notes: updated } : p)
    );
  }

  function startEditGoLive(p: Project) {
    // Convert goliveDate (ISO string or "YYYY-MM-DD") to input[type=date] value
    const val = p.goliveDate ? p.goliveDate.slice(0, 10) : "";
    setGoLiveDraft(val);
    setEditingGoLive(p.id);
  }

  async function saveKickoff(projectId: number) {
    setKickoffSaving(projectId);
    try {
      const res = await fetch(`/api/projects/${projectId}/kickoff`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: kickoffDraft || null }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert("Failed to save kick-off date: " + (data.error ?? res.statusText));
        return;
      }
      onProjectsChange(projects.map(p => p.id === projectId ? { ...p, kickoffDate: kickoffDraft || null } : p));
      setEditingKickoff(null);
    } finally {
      setKickoffSaving(null);
    }
  }

  async function saveGoLive(projectId: number) {
    setGoLiveSaving(projectId);
    try {
      const res = await fetch(`/api/projects/${projectId}/golive`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: goLiveDraft || null }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert("Failed to save go-live date: " + (data.error ?? res.statusText));
        return;
      }
      // Update local state
      const today    = new Date(); today.setHours(0, 0, 0, 0);
      const newDate  = goLiveDraft || null;
      const goLive   = newDate ? new Date(newDate + "T00:00:00") : null;
      const daysLeft = goLive ? Math.round((goLive.getTime() - today.getTime()) / 86400000) : null;
      const isOverdue = daysLeft !== null && daysLeft < 0;

      onProjectsChange(
        projects.map(p =>
          p.id === projectId
            ? { ...p, goliveDate: newDate, daysLeft, isOverdue }
            : p
        )
      );
      setEditingGoLive(null);
    } finally {
      setGoLiveSaving(null);
    }
  }

  async function saveStatus(projectId: number, status: ProjectHealth) {
    setStatusSaving(projectId);
    try {
      const res = await fetch(`/api/projects/${projectId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert("Failed to save status: " + (data.error ?? res.statusText));
        return;
      }
      onProjectsChange(
        projects.map(p =>
          p.id === projectId
            ? { ...p, health: data.health }
            : p
        )
      );
    } finally {
      setStatusSaving(null);
    }
  }

  if (projects.length === 0) {
    return (
      <div style={{ padding: 32, textAlign: "center", color: C.textSub }}>
        No active projects found.
      </div>
    );
  }

  const sorted = sortProjects(projects, phases, sortKey, sortDir, variant, cases);
  // Expansion rows span the whole table. Support: expand, Project, Type,
  // Progress, Hours, Hours Left, Open Cases, Out of Scope, Non-authorized cases,
  // Renewal Date, Opportunities Log, Notes, Links.
  const colCount = support ? 13 : 16;

  const thProps = { sortKey, sortDir, onSort: handleSort };

  const popProject = casesPop ? projects.find(p => p.id === casesPop.projectId) ?? null : null;
  const popCases   = popProject
    ? casesPop!.kind === "scope"
      ? outOfScopeFor(popProject)
      : casesPop!.kind === "unauth"
      ? unauthorizedCasesFor(popProject, cases).map(c => ({ c, r: undefined as CaseScopeResult | undefined }))
      : openCasesFor(popProject, cases).map(c => ({ c, r: undefined as CaseScopeResult | undefined }))
    : [];

  return (
    <div style={{ position: "relative" }}>
      {casesPop && popProject && (
        <>
          {/* Click-away backdrop */}
          <div onClick={() => setCasesPop(null)} style={{ position: "fixed", inset: 0, zIndex: 998 }} />
          <div style={{
            position: "fixed", top: casesPop.top, left: casesPop.left, zIndex: 999,
            width: 380, maxHeight: 320, overflowY: "auto",
            background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8,
            boxShadow: C.shMd, padding: "10px 12px", fontFamily: C.font,
          }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: C.textSub, textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 6 }}>
              {casesPop.kind === "scope" ? "Out of scope" : casesPop.kind === "unauth" ? "Non-authorized cases" : "Open cases"} · {popProject.client}
            </div>
            {popCases.map(({ c, r }) => (
              <a
                key={c.id}
                href={NS_CASE_URL(c.id)}
                target="_blank"
                rel="noreferrer"
                style={{ display: "block", padding: "6px 0", borderTop: `1px solid ${C.border}`, textDecoration: "none" }}
              >
                <div style={{ fontSize: 12, fontWeight: 600, color: C.blue }}>
                  #{c.caseNumber} {c.title} ↗
                </div>
                <div style={{ fontSize: 11, color: C.textSub }}>
                  {c.status} · {c.priority} · {c.assigned}
                </div>
                {r && (
                  <div style={{ fontSize: 11, color: C.text, marginTop: 3 }}>
                    <span style={{
                      fontSize: 9.5, fontWeight: 700, padding: "1px 5px", borderRadius: 4, marginRight: 5,
                      background: C.yellowBg, color: C.yellow, border: `1px solid ${C.yellowBd}`,
                    }}>
                      ⚠ {r.verdict === "sow" ? "Needs SOW" : "Billable"}
                    </span>
                    {r.reason}
                  </div>
                )}
              </a>
            ))}
            {casesPop.kind === "scope" && (
              <div style={{ fontSize: 10, color: C.textSub, borderTop: `1px solid ${C.border}`, paddingTop: 6 }}>
                Judged by AI from the case&apos;s opening message — check before billing.
              </div>
            )}
          </div>
        </>
      )}
      {riskModal !== null && (
        <RiskLogModal
          projectId={riskModal}
          title={projects.find(p => p.id === riskModal)?.label ?? `Project ${riskModal}`}
          risks={riskLog.byId[String(riskModal)] ?? []}
          loadError={riskLog.error}
          onRisksChange={updated => setRiskLog(s => ({ ...s, byId: { ...s.byId, [String(riskModal)]: updated } }))}
          onClose={() => setRiskModal(null)}
        />
      )}
      {escModal !== null && (
        <EscalationLogModal
          projectId={escModal}
          title={projects.find(p => p.id === escModal)?.label ?? `Project ${escModal}`}
          escalations={escLog.byId[String(escModal)] ?? []}
          loadError={escLog.error}
          onEscalationsChange={updated => setEscLog(s => ({ ...s, byId: { ...s.byId, [String(escModal)]: updated } }))}
          onClose={() => setEscModal(null)}
        />
      )}
      {oppModal !== null && (
        <OpportunityLogModal
          projectId={oppModal}
          title={projects.find(p => p.id === oppModal)?.label ?? `Project ${oppModal}`}
          opportunities={oppLog.byId[String(oppModal)] ?? []}
          loadError={oppLog.error}
          onOpportunitiesChange={updated => setOppLog(s => ({ ...s, byId: { ...s.byId, [String(oppModal)]: updated } }))}
          onClose={() => setOppModal(null)}
        />
      )}
      {taskModal && (
        <TaskModal
          title={taskModal.title}
          tasks={taskModal.tasks}
          onClose={() => setTaskModal(null)}
        />
      )}
    <div style={{ overflowX: "auto" }}>
      <table style={{
        width: "100%",
        borderCollapse: "collapse",
        fontFamily: C.font,
      }}>
        <thead>
          <tr style={{ background: C.alt }}>
            {/* Expand button col — no sort */}
            <th style={{
              padding: "8px 6px 8px 12px",
              width: 28,
              borderBottom: `1px solid ${C.border}`,
            }} />
            <SortTh col="health" {...thProps}>
              Project
            </SortTh>
            {!support && <SortTh col="pm" {...thProps}>PM</SortTh>}
            <SortTh col="type" {...thProps}>Type</SortTh>
            <SortTh col="pct" {...thProps} style={{ minWidth: 130 }}>Progress</SortTh>
            <SortTh col="actual" {...thProps}>Hours</SortTh>
            {!support && <SortTh col="billable" {...thProps}>Billable</SortTh>}
            <SortTh col="rem" {...thProps}>Hours Left</SortTh>
            {!support && <SortTh col="phase" {...thProps}>Phase</SortTh>}
            {!support && <SortTh col="kickoff" {...thProps}>Kick-off</SortTh>}
            {!support && <SortTh col="golive" {...thProps}>Go-Live</SortTh>}
            {support && <SortTh col="cases" {...thProps}>Open Cases</SortTh>}
            {support && (
              <th
                title="Open cases that look outside the project's support agreement, judged by AI from each case's opening message"
                style={{
                  padding: "8px 12px", textAlign: "left",
                  fontSize: 11, fontWeight: 700, color: C.textSub,
                  textTransform: "uppercase", letterSpacing: "0.05em",
                  borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap",
                }}
              >
                Out of Scope
              </th>
            )}
            {support && (
              <th
                title="Open cases whose Authorized contact box (custevent_authorized_contact) is not ticked in NetSuite"
                style={{
                  padding: "8px 12px", textAlign: "left",
                  fontSize: 11, fontWeight: 700, color: C.textSub,
                  textTransform: "uppercase", letterSpacing: "0.05em",
                  borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap",
                }}
              >
                Non-authorized cases
              </th>
            )}
            {support && <SortTh col="renewal" {...thProps}>Renewal Date</SortTh>}
            {!support && (
              <th style={{
                padding: "8px 12px", textAlign: "left",
                fontSize: 11, fontWeight: 700, color: C.textSub,
                textTransform: "uppercase", letterSpacing: "0.05em",
                borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap",
              }}>
                Risk log
              </th>
            )}
            {!support && (
              <th style={{
                padding: "8px 12px", textAlign: "left",
                fontSize: 11, fontWeight: 700, color: C.textSub,
                textTransform: "uppercase", letterSpacing: "0.05em",
                borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap",
              }}>
                Escalation log
              </th>
            )}
            <th style={{
              padding: "8px 12px", textAlign: "left",
              fontSize: 11, fontWeight: 700, color: C.textSub,
              textTransform: "uppercase", letterSpacing: "0.05em",
              borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap",
            }}>
              Opportunities Log
            </th>
            <SortTh col="notes" {...thProps}>Notes</SortTh>
            {/* Links — no sort */}
            <th style={{
              padding: "8px 12px",
              fontSize: 11, fontWeight: 700, color: C.textSub,
              textTransform: "uppercase", letterSpacing: "0.05em",
              borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap",
            }}>
              Links
            </th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((p, i) => {
            const hoursLeft   = billableLeft(p);
            const remColor    = hoursLeft < 20 ? C.red : hoursLeft < 50 ? C.yellow : C.green;
            const rowBg       = hoveredRow === p.id
              ? "#ECF0F7"
              : i % 2 === 0 ? C.surface : C.alt;
            const notesOpen   = expandedNotes.has(p.id);
            const metricsOpen = expandedMetrics.has(p.id);
            const tasksOpen   = expandedTasks.has(p.id);
            const noteCount   = p.notes.length;
            const anyExpanded = notesOpen || metricsOpen || tasksOpen;

            const activePhase   = getActivePhase(phases, p.id);
            const phaseName     = activePhase
              ? activePhase.phaseName.length > 14
                ? activePhase.phaseName.slice(0, 14) + "…"
                : activePhase.phaseName
              : null;

            const borderB = anyExpanded ? "none" : `1px solid ${C.border}`;
            const cellStyle = (extra?: React.CSSProperties): React.CSSProperties => ({
              ...CELL,
              borderBottom: borderB,
              background: rowBg,
              ...extra,
            });

            return (
              <>
                {/* ── Main row ── */}
                <tr
                  key={p.id}
                  onMouseEnter={() => setHoveredRow(p.id)}
                  onMouseLeave={() => setHoveredRow(null)}
                  style={{ height: 44 }}
                >
                  {/* Expand / collapse buttons (metrics + tasks) */}
                  <td style={{
                    ...cellStyle(),
                    padding: "0 4px 0 8px",
                    width: 52,
                    textAlign: "center",
                  }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 3, alignItems: "center" }}>
                      <button
                        onClick={() => toggleMetrics(p.id)}
                        title={metricsOpen ? "Collapse metrics" : "Expand metrics"}
                        style={{
                          background: metricsOpen ? C.blueBg : "none",
                          border: `1px solid ${metricsOpen ? C.blue : C.border}`,
                          borderRadius: 4,
                          cursor: "pointer",
                          color: metricsOpen ? C.blue : C.textSub,
                          fontSize: 9,
                          padding: "2px 4px",
                          lineHeight: 1,
                          fontFamily: C.font,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {metricsOpen ? "▲" : "▼"}
                      </button>
                      <button
                        onClick={() => toggleTasks(p.id)}
                        title={tasksOpen ? "Collapse NS tasks" : "Show NS tasks"}
                        style={{
                          background: tasksOpen ? C.purpleBg : "none",
                          border: `1px solid ${tasksOpen ? C.purple : C.border}`,
                          borderRadius: 4,
                          cursor: "pointer",
                          color: tasksOpen ? C.purple : C.textSub,
                          fontSize: 8,
                          padding: "2px 3px",
                          lineHeight: 1,
                          fontFamily: C.font,
                          whiteSpace: "nowrap",
                        }}
                      >
                        ☰
                      </button>
                    </div>
                  </td>

                  {/* Project / Client */}
                  <td style={cellStyle()}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      {p.isInternal || support ? null : (
                        <HealthSelect
                          health={p.health}
                          onChange={h => saveStatus(p.id, h)}
                          disabled={statusSaving === p.id}
                          title={p.health === "unset"
                            ? "Status not set yet. Pick one. Saves to the NetSuite project."
                            : "Saves to the NetSuite project (Project Status field)."}
                        />
                      )}
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13, color: C.text }}>{p.client}</div>
                        <div style={{ fontSize: 11, color: C.textSub }}>{p.projectName || `# ${p.entityid}`}</div>
                      </div>
                      {!support && p.timebillWarning && (
                        <span
                          title="Timebill total exceeds remaining hours by >20h"
                          style={{ fontSize: 13 }}
                        >
                          ⚠️
                        </span>
                      )}
                    </div>
                  </td>

                  {/* PM */}
                  {!support && (
                    <td style={cellStyle({ fontSize: 12, color: C.textMid, whiteSpace: "nowrap" })}>
                      {p.pm}
                    </td>
                  )}

                  {/* Type */}
                  <td style={cellStyle()}>
                    <span style={{
                      fontSize: 11, fontWeight: 600, borderRadius: 4, padding: "2px 6px",
                      background: p.projectType === "Implementation" ? C.purpleBg : C.blueBg,
                      color:      p.projectType === "Implementation" ? C.purple   : C.blue,
                      border:    `1px solid ${p.projectType === "Implementation" ? C.purpleBd : C.blueBd}`,
                    }} title={p.projectType}>
                      {typeShort(p.projectType)}
                    </span>
                  </td>

                  {/* Progress — Support: hours consumed (see consumedShare), not ClickUp */}
                  {support && (
                    <td style={cellStyle({ minWidth: 130 })}>
                      {(() => {
                        const share = consumedShare(p);
                        if (share === null) return <span style={{ fontSize: 12, color: C.textSub }}>—</span>;
                        // Yellow from 80% consumed, red once over 100%.
                        const color = share > 1 ? C.red : share >= 0.8 ? C.yellow : C.green;
                        const elapsed = monthElapsed();
                        return (
                          <div
                            style={{ display: "flex", alignItems: "center", gap: 8 }}
                            title="Hours consumed this month / monthly hours"
                          >
                            <div style={{ flex: 1 }}>
                              <ProgressBar
                                val={share}
                                // Marker at how much of the month has passed, so a fill
                                // past it is consuming ahead of pace.
                                burn={elapsed}
                                markerTitle={`${Math.round(elapsed * 100)}% of the month elapsed`}
                                color={color}
                                h={6}
                              />
                            </div>
                            <span style={{ fontSize: 12, fontFamily: C.mono, fontWeight: 600, color, minWidth: 36 }}>
                              {fmtPct(share)}
                            </span>
                          </div>
                        );
                      })()}
                    </td>
                  )}
                  {!support && <td style={cellStyle({ minWidth: 130 })}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <div style={{ flex: 1 }}>
                        <ProgressBar val={p.pct} burn={p.burnRate} color={hColor(p.health)} h={6} />
                      </div>
                      <span style={{
                        fontSize: 12, fontFamily: C.mono, fontWeight: 600,
                        color: hColor(p.health), minWidth: 36,
                      }}>
                        {fmtPct(p.pct)}
                      </span>
                    </div>
                  </td>}

                  {/* Hours — support: consumed / total for MSAs (this month vs
                      custentity9); consumed only for everything else */}
                  {support ? (
                    <td style={cellStyle()}>
                      {isMsa(p) ? (
                        <>
                          <div
                            style={{ fontFamily: C.mono, fontSize: 12, color: C.text, fontWeight: 600 }}
                            title="Actual time logged this month / monthly hours (NetSuite custentity9)"
                          >
                            {fmtH(p.support!.monthActual)} / {p.support!.monthlyHours != null ? fmtH(p.support!.monthlyHours) : "—"}
                          </div>
                          <div style={{ fontFamily: C.mono, fontSize: 11, color: C.textSub }}>
                            {p.support!.monthlyHours != null ? "this month" : "no monthly hours set"}
                          </div>
                        </>
                      ) : (
                        <>
                          <div style={{ fontFamily: C.mono, fontSize: 12, color: C.text, fontWeight: 600 }}>
                            {fmtH(supportConsumed(p))}
                          </div>
                          <div style={{ fontFamily: C.mono, fontSize: 11, color: C.textSub }}>
                            this month
                          </div>
                        </>
                      )}
                    </td>
                  ) : (
                    <td style={cellStyle()}>
                      <div style={{ fontFamily: C.mono, fontSize: 12, color: C.text, fontWeight: 600 }}>
                        {fmtH(p.actual)} / {fmtH(p.actual + p.rem)}
                      </div>
                      <div style={{ fontFamily: C.mono, fontSize: 11, color: p.rem < 15 ? C.red : C.textSub }}>
                        {fmtH(p.rem)} left
                      </div>
                    </td>
                  )}

                  {/* Billable (billable hours / total project hours) */}
                  {!support && <td style={cellStyle()}>
                    {(() => {
                      const totalH = p.actual + p.rem;
                      const billPct = totalH > 0 ? p.billableHours / totalH : 0;
                      return (
                        <>
                          <div style={{ fontFamily: C.mono, fontSize: 12, color: C.text, fontWeight: 600 }}>
                            {fmtH(p.billableHours)} / {fmtH(totalH)}
                          </div>
                          <div style={{ fontFamily: C.mono, fontSize: 11, color: C.textSub }}>
                            {totalH > 0 ? `${fmtPct(billPct)} billable` : "—"}
                          </div>
                        </>
                      );
                    })()}
                  </td>}

                  {/* Hours Left — support: MSAs only, custentity9 − this month's
                      actual time, flagged at LOW_HOURS_LEFT or under */}
                  <td style={cellStyle()}>
                    {support ? (() => {
                      const left = monthLeft(p);
                      if (left === null) return <span style={{ fontSize: 12, color: C.textSub }}>—</span>;
                      const low = left <= LOW_HOURS_LEFT;
                      return (
                        <span
                          style={{ fontFamily: C.mono, fontSize: 12, fontWeight: 700, color: low ? C.red : C.text }}
                          title={`${fmtH(p.support!.monthlyHours!)} monthly − ${fmtH(p.support!.monthActual)} logged this month`
                            + (low ? ` · ${LOW_HOURS_LEFT}h or less left` : "")}
                        >
                          {low && "⚠ "}{left.toFixed(1)}h
                        </span>
                      );
                    })() : (
                      <span
                        style={{ fontFamily: C.mono, fontSize: 12, fontWeight: 700, color: remColor }}
                        title={`${fmtH(p.actual + p.rem)} budget − ${fmtH(p.billableHours)} billable logged`}
                      >
                        {hoursLeft.toFixed(1)}h
                      </span>
                    )}
                  </td>

                  {/* Open Cases — support only; the count opens the list with links */}
                  {support && (
                    <td style={cellStyle({ whiteSpace: "nowrap" })}>
                      {(() => {
                        const n = openCasesFor(p, cases).length;
                        if (n === 0) return <span style={{ fontSize: 12, color: C.textSub }}>0</span>;
                        return (
                          <button
                            onClick={e => {
                              const r = e.currentTarget.getBoundingClientRect();
                              setCasesPop(casesPop?.projectId === p.id && casesPop.kind === "open" ? null : {
                                projectId: p.id,
                                top:  r.bottom + 4,
                                // Keep the 380px panel on screen near the right edge.
                                left: Math.min(r.left, window.innerWidth - 396),
                                kind: "open",
                              });
                            }}
                            title="Show open cases"
                            style={{
                              fontSize: 12, fontWeight: 700, fontFamily: C.mono,
                              padding: "2px 9px", borderRadius: 5, cursor: "pointer",
                              background: C.blueBg, color: C.blue, border: `1px solid ${C.blueBd}`,
                            }}
                          >
                            {n} ▾
                          </button>
                        );
                      })()}
                    </td>
                  )}

                  {/* Out of Scope — support only; only cases judged billable / needing a SOW */}
                  {support && (
                    <td style={cellStyle({ whiteSpace: "nowrap" })}>
                      {(() => {
                        if (!supportTier(p.projectType) || openCasesFor(p, cases).length === 0) {
                          return <span style={{ fontSize: 12, color: C.textSub }}>—</span>;
                        }
                        if (scope.loading) return <span style={{ fontSize: 11, color: C.textSub }}>Checking…</span>;
                        if (scope.error) {
                          return <span title={`Scope check failed: ${scope.error}`} style={{ fontSize: 11, color: C.textSub, cursor: "help" }}>?</span>;
                        }
                        const out = outOfScopeFor(p);
                        if (out.length === 0) return <span style={{ fontSize: 12, color: C.textSub }}>—</span>;
                        return (
                          <button
                            onClick={e => {
                              const r = e.currentTarget.getBoundingClientRect();
                              setCasesPop(casesPop?.projectId === p.id && casesPop.kind === "scope" ? null : {
                                projectId: p.id,
                                top:  r.bottom + 4,
                                left: Math.min(r.left, window.innerWidth - 396),
                                kind: "scope",
                              });
                            }}
                            title="Show out-of-scope cases"
                            style={{
                              fontSize: 12, fontWeight: 700, fontFamily: C.mono,
                              padding: "2px 9px", borderRadius: 5, cursor: "pointer",
                              background: C.yellowBg, color: C.yellow, border: `1px solid ${C.yellowBd}`,
                            }}
                          >
                            ⚠ {out.length} ▾
                          </button>
                        );
                      })()}
                    </td>
                  )}

                  {/* Non-authorized cases — support only; open cases not submitted by an authorized contact */}
                  {support && (
                    <td style={cellStyle({ whiteSpace: "nowrap" })}>
                      {(() => {
                        if (openCasesFor(p, cases).length > 0 && !authorizedKnown(cases)) {
                          return <span title="The Authorized contact field couldn't be read from NetSuite" style={{ fontSize: 11, color: C.textSub, cursor: "help" }}>?</span>;
                        }
                        const n = unauthorizedCasesFor(p, cases).length;
                        if (n === 0) return <span style={{ fontSize: 12, color: C.textSub }}>0</span>;
                        return (
                          <button
                            onClick={e => {
                              const r = e.currentTarget.getBoundingClientRect();
                              setCasesPop(casesPop?.projectId === p.id && casesPop.kind === "unauth" ? null : {
                                projectId: p.id,
                                top:  r.bottom + 4,
                                left: Math.min(r.left, window.innerWidth - 396),
                                kind: "unauth",
                              });
                            }}
                            title="Show cases not submitted by an authorized contact"
                            style={{
                              fontSize: 12, fontWeight: 700, fontFamily: C.mono,
                              padding: "2px 9px", borderRadius: 5, cursor: "pointer",
                              background: C.yellowBg, color: C.yellow, border: `1px solid ${C.yellowBd}`,
                            }}
                          >
                            ⚠ {n} ▾
                          </button>
                        );
                      })()}
                    </td>
                  )}

                  {/* Renewal Date — support only */}
                  {support && (
                    <td style={cellStyle({ whiteSpace: "nowrap" })}>
                      {p.support?.renewalDate ? (
                        <>
                          <div style={{ fontSize: 12, fontWeight: 600, color: C.text }}>
                            {new Date(p.support.renewalDate + "T00:00:00").toLocaleDateString("en-AU", {
                              day: "numeric", month: "short", year: "2-digit",
                            })}
                          </div>
                          <div style={{
                            fontSize: 11,
                            color: (p.support.renewalDaysLeft ?? 0) < 0 ? C.red : C.textSub,
                            fontWeight: (p.support.renewalDaysLeft ?? 0) < 0 ? 700 : 400,
                          }}>
                            {/* "overdue" (fmtD) reads wrong for a renewal — it has passed. */}
                            {(p.support.renewalDaysLeft ?? 0) < 0
                              ? `${Math.abs(p.support.renewalDaysLeft!)}d ago`
                              : fmtD(p.support.renewalDaysLeft)}
                          </div>
                        </>
                      ) : (
                        <span style={{ fontSize: 12, color: C.textSub }}>—</span>
                      )}
                    </td>
                  )}

                  {/* Phase */}
                  {!support && <td style={cellStyle()}>
                    {phaseName ? (
                      <span
                        style={{ fontSize: 12, color: C.text, fontWeight: 500 }}
                        title={activePhase?.phaseName}
                      >
                        {phaseName}
                      </span>
                    ) : (
                      <span style={{ fontSize: 12, color: C.textSub }}>—</span>
                    )}
                  </td>}

                  {/* Kick-off — Implementation and Service projects (custentity_loop_kickoff_date) */}
                  {!support && <td style={cellStyle({ whiteSpace: "nowrap" })}>
                    {p.entityid === "INTERNAL" ? (
                      <span style={{ fontSize: 12, color: C.textSub }}>—</span>
                    ) : editingKickoff === p.id ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <input
                          type="date"
                          value={kickoffDraft}
                          onChange={e => setKickoffDraft(e.target.value)}
                          autoFocus
                          onKeyDown={e => {
                            if (e.key === "Enter") saveKickoff(p.id);
                            if (e.key === "Escape") setEditingKickoff(null);
                          }}
                          style={{
                            fontSize: 12, fontFamily: C.font,
                            border: `1px solid ${C.blue}`, borderRadius: 4,
                            padding: "2px 6px", outline: "none",
                            color: C.text, background: C.surface,
                            width: 120,
                          }}
                        />
                        <div style={{ display: "flex", gap: 4 }}>
                          <button
                            onClick={() => saveKickoff(p.id)}
                            disabled={kickoffSaving === p.id}
                            style={{
                              fontSize: 10, fontWeight: 700, padding: "2px 7px",
                              borderRadius: 4, cursor: "pointer", fontFamily: C.font,
                              background: C.blue, color: "#fff",
                              border: `1px solid ${C.blue}`,
                              opacity: kickoffSaving === p.id ? 0.6 : 1,
                            }}
                          >
                            {kickoffSaving === p.id ? "…" : "Save"}
                          </button>
                          <button
                            onClick={() => setEditingKickoff(null)}
                            style={{
                              fontSize: 10, fontWeight: 600, padding: "2px 7px",
                              borderRadius: 4, cursor: "pointer", fontFamily: C.font,
                              background: C.alt, color: C.textMid,
                              border: `1px solid ${C.border}`,
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        onClick={() => { setKickoffDraft(p.kickoffDate?.slice(0, 10) ?? ""); setEditingKickoff(p.id); }}
                        title="Click to edit the kick-off date (saves to NetSuite)"
                        style={{ cursor: "pointer", display: "flex", alignItems: "center", gap: 4 }}
                      >
                        {p.kickoffDate ? (
                          <span style={{ fontSize: 12, fontWeight: 600, color: C.text }}>
                            {new Date(p.kickoffDate.slice(0, 10) + "T00:00:00").toLocaleDateString("en-AU", {
                              day: "numeric", month: "short", year: "2-digit",
                            })}
                          </span>
                        ) : (
                          <span style={{ fontSize: 11, color: C.textSub }}>Set date</span>
                        )}
                        <span style={{ fontSize: 10, color: C.textSub }}>✏</span>
                      </div>
                    )}
                  </td>}

                  {/* Go-Live */}
                  {!support && <td style={cellStyle({ whiteSpace: "nowrap" })}>
                    {editingGoLive === p.id ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <input
                          type="date"
                          value={goLiveDraft}
                          onChange={e => setGoLiveDraft(e.target.value)}
                          autoFocus
                          onKeyDown={e => {
                            if (e.key === "Enter") saveGoLive(p.id);
                            if (e.key === "Escape") setEditingGoLive(null);
                          }}
                          style={{
                            fontSize: 12, fontFamily: C.font,
                            border: `1px solid ${C.blue}`, borderRadius: 4,
                            padding: "2px 6px", outline: "none",
                            color: C.text, background: C.surface,
                            width: 120,
                          }}
                        />
                        <div style={{ display: "flex", gap: 4 }}>
                          <button
                            onClick={() => saveGoLive(p.id)}
                            disabled={goLiveSaving === p.id}
                            style={{
                              fontSize: 10, fontWeight: 700, padding: "2px 7px",
                              borderRadius: 4, cursor: "pointer", fontFamily: C.font,
                              background: C.blue, color: "#fff",
                              border: `1px solid ${C.blue}`,
                              opacity: goLiveSaving === p.id ? 0.6 : 1,
                            }}
                          >
                            {goLiveSaving === p.id ? "…" : "Save"}
                          </button>
                          <button
                            onClick={() => setEditingGoLive(null)}
                            style={{
                              fontSize: 10, fontWeight: 600, padding: "2px 7px",
                              borderRadius: 4, cursor: "pointer", fontFamily: C.font,
                              background: C.alt, color: C.textMid,
                              border: `1px solid ${C.border}`,
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        style={{ display: "flex", alignItems: "flex-start", gap: 4 }}
                        title="Click to edit the go-live date (saves to NetSuite)"
                      >
                        {/* The date itself opens the editor too — the ✏ alone was easy to miss. */}
                        <div onClick={() => startEditGoLive(p)} style={{ cursor: "pointer" }}>
                          {p.goliveDate ? (
                            <>
                              <div style={{ fontSize: 12, fontWeight: 600, color: C.text }}>
                                {new Date(p.goliveDate.slice(0, 10) + "T00:00:00").toLocaleDateString("en-AU", {
                                  day: "numeric", month: "short", year: "2-digit",
                                })}
                              </div>
                              {/* In Phase 5 (Go Live) the project is live: a countdown
                                  or "overdue" against the go-live date means nothing. */}
                              {activePhase?.phaseName === "Phase 5" ? (
                                <div style={{ fontSize: 11, color: C.green, fontWeight: 700 }}>✓ Live</div>
                              ) : (
                                <div style={{
                                  fontSize: 11,
                                  color: p.isOverdue ? C.red : C.textSub,
                                  fontWeight: p.isOverdue ? 700 : 400,
                                }}>
                                  {fmtD(p.daysLeft)}
                                </div>
                              )}
                            </>
                          ) : (
                            <span style={{ fontSize: 11, color: C.red, fontWeight: 600 }}>⚠ No date</span>
                          )}
                        </div>
                        <button
                          onClick={() => startEditGoLive(p)}
                          title="Edit go-live date"
                          style={{
                            background: "none", border: "none", cursor: "pointer",
                            color: C.blue, fontSize: 12, padding: "1px 2px",
                            lineHeight: 1, marginTop: 1, opacity: 0.8,
                          }}
                          onMouseEnter={e => (e.currentTarget.style.opacity = "1")}
                          onMouseLeave={e => (e.currentTarget.style.opacity = "0.8")}
                        >
                          ✏
                        </button>
                      </div>
                    )}
                  </td>}

                  {/* Risk log — opens the pop-up; the chip takes the colour of the worst open rating */}
                  {!support && <td style={cellStyle({ whiteSpace: "nowrap" })}>
                    {(() => {
                      const openRisks = (riskLog.byId[String(p.id)] ?? []).filter(r => r.status === "Open");
                      const worst = openRisks
                        .map(r => riskRating(r.likelihood, r.impact))
                        .sort((a, b) => RATING_RANK[a] - RATING_RANK[b])[0];
                      const s = worst ? ratingStyle(worst) : { color: C.textSub, bg: C.alt, bd: C.border };
                      return (
                        <button
                          onClick={() => setRiskModal(p.id)}
                          title={worst ? `${openRisks.length} open risk${openRisks.length !== 1 ? "s" : ""}, highest rated ${worst}` : "Open the risk log"}
                          style={{
                            fontSize: 11, fontWeight: 600, padding: "3px 9px", borderRadius: 5,
                            cursor: "pointer", fontFamily: C.font,
                            background: s.bg, color: s.color, border: `1px solid ${s.bd}`,
                          }}
                        >
                          ⚠ {riskLog.loading && !riskLog.byId[String(p.id)] ? "…"
                            : openRisks.length > 0 ? `${openRisks.length} open` : "Risks"}
                        </button>
                      );
                    })()}
                  </td>}

                  {/* Escalation log — the chip counts how many times the escalation path was taken */}
                  {!support && <td style={cellStyle({ whiteSpace: "nowrap" })}>
                    {(() => {
                      const list = escLog.byId[String(p.id)];
                      const n = list?.length ?? 0;
                      const pending = (list ?? []).filter(e => !e.outcome).length;
                      return (
                        <button
                          onClick={() => setEscModal(p.id)}
                          title={n > 0
                            ? `Escalated ${n} time${n !== 1 ? "s" : ""}${pending ? `, ${pending} without an outcome yet` : ""}`
                            : "Open the escalation log"}
                          style={{
                            fontSize: 11, fontWeight: 600, padding: "3px 9px", borderRadius: 5,
                            cursor: "pointer", fontFamily: C.font,
                            background: n > 0 ? C.purpleBg : C.alt,
                            color: n > 0 ? C.purple : C.textSub,
                            border: `1px solid ${n > 0 ? C.purpleBd : C.border}`,
                          }}
                        >
                          ⇪ {escLog.loading && !list ? "…" : n > 0 ? `${n}×` : "Log"}
                        </button>
                      );
                    })()}
                  </td>}

                  {/* Opportunities Log — both variants; the chip counts what's been submitted */}
                  <td style={cellStyle({ whiteSpace: "nowrap" })}>
                    {(() => {
                      const list = oppLog.byId[String(p.id)];
                      const n = list?.length ?? 0;
                      return (
                        <button
                          onClick={() => setOppModal(p.id)}
                          title={n > 0 ? `${n} opportunit${n !== 1 ? "ies" : "y"} logged` : "Open the opportunities log"}
                          style={{
                            fontSize: 11, fontWeight: 600, padding: "3px 9px", borderRadius: 5,
                            cursor: "pointer", fontFamily: C.font,
                            background: n > 0 ? C.blueBg : C.alt,
                            color: n > 0 ? C.blue : C.textSub,
                            border: `1px solid ${n > 0 ? C.blueBd : C.border}`,
                          }}
                        >
                          💡 {oppLog.loading && !list ? "…" : n > 0 ? n : "Log"}
                        </button>
                      );
                    })()}
                  </td>

                  {/* Notes */}
                  <td style={cellStyle({ whiteSpace: "nowrap" })}>
                    <button
                      onClick={() => toggleNotes(p.id)}
                      style={{
                        fontSize: 11, fontWeight: 600, padding: "3px 9px", borderRadius: 5,
                        cursor: "pointer", fontFamily: C.font,
                        background: notesOpen ? C.yellowBg : noteCount > 0 ? C.blueBg : C.alt,
                        color:      notesOpen ? C.yellow   : noteCount > 0 ? C.blue   : C.textSub,
                        border:    `1px solid ${notesOpen ? C.yellowBd : noteCount > 0 ? C.blueBd : C.border}`,
                      }}
                    >
                      📝 {noteCount > 0 ? `${noteCount} Note${noteCount !== 1 ? "s" : ""}` : "Notes"}
                      <span style={{ marginLeft: 4 }}>{notesOpen ? "▲" : "▼"}</span>
                    </button>
                  </td>

                  {/* Links */}
                  <td style={cellStyle()}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <LinkBtn href={p.nsUrl} color={C.purple} bg={C.purpleBg} bd={C.purpleBd} label="NetSuite" />
                      {p.clickupUrl && (
                        <LinkBtn href={p.clickupUrl} color={C.blue} bg={C.blueBg} bd={C.blueBd} label="ClickUp" />
                      )}
                    </div>
                  </td>
                </tr>

                {/* ── Metrics expansion row ── */}
                {metricsOpen && (
                  <tr key={`metrics-${p.id}`}>
                    <td
                      colSpan={colCount}
                      style={{
                        borderBottom: notesOpen ? "none" : `1px solid ${C.border}`,
                        padding: 0,
                      }}
                    >
                      <MetricsPanel p={p} phases={phases} onTaskClick={(tasks, title) => setTaskModal({ tasks, title })} />
                    </td>
                  </tr>
                )}

                {/* ── Notes expansion row ── */}
                {notesOpen && (
                  <tr key={`notes-${p.id}`}>
                    <td
                      colSpan={colCount}
                      style={{ borderBottom: tasksOpen ? "none" : `1px solid ${C.border}`, padding: 0 }}
                    >
                      <NotesPanel
                        projectId={p.id}
                        notes={p.notes}
                        onNotesChange={updated => handleNotesChange(p.id, updated)}
                      />
                    </td>
                  </tr>
                )}

                {/* ── NS Tasks expansion row ── */}
                {tasksOpen && (
                  <tr key={`tasks-${p.id}`}>
                    <td
                      colSpan={colCount}
                      style={{ borderBottom: `1px solid ${C.border}`, padding: 0 }}
                    >
                      <ProjectTaskPanel projectId={p.id} />
                    </td>
                  </tr>
                )}
              </>
            );
          })}
        </tbody>
      </table>
    </div>
    </div>
  );
}
