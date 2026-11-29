"use client";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { C } from "@/lib/constants";
import { isFinishedForProgress, isMilestone, startOfToday } from "@/lib/clickup";
import { isOpenCase, caseMatchesProject, type TaskCase } from "@/components/dashboard/TaskCases";
import type { CUTask, Project, ProjectHealth, ProjectPhase } from "@/lib/types";
import {
  BarChart, Bar, ComposedChart, Line, Cell, ReferenceLine, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer,
} from "recharts";

/**
 * Projects tab → Metrics/KPIs subtab. Implementation/Service projects only.
 *
 * Sources:
 *  - NetSuite (/api/metrics/hours): actual hours per project/consultant/month with
 *    billable/utilized/productive parts, hours pending approval, and planned
 *    (resource allocation) hours.
 *  - ClickUp tasks already on each Project. Deliverables = tasks that are NOT
 *    milestones (subtasks included, as in Progress %); milestones = isMilestone.
 *  - NetSuite phases and support cases the dashboard already loads.
 *  - Process-meeting history (/api/meetings/processing) for meetings per project.
 */

type PeriodKey = "thisMonth" | "last3" | "last6" | "last12" | "ytd";

const PERIODS: Array<{ id: PeriodKey; label: string }> = [
  { id: "thisMonth", label: "This month" },
  { id: "last3",     label: "Last 3 months" },
  { id: "last6",     label: "Last 6 months" },
  { id: "last12",    label: "Last 12 months" },
  { id: "ytd",       label: "Year to date" },
];

/** Achieved = finished for real. Cancelled is finished but not achieved. */
const ACHIEVED  = new Set(["done", "complete", "completed", "closed"]);
const CANCELLED = new Set(["cancelled", "canceled"]);
const statusOf  = (t: CUTask) => t.status.status.trim().toLowerCase();
const isAchieved  = (t: CUTask) => ACHIEVED.has(statusOf(t));
const isCancelled = (t: CUTask) => CANCELLED.has(statusOf(t));

const msOf = (v: string | null | undefined): number | null => {
  const n = v ? parseInt(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
/** When the task was finished. date_done is set on "done"-type statuses, date_closed on closed ones. */
const finishedAt = (t: CUTask) => msOf(t.date_done ?? t.date_closed);

const DAY_MS   = 86_400_000;
const MONTH_MS = 30.44 * DAY_MS;

const pad = (n: number) => String(n).padStart(2, "0");
const monthKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const isoDay   = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOf    = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-US", { month: "short", year: "2-digit" });
}
const fmtDate = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Whole months, oldest first, ending with the current month. */
function periodMonths(p: PeriodKey): string[] {
  const now = new Date();
  const count = p === "thisMonth" ? 1 : p === "last3" ? 3 : p === "last6" ? 6 : p === "last12" ? 12 : now.getMonth() + 1;
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) out.push(monthKey(new Date(now.getFullYear(), now.getMonth() - i, 1)));
  return out;
}

// ─── Server data ──────────────────────────────────────────────────────────────

interface HoursRow {
  projectId: number; employeeId: number; month: string;
  total: number; billable: number; utilized: number; productive: number;
}
interface PlannedRow { projectId: number; employeeId: number; month: string; hours: number }
interface MetricsData {
  rows:         HoursRow[];
  employees:    Record<string, string>;
  pending:      { projectId: number; hours: number }[] | null;
  pendingError?: string | null;
  planned:      PlannedRow[] | null;
  plannedError?: string | null;
  error?:       string;
}
const EMPTY: MetricsData = { rows: [], employees: {}, pending: [], planned: [] };

interface MeetingRow { project_ns_id: string | null; meeting_date: string | null }

// ─── Derived figures ──────────────────────────────────────────────────────────

/** Counts for one group (deliverables or milestones). Cancelled items are left out of all of them. */
interface Group {
  /** All on the project, and how many are achieved — project to date. */
  total:     number;
  done:      number;
  /** Due in any month of the period (the whole month, future days included), and how many of those are achieved. */
  due:       number;
  dueDone:   number;
  /** Achieved during the period, whatever the due date. */
  completed: number;
}
const ZERO: Group = { total: 0, done: 0, due: 0, dueDone: 0, completed: 0 };
const addGroup = (a: Group, b: Group): Group => ({
  total: a.total + b.total, done: a.done + b.done, due: a.due + b.due,
  dueDone: a.dueDone + b.dueDone, completed: a.completed + b.completed,
});

interface ProjectStats {
  project:         Project;
  hours:           number;
  billable:        number;
  utilized:        number;
  productive:      number;
  planned:         number;
  pending:         number;
  deliv:           Group;
  ms:              Group;
  finishedWithDue: number;
  onTime:          number;
  overdue:         number;
  blocked:         number;
  clientPending:   number;
  openTasks:       number;
  /** Sum of days from creation to finish over `cycleCount` deliverables finished in the period. */
  cycleDays:       number;
  cycleCount:      number;
  /** Logged vs estimated time on achieved tasks that carry an estimate (ms). */
  estMs:           number;
  spentMs:         number;
  openCases:       number;
  meetings:        number;
  /** Months of budget left at the period's burn; null = no budget or no burn. */
  runwayMonths:    number | null;
  runoutMs:        number | null;
  hasTasks:        boolean;
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : null);
const fmtPct = (v: number | null) => (v === null ? "—" : `${v}%`);
const fmtH = (h: number) => h.toLocaleString("en-US", { maximumFractionDigits: 1 });
const sumBy = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);

const HEALTH: Record<ProjectHealth, { label: string; color: string }> = {
  green:  { label: "On Track", color: C.green },
  yellow: { label: "At Risk",  color: "#D97706" },
  red:    { label: "Critical", color: C.red },
  unset:  { label: "Not set",  color: C.mid },
};

type View = "delivery" | "budget" | "engagement";
const VIEWS: Array<{ id: View; label: string }> = [
  { id: "delivery",   label: "Delivery" },
  { id: "budget",     label: "Budget & hours" },
  { id: "engagement", label: "Health & engagement" },
];

interface Col {
  key:    string;
  label:  string;
  title?: string;
  right?: boolean;
  sort:   (s: ProjectStats) => number | string;
  cell:   (s: ProjectStats) => ReactNode;
}

export function ProjectMetrics({ projects, phases = [], cases = [] }: {
  projects: Project[];
  phases?:  ProjectPhase[];
  cases?:   TaskCase[];
}) {
  const [period, setPeriod]   = useState<PeriodKey>("last6");
  const [data, setData]       = useState<MetricsData>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState<string | null>(null);
  const [meetings, setMeetings] = useState<MeetingRow[] | null>(null);
  const [view, setView]       = useState<View>("delivery");
  const [sortKey, setSortKey] = useState("project");
  const [sortAsc, setSortAsc] = useState(true);
  const [phaseProject, setPhaseProject] = useState<number | null>(null);
  const [trendProject, setTrendProject] = useState<number | null>(null);

  const months  = useMemo(() => periodMonths(period), [period]);
  const [fy, fm] = months[0].split("-").map(Number);
  const fromMs  = new Date(fy, fm - 1, 1).getTime();
  const todayMs = startOfToday();
  const from    = isoDay(new Date(fromMs));
  const to      = isoDay(new Date());
  const monthSet = useMemo(() => new Set(months), [months]);
  const inPeriod = (ms: number | null) => ms !== null && ms >= fromMs && dayOf(ms) <= todayMs;
  const dueInPeriod = (t: CUTask) => !!t.due_date && monthSet.has(monthKey(new Date(parseInt(t.due_date))));
  // Months of the period elapsed so far — the burn-rate denominator.
  const elapsedMonths = Math.max((todayMs + DAY_MS - fromMs) / MONTH_MS, 0.25);

  const groupOf = (items: CUTask[]): Group => {
    const live = items.filter(t => !isCancelled(t));
    const due  = live.filter(dueInPeriod);
    return {
      total:     live.length,
      done:      live.filter(isAchieved).length,
      due:       due.length,
      dueDone:   due.filter(isAchieved).length,
      completed: live.filter(t => isAchieved(t) && inPeriod(finishedAt(t))).length,
    };
  };

  const idsKey = projects.map(p => p.id).sort((a, b) => a - b).join(",");

  useEffect(() => {
    if (!idsKey) { setData(EMPTY); return; }
    let cancelled = false;
    setLoading(true); setError(null);
    fetch(`/api/metrics/hours?projectIds=${idsKey}&from=${from}&to=${to}`)
      .then(r => r.json())
      .then((d: MetricsData) => {
        if (cancelled) return;
        if (d.error) setError(d.error);
        setData({ ...EMPTY, ...d });
      })
      .catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : "Could not load hours"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [idsKey, from, to]);

  // Every processed meeting, once — filtered to project and period client-side.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/meetings/processing")
      .then(r => r.json())
      .then((d: { processing?: Record<string, MeetingRow> }) => {
        if (!cancelled) setMeetings(Object.values(d.processing ?? {}));
      })
      .catch(() => { if (!cancelled) setMeetings(null); });
    return () => { cancelled = true; };
  }, []);

  // ── Per-project figures ────────────────────────────────────────────────────
  const stats: ProjectStats[] = useMemo(() => projects.map(project => {
    const h = data.rows.filter(r => r.projectId === project.id);
    const hours      = sumBy(h, r => r.total);
    const billable   = sumBy(h, r => r.billable);
    const utilized   = sumBy(h, r => r.utilized);
    const productive = sumBy(h, r => r.productive);
    const planned    = sumBy((data.planned ?? []).filter(r => r.projectId === project.id), r => r.hours);
    const pending    = sumBy((data.pending ?? []).filter(r => r.projectId === project.id), r => r.hours);

    const tasks = project.tasks ?? [];
    const open  = tasks.filter(t => !isAchieved(t) && !isCancelled(t));

    // On time: finished in the period, on or before its due DAY.
    const finished = tasks.filter(t => isAchieved(t) && t.due_date && inPeriod(finishedAt(t)));
    const onTime   = finished.filter(t => dayOf(finishedAt(t)!) <= dayOf(parseInt(t.due_date!))).length;
    const overdue  = open.filter(t => t.due_date && parseInt(t.due_date) < todayMs).length;

    // Cycle time: creation → finish, deliverables finished in the period.
    const cycled = tasks.filter(t => !isMilestone(t) && isAchieved(t) && inPeriod(finishedAt(t)) && msOf(t.date_created) !== null);
    const cycleDays = sumBy(cycled, t => Math.max(0, (finishedAt(t)! - msOf(t.date_created)!) / DAY_MS));

    const estimated = tasks.filter(t => isAchieved(t) && (t.time_estimate ?? 0) > 0);

    // Runway: what's left of the budget at this period's burn. Burn is billable
    // hours where the project logs them (time & materials), all hours otherwise
    // (fixed fee logs non-billable by design).
    const burnPerMonth = (billable > 0 ? billable : hours) / elapsedMonths;
    let runwayMonths: number | null = null;
    let runoutMs: number | null = null;
    if (project.budget_hours > 0 && burnPerMonth > 0) {
      runwayMonths = Math.max(project.rem, 0) / burnPerMonth;
      runoutMs = todayMs + runwayMonths * MONTH_MS;
    }

    return {
      project, hours, billable, utilized, productive, planned, pending,
      deliv: groupOf(tasks.filter(t => !isMilestone(t))),
      ms:    groupOf(tasks.filter(isMilestone)),
      finishedWithDue: finished.length,
      onTime, overdue,
      blocked:       (project.blocked ?? []).filter(t => !isAchieved(t) && !isCancelled(t)).length,
      clientPending: (project.clientPending ?? []).filter(t => !isAchieved(t) && !isCancelled(t)).length,
      openTasks:     open.length,
      cycleDays, cycleCount: cycled.length,
      estMs:   sumBy(estimated, t => t.time_estimate ?? 0),
      spentMs: sumBy(estimated, t => t.time_spent ?? 0),
      openCases: cases.filter(c => isOpenCase(c) && caseMatchesProject(c, project)).length,
      meetings:  (meetings ?? []).filter(m =>
        m.project_ns_id === String(project.id) && inPeriod(m.meeting_date ? Date.parse(m.meeting_date) : null)).length,
      runwayMonths, runoutMs,
      hasTasks: tasks.length > 0,
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [projects, data, cases, meetings, fromMs, todayMs, monthSet]);

  // ── Portfolio totals ───────────────────────────────────────────────────────
  const tot = {
    hours:      sumBy(stats, s => s.hours),
    billable:   sumBy(stats, s => s.billable),
    utilized:   sumBy(stats, s => s.utilized),
    productive: sumBy(stats, s => s.productive),
    planned:    sumBy(stats, s => s.planned),
    pending:    sumBy(stats, s => s.pending),
    deliv:      stats.reduce((a, s) => addGroup(a, s.deliv), ZERO),
    ms:         stats.reduce((a, s) => addGroup(a, s.ms), ZERO),
    finishedWithDue: sumBy(stats, s => s.finishedWithDue),
    onTime:     sumBy(stats, s => s.onTime),
    overdue:    sumBy(stats, s => s.overdue),
    blocked:    sumBy(stats, s => s.blocked),
    clientPending: sumBy(stats, s => s.clientPending),
    openTasks:  sumBy(stats, s => s.openTasks),
    cycleDays:  sumBy(stats, s => s.cycleDays),
    cycleCount: sumBy(stats, s => s.cycleCount),
    estMs:      sumBy(stats, s => s.estMs),
    spentMs:    sumBy(stats, s => s.spentMs),
  };
  const runsOutEarly = stats.filter(s => s.runoutMs !== null && s.project.goliveDate
    && s.runoutMs < Date.parse(s.project.goliveDate)).length;

  // ── Chart data ─────────────────────────────────────────────────────────────
  const hoursChart = months.map(m => {
    const rs = data.rows.filter(r => r.month === m);
    const total    = sumBy(rs, r => r.total);
    const billable = sumBy(rs, r => r.billable);
    return {
      month: monthLabel(m),
      billable:    Math.round(billable * 10) / 10,
      nonBillable: Math.round((total - billable) * 10) / 10,
      billablePct: pct(billable, total),
    };
  });

  const planChart = months.map(m => ({
    month:   monthLabel(m),
    planned: Math.round(sumBy((data.planned ?? []).filter(r => r.month === m), r => r.hours) * 10) / 10,
    actual:  Math.round(sumBy(data.rows.filter(r => r.month === m), r => r.total) * 10) / 10,
  }));

  // Due: by due month. Achieved: by the month it was finished, whatever its due date.
  const allLive = projects.flatMap(p => p.tasks ?? []).filter(t => !isCancelled(t));
  const dueChart = (items: CUTask[]) => months.map(m => ({
    month: monthLabel(m),
    due: items.filter(t => t.due_date && monthKey(new Date(parseInt(t.due_date))) === m).length,
    achieved: items.filter(t => {
      const f = isAchieved(t) ? finishedAt(t) : null;
      return f !== null && monthKey(new Date(f)) === m;
    }).length,
  }));
  const delivChart = dueChart(allLive.filter(t => !isMilestone(t)));
  const msChart    = dueChart(allLive.filter(isMilestone));

  // ── Progress vs budget, month by month (one project) ───────────────────────
  // Rebuilt backwards from today's figures, as at each month end (today for the
  // current month), so the last point always equals Work done / Budget used.
  //  - Budget used: today's consumed hours minus what was consumed after that
  //    month (billable hours, or all hours where none are billable — the runway
  //    rule), over the same budget the Budget used column divides by.
  //  - Progress: tasks finished by then ÷ tasks created by then, finished as
  //    Progress % counts it (cancelled included).
  const trendProjects = projects
    .filter(p => p.budget_hours > 0 && (p.tasks ?? []).length > 0)
    .sort((a, b) => a.label.localeCompare(b.label));
  const trendP = trendProjects.find(p => p.id === trendProject) ?? trendProjects[0] ?? null;
  const trendChart = (() => {
    if (!trendP) return [];
    const st = stats.find(s => s.project.id === trendP.id);
    const rows = data.rows.filter(r => r.projectId === trendP.id);
    const useBillable = (st?.billable ?? 0) > 0;
    const consumedIn = (m: string) => sumBy(rows.filter(r => r.month === m), r => (useBillable ? r.billable : r.total));
    const budget = trendP.actual + trendP.rem;
    const tasks = trendP.tasks ?? [];
    return months.map((m, i) => {
      const [y, mo] = m.split("-").map(Number);
      const end = Math.min(new Date(y, mo, 1).getTime() - 1, todayMs + DAY_MS - 1);
      const after = sumBy(months.slice(i + 1), consumedIn);
      const created  = tasks.filter(t => (msOf(t.date_created) ?? 0) <= end);
      const finished = created.filter(t => isFinishedForProgress(t) && (finishedAt(t) ?? todayMs) <= end);
      const progress = created.length ? Math.round((finished.length / created.length) * 100) : 0;
      const used = budget > 0 ? Math.max(0, Math.round(((trendP.actual - after) / budget) * 100)) : 0;
      return { month: monthLabel(m), progress, used, gap: progress - used };
    });
  })();

  // ── Consultants ────────────────────────────────────────────────────────────
  const consultants = useMemo(() => {
    const by = new Map<number, { id: number; name: string; total: number; billable: number; utilized: number;
                                 productive: number; planned: number; projects: Set<number> }>();
    const get = (id: number) => {
      let c = by.get(id);
      if (!c) {
        c = { id, name: data.employees[String(id)] ?? `Employee #${id}`, total: 0, billable: 0, utilized: 0,
              productive: 0, planned: 0, projects: new Set() };
        by.set(id, c);
      }
      return c;
    };
    for (const r of data.rows) {
      const c = get(r.employeeId);
      c.total += r.total; c.billable += r.billable; c.utilized += r.utilized; c.productive += r.productive;
      if (r.total > 0) c.projects.add(r.projectId);
    }
    for (const r of data.planned ?? []) get(r.employeeId).planned += r.hours;
    return [...by.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  }, [data]);

  // ── Phases ─────────────────────────────────────────────────────────────────
  const projectIds = new Set(projects.map(p => p.id));
  const phaseProjects = projects
    .filter(p => phases.some(ph => ph.projectId === p.id))
    .sort((a, b) => a.label.localeCompare(b.label));
  const phaseSel = phaseProjects.find(p => p.id === phaseProject)?.id ?? phaseProjects[0]?.id ?? null;
  const phaseRows = phases
    .filter(ph => ph.projectId === phaseSel && projectIds.has(ph.projectId))
    .sort((a, b) => (a.phaseStart ?? "").localeCompare(b.phaseStart ?? "") || a.phaseName.localeCompare(b.phaseName));
  const phaseChart = phaseRows.map(ph => ({
    name: ph.phaseName.length > 22 ? `${ph.phaseName.slice(0, 21)}…` : ph.phaseName,
    budgeted: Math.round(ph.budgetedHours * 10) / 10,
    actual:   Math.round(ph.actualHours * 10) / 10,
  }));

  // ── Styles ─────────────────────────────────────────────────────────────────
  const spiColor = (v: number) => (v < 0.8 ? C.red : v < 0.95 ? C.yellow : C.green);
  const card: React.CSSProperties = {
    flex: "1 1 150px", background: C.alt, border: `1px solid ${C.border}`, borderRadius: 10, padding: "12px 14px",
  };
  const th: React.CSSProperties = {
    padding: "8px 10px", fontSize: 11, fontWeight: 700, color: C.textSub, textTransform: "uppercase",
    textAlign: "left", borderBottom: `1px solid ${C.border}`, cursor: "pointer", whiteSpace: "nowrap", userSelect: "none",
  };
  const td: React.CSSProperties = { padding: "8px 10px", fontSize: 12, color: C.textMid, borderBottom: `1px solid ${C.border}` };
  const num: React.CSSProperties = { ...td, fontFamily: C.mono, textAlign: "right" };
  const chartBox: React.CSSProperties = {
    flex: "1 1 420px", minWidth: 0, border: `1px solid ${C.border}`, borderRadius: 10, padding: "14px 16px",
  };
  const tooltipStyle = { background: "#fff", border: `1px solid ${C.border}`, borderRadius: 8, fontSize: 12 };
  const axisTick = { fontSize: 11, fill: C.textSub };
  const sectionTitle: React.CSSProperties = {
    fontSize: 11, fontWeight: 700, color: C.textSub, textTransform: "uppercase", letterSpacing: 0.4, margin: "4px 0 8px",
  };
  const selStyle: React.CSSProperties = {
    fontSize: 12, padding: "4px 8px", borderRadius: 5, border: `1px solid ${C.border}`, background: C.surface,
    color: C.text, fontFamily: C.font, maxWidth: 320,
  };

  const Kpi = ({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) => (
    <div style={card}>
      <div style={{ fontSize: 11, fontWeight: 700, color: C.textSub, textTransform: "uppercase" }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: tone ?? C.text, marginTop: 4 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>{sub}</div>}
    </div>
  );
  const KpiRow = ({ title, children }: { title: string; children: ReactNode }) => (
    <>
      <div style={sectionTitle}>{title}</div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>{children}</div>
    </>
  );
  const ChartCard = ({ title, sub, children }: { title: string; sub: string; children: ReactNode }) => (
    <div style={chartBox}>
      <div style={{ fontWeight: 700, fontSize: 14, color: C.text }}>{title}</div>
      <div style={{ fontSize: 11, color: C.textSub, marginTop: 2, marginBottom: 8 }}>{sub}</div>
      <ResponsiveContainer width="100%" height={260}>{children as React.ReactElement}</ResponsiveContainer>
    </div>
  );
  const dueBars = (rows: ReturnType<typeof dueChart>, color: string) => (
    <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="28%">
      <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
      <XAxis dataKey="month" tick={axisTick} axisLine={false} tickLine={false} />
      <YAxis allowDecimals={false} tick={axisTick} axisLine={false} tickLine={false} />
      <Tooltip contentStyle={tooltipStyle} />
      <Legend wrapperStyle={{ fontSize: 12, paddingTop: 6 }} />
      <Bar dataKey="due"      name="Due"      fill={C.mid} radius={[3, 3, 0, 0]} />
      <Bar dataKey="achieved" name="Achieved" fill={color} radius={[3, 3, 0, 0]} />
    </BarChart>
  );
  const ratioText = (n: number, d: number) => (d ? `${n} / ${d}` : "—");
  const ratio = (n: number, d: number) => (d > 0 ? n / d : -1);

  // ── Project table columns ──────────────────────────────────────────────────
  const C_PROJECT: Col = {
    key: "project", label: "Project", sort: s => s.project.label.toLowerCase(),
    cell: s => (<>
      <div style={{ color: C.text, fontWeight: 600 }}>{s.project.label}</div>
      <div style={{ fontSize: 11, color: C.textSub }}>{s.project.projectType}</div>
    </>),
  };
  const C_PM: Col = { key: "pm", label: "PM", sort: s => s.project.pm.toLowerCase(), cell: s => s.project.pm };
  const C_GOLIVE: Col = {
    key: "golive", label: "Go-live", right: true, title: "Go-live date and days left",
    sort: s => s.project.daysLeft ?? 99999,
    cell: s => s.project.goliveDate ? (
      <span style={{ color: s.project.isOverdue ? C.red : C.textMid, fontWeight: s.project.isOverdue ? 600 : 400 }}>
        {fmtDate(Date.parse(s.project.goliveDate))}
        <span style={{ color: C.textSub }}> · {s.project.daysLeft! >= 0 ? `${s.project.daysLeft}d` : `${-s.project.daysLeft!}d late`}</span>
      </span>
    ) : "—",
  };

  const COLS: Record<View, Col[]> = {
    delivery: [
      C_PROJECT, C_PM,
      { key: "work", label: "Work done", right: true, sort: s => s.project.pct,
        cell: s => (s.hasTasks ? `${Math.round(s.project.pct * 100)}%` : "—") },
      { key: "deliv", label: "Deliverables", right: true, title: "Achieved / all deliverables (tasks), project to date",
        sort: s => ratio(s.deliv.done, s.deliv.total), cell: s => ratioText(s.deliv.done, s.deliv.total) },
      { key: "delivDue", label: "Deliv. due", right: true, title: "Achieved / deliverables due in the period",
        sort: s => ratio(s.deliv.dueDone, s.deliv.due), cell: s => ratioText(s.deliv.dueDone, s.deliv.due) },
      { key: "ms", label: "Milestones", right: true, title: "Achieved / all milestones, project to date",
        sort: s => ratio(s.ms.done, s.ms.total), cell: s => ratioText(s.ms.done, s.ms.total) },
      { key: "msDue", label: "MS due", right: true, title: "Achieved / milestones due in the period",
        sort: s => ratio(s.ms.dueDone, s.ms.due), cell: s => ratioText(s.ms.dueDone, s.ms.due) },
      { key: "onTime", label: "On-time", right: true, title: "Tasks finished in the period by their due date",
        sort: s => ratio(s.onTime, s.finishedWithDue), cell: s => fmtPct(pct(s.onTime, s.finishedWithDue)) },
      { key: "cycle", label: "Cycle time", right: true, title: "Average days from creation to done, deliverables finished in the period",
        sort: s => (s.cycleCount ? s.cycleDays / s.cycleCount : -1),
        cell: s => (s.cycleCount ? `${Math.round(s.cycleDays / s.cycleCount)}d` : "—") },
      { key: "overdue", label: "Overdue", right: true, sort: s => s.overdue,
        cell: s => <span style={{ color: s.overdue ? C.red : C.textMid, fontWeight: s.overdue ? 600 : 400 }}>{s.overdue}</span> },
      { key: "blocked", label: "Blocked", right: true, title: "Open tasks on hold / blocked", sort: s => s.blocked,
        cell: s => <span style={{ color: s.blocked ? C.orange : C.textMid }}>{s.blocked}</span> },
      { key: "client", label: "Waiting on client", right: true, title: "Open tasks awaiting the client", sort: s => s.clientPending,
        cell: s => <span style={{ color: s.clientPending ? C.orange : C.textMid }}>{s.clientPending}</span> },
    ],
    budget: [
      C_PROJECT, C_PM,
      { key: "budget", label: "Budget used", right: true,
        sort: s => (s.project.budget_hours > 0 ? s.project.burnRate : -1),
        cell: s => (s.project.budget_hours > 0
          ? <span title={`${fmtH(s.project.actual)} of ${fmtH(s.project.budget_hours)} h`}>{Math.round(s.project.burnRate * 100)}%</span>
          : "—") },
      { key: "spi", label: "Schedule index", right: true, title: "Work done ÷ budget used. Below 1 = burning hours faster than delivering.",
        sort: s => (s.project.budget_hours > 0 ? s.project.spi : 99),
        cell: s => (s.project.budget_hours > 0 && s.hasTasks
          ? <span style={{ color: spiColor(s.project.spi), fontWeight: 600 }}>{s.project.spi.toFixed(2)}</span> : "—") },
      { key: "rem", label: "Remaining", right: true, sort: s => (s.project.budget_hours > 0 ? s.project.rem : -1),
        cell: s => (s.project.budget_hours > 0 ? `${fmtH(s.project.rem)} h` : "—") },
      { key: "runway", label: "Runway", right: true,
        title: "When the remaining budget runs out at this period's burn. Red = before go-live.",
        sort: s => s.runwayMonths ?? 9999,
        cell: s => {
          if (s.project.budget_hours <= 0) return "—";
          if (s.project.rem <= 0) return <span style={{ color: C.red, fontWeight: 600 }}>Exhausted</span>;
          if (s.runoutMs === null) return <span style={{ color: C.textSub }}>no burn</span>;
          const early = !!s.project.goliveDate && s.runoutMs < Date.parse(s.project.goliveDate);
          return <span style={{ color: early ? C.red : C.textMid, fontWeight: early ? 600 : 400 }}
            title={`${s.runwayMonths!.toFixed(1)} months at the current burn`}>{fmtDate(s.runoutMs)}</span>;
        } },
      C_GOLIVE,
      { key: "hours", label: "Hours", right: true, sort: s => s.hours, cell: s => fmtH(s.hours) },
      { key: "billPct", label: "Billable %", right: true, sort: s => ratio(s.billable, s.hours),
        cell: s => fmtPct(pct(s.billable, s.hours)) },
      { key: "planned", label: "Planned", right: true, title: "Resource-allocation hours in the period (up to today)",
        sort: s => s.planned, cell: s => (s.planned ? fmtH(s.planned) : "—") },
      { key: "vsPlan", label: "Actual vs plan", right: true, sort: s => ratio(s.hours, s.planned),
        cell: s => fmtPct(pct(s.hours, s.planned)) },
      { key: "est", label: "Logged vs est.", right: true,
        title: "Time logged in ClickUp ÷ estimate, on finished tasks with an estimate. Over 100% = took longer than estimated.",
        sort: s => ratio(s.spentMs, s.estMs), cell: s => fmtPct(pct(s.spentMs, s.estMs)) },
      { key: "pending", label: "Pending approval", right: true, sort: s => s.pending,
        cell: s => (s.pending ? <span style={{ color: C.orange }}>{fmtH(s.pending)} h</span> : "—") },
    ],
    engagement: [
      C_PROJECT, C_PM,
      { key: "health", label: "Health", sort: s => ["red", "yellow", "green", "unset"].indexOf(s.project.health ?? "unset"),
        cell: s => {
          const h = HEALTH[s.project.health ?? "unset"];
          return <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 8, height: 8, borderRadius: 4, background: h.color }} />{h.label}
          </span>;
        } },
      C_GOLIVE,
      { key: "cases", label: "Open cases", right: true, sort: s => s.openCases,
        cell: s => (s.openCases ? <span style={{ color: C.orange, fontWeight: 600 }}>{s.openCases}</span> : "0") },
      { key: "meetings", label: "Meetings", right: true, title: "Meetings processed against this project in the period (Fireflies)",
        sort: s => s.meetings, cell: s => (meetings ? String(s.meetings) : "—") },
      { key: "lastMeeting", label: "Days since meeting", right: true, title: "Days since the last processed meeting",
        sort: s => lastMeetingDays(s.project.id) ?? 99999,
        cell: s => { const d = lastMeetingDays(s.project.id); return d === null ? "—" : `${d}d`; } },
    ],
  };

  function lastMeetingDays(projectId: number): number | null {
    const last = Math.max(...(meetings ?? [])
      .filter(m => m.project_ns_id === String(projectId) && m.meeting_date)
      .map(m => Date.parse(m.meeting_date!)).filter(Number.isFinite), -Infinity);
    return Number.isFinite(last) ? Math.max(0, Math.floor((todayMs - dayOf(last)) / DAY_MS)) : null;
  }

  const cols = COLS[view];
  const sortCol = cols.find(c => c.key === sortKey) ?? cols[0];
  const rows = [...stats].sort((a, b) => {
    const va = sortCol.sort(a), vb = sortCol.sort(b);
    const c = typeof va === "string" ? va.localeCompare(vb as string) : (va as number) - (vb as number);
    return sortAsc ? c : -c;
  });
  const clickSort = (k: string) => {
    if (k === sortKey) setSortAsc(a => !a);
    else { setSortKey(k); setSortAsc(k === "project" || k === "pm" || k === "spi" || k === "golive" || k === "runway" || k === "health"); }
  };

  const viewBtn = (v: View, label: string) => (
    <button key={v} onClick={() => setView(v)} style={{
      fontSize: 12, fontWeight: 600, padding: "4px 10px", borderRadius: 6, cursor: "pointer", fontFamily: C.font,
      border: `1px solid ${view === v ? C.blue : C.border}`, background: view === v ? C.blueBg : "#fff",
      color: view === v ? C.blue : C.textMid,
    }}>{label}</button>
  );

  return (
    <div style={{ padding: "16px 22px 22px" }}>
      {/* Period */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: C.textSub, textTransform: "uppercase" }}>Period</span>
        <select value={period} onChange={e => setPeriod(e.target.value as PeriodKey)} style={selStyle}>
          {PERIODS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        <span style={{ fontSize: 12, color: C.textSub }}>
          {from} → {to}{loading ? " · loading NetSuite hours…" : ""}
        </span>
        {error && <span style={{ fontSize: 12, color: C.red }}>Hours could not be loaded: {error}</span>}
        {!error && data.pendingError && <span style={{ fontSize: 12, color: C.orange }}>Pending approval unavailable: {data.pendingError}</span>}
        {!error && data.plannedError && <span style={{ fontSize: 12, color: C.orange }}>Planned hours unavailable: {data.plannedError}</span>}
      </div>

      {/* KPI cards */}
      <KpiRow title="Hours (period)">
        <Kpi label="Hours logged" value={fmtH(tot.hours)} sub={`${fmtH(tot.billable)} billable · ${fmtH(tot.hours - tot.billable)} non-billable`} />
        <Kpi label="Billable %" value={fmtPct(pct(tot.billable, tot.hours))} sub="of hours logged" />
        <Kpi label="Utilized %" value={fmtPct(pct(tot.utilized, tot.hours))} sub={`${fmtH(tot.utilized)} h utilized`} />
        <Kpi label="Actual vs plan" value={fmtPct(pct(tot.hours, tot.planned))}
          sub={data.planned ? `${fmtH(tot.hours)} of ${fmtH(tot.planned)} h allocated` : "planned hours unavailable"} />
        <Kpi label="Pending approval" value={data.pending ? `${fmtH(tot.pending)} h` : "—"}
          tone={tot.pending ? C.orange : undefined} sub="logged, not yet approved" />
      </KpiRow>

      <KpiRow title="Delivery">
        <Kpi label="Deliverables due in period" value={`${tot.deliv.dueDone} / ${tot.deliv.due}`}
          sub={`achieved of those due · ${tot.deliv.completed} completed in the period`} />
        <Kpi label="Deliverables overall" value={`${tot.deliv.done} / ${tot.deliv.total}`}
          sub={`${fmtPct(pct(tot.deliv.done, tot.deliv.total))} achieved, project to date`} />
        <Kpi label="Milestones due in period" value={`${tot.ms.dueDone} / ${tot.ms.due}`}
          sub={`achieved of those due · ${tot.ms.completed} completed in the period`} />
        <Kpi label="Milestones overall" value={`${tot.ms.done} / ${tot.ms.total}`}
          sub={tot.ms.total ? `${pct(tot.ms.done, tot.ms.total)}% achieved, project to date` : "no milestones in ClickUp"} />
        <Kpi label="On-time %" value={fmtPct(pct(tot.onTime, tot.finishedWithDue))}
          sub={`${tot.onTime} of ${tot.finishedWithDue} tasks finished by their due date`} />
        <Kpi label="Avg cycle time" value={tot.cycleCount ? `${Math.round(tot.cycleDays / tot.cycleCount)} days` : "—"}
          sub={`creation → done, ${tot.cycleCount} deliverables`} />
        <Kpi label="Logged vs estimate" value={fmtPct(pct(tot.spentMs, tot.estMs))}
          sub="ClickUp time on finished tasks with an estimate" />
      </KpiRow>

      <KpiRow title="Risk (today)">
        <Kpi label="Overdue tasks" value={String(tot.overdue)} tone={tot.overdue ? C.red : undefined} sub="open, past their due date" />
        <Kpi label="Blocked" value={String(tot.blocked)} tone={tot.blocked ? C.orange : undefined}
          sub={`${fmtPct(pct(tot.blocked, tot.openTasks))} of ${tot.openTasks} open tasks`} />
        <Kpi label="Waiting on client" value={String(tot.clientPending)} tone={tot.clientPending ? C.orange : undefined}
          sub={`${fmtPct(pct(tot.clientPending, tot.openTasks))} of open tasks`} />
        <Kpi label="Budget out before go-live" value={String(runsOutEarly)} tone={runsOutEarly ? C.red : undefined}
          sub="projects, at this period's burn" />
      </KpiRow>

      {/* Charts */}
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", margin: "6px 0 18px" }}>
        <ChartCard title="Billable vs non-billable hours" sub="Per month · line = billable % (right axis)">
          <ComposedChart data={hoursChart} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
            <XAxis dataKey="month" tick={axisTick} axisLine={false} tickLine={false} />
            <YAxis yAxisId="h" tick={axisTick} axisLine={false} tickLine={false} />
            <YAxis yAxisId="p" orientation="right" domain={[0, 100]} tickFormatter={v => `${v}%`} tick={axisTick} axisLine={false} tickLine={false} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v, name) => [name === "Billable %" ? `${v ?? "—"}%` : `${v} h`, name]} />
            <Legend wrapperStyle={{ fontSize: 12, paddingTop: 6 }} />
            <Bar yAxisId="h" dataKey="billable"    name="Billable"     stackId="h" fill={C.blue} />
            <Bar yAxisId="h" dataKey="nonBillable" name="Non-billable" stackId="h" fill="#94A3B8" radius={[3, 3, 0, 0]} />
            <Line yAxisId="p" dataKey="billablePct" name="Billable %" stroke={C.green} strokeWidth={2} dot={{ r: 3 }} connectNulls />
          </ComposedChart>
        </ChartCard>
        <ChartCard title="Planned vs actual hours" sub="Resource allocations vs NetSuite actual time, per month (up to today)">
          <BarChart data={planChart} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="28%">
            <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
            <XAxis dataKey="month" tick={axisTick} axisLine={false} tickLine={false} />
            <YAxis tick={axisTick} axisLine={false} tickLine={false} />
            <Tooltip contentStyle={tooltipStyle} formatter={(v, name) => [`${v} h`, name]} />
            <Legend wrapperStyle={{ fontSize: 12, paddingTop: 6 }} />
            <Bar dataKey="planned" name="Planned" fill={C.blueBd} radius={[3, 3, 0, 0]} />
            <Bar dataKey="actual"  name="Actual"  fill={C.blue}   radius={[3, 3, 0, 0]} />
          </BarChart>
        </ChartCard>
        <ChartCard title="Deliverables due vs achieved" sub="ClickUp tasks (not milestones) · due by due month, achieved by the month finished">
          {dueBars(delivChart, C.teal)}
        </ChartCard>
        <ChartCard title="Milestones due vs achieved" sub="ClickUp milestones · due by due month, achieved by the month finished">
          {dueBars(msChart, C.purple)}
        </ChartCard>
      </div>

      {/* Progress vs budget */}
      <div style={{ ...chartBox, marginBottom: 18 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: C.text }}>Progress vs budget used</div>
          {trendProjects.length > 0 && (
            <select value={trendP?.id ?? ""} onChange={e => setTrendProject(parseInt(e.target.value))} style={selStyle}>
              {trendProjects.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          )}
        </div>
        <div style={{ fontSize: 11, color: C.textSub, marginTop: 2, marginBottom: 8 }}>
          At each month end · bars = gap (progress − budget used, points): negative/red = burning budget faster than delivering
        </div>
        {trendP ? (
          <ResponsiveContainer width="100%" height={280}>
            <ComposedChart data={trendChart} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
              <XAxis dataKey="month" tick={axisTick} axisLine={false} tickLine={false} />
              <YAxis tick={axisTick} axisLine={false} tickLine={false} tickFormatter={v => `${v}%`} />
              <Tooltip contentStyle={tooltipStyle}
                formatter={(v, name) => [name === "Gap" ? `${Number(v) > 0 ? "+" : ""}${v} pts` : `${v}%`, name]} />
              <Legend wrapperStyle={{ fontSize: 12, paddingTop: 6 }} />
              <ReferenceLine y={0} stroke={C.mid} />
              <Bar dataKey="gap" name="Gap" barSize={18} radius={[3, 3, 0, 0]}>
                {trendChart.map((d, i) => <Cell key={i} fill={d.gap < 0 ? C.redBd : C.greenBd} />)}
              </Bar>
              <Line dataKey="used"     name="Budget used" stroke={C.blue} strokeWidth={2} dot={{ r: 3 }} />
              <Line dataKey="progress" name="Progress"    stroke={C.teal} strokeWidth={2} dot={{ r: 3 }} />
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <div style={{ fontSize: 12, color: C.textSub, padding: "12px 0" }}>No project shown has both a budget and ClickUp tasks.</div>
        )}
      </div>

      {/* Per-project table */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        <div style={{ fontWeight: 700, fontSize: 14, color: C.text, marginRight: 8 }}>By project</div>
        {VIEWS.map(v => viewBtn(v.id, v.label))}
      </div>
      <div style={{ overflowX: "auto", border: `1px solid ${C.border}`, borderRadius: 10 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: C.font }}>
          <thead style={{ background: C.alt }}>
            <tr>
              {cols.map(c => (
                <th key={c.key} style={{ ...th, textAlign: c.right ? "right" : "left" }} title={c.title} onClick={() => clickSort(c.key)}>
                  {c.label}{sortCol.key === c.key ? (sortAsc ? " ▲" : " ▼") : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(s => (
              <tr key={s.project.id}>
                {cols.map(c => <td key={c.key} style={c.right ? num : td}>{c.cell(s)}</td>)}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={cols.length} style={{ ...td, textAlign: "center", padding: 24, color: C.textSub }}>No projects match the filters.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 11, color: C.textSub, marginTop: 8, marginBottom: 22 }}>
        Deliverables = ClickUp tasks that are not milestones (subtasks included); Milestones = ClickUp milestones. Achieved = done/complete/completed/closed; cancelled items are left out. &quot;Due&quot; columns count items due in the period&apos;s months. Runway uses this period&apos;s burn (billable hours, or all hours where none are billable). Meetings are those filed against the project with Process meeting.
      </div>

      {/* Consultants */}
      <div style={{ fontWeight: 700, fontSize: 14, color: C.text, marginBottom: 8 }}>By consultant</div>
      <div style={{ overflowX: "auto", border: `1px solid ${C.border}`, borderRadius: 10, marginBottom: 22 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: C.font }}>
          <thead style={{ background: C.alt }}>
            <tr>
              {["Consultant", "Hours", "Billable %", "Utilized %", "Productive %", "Planned", "Actual vs plan", "Projects"].map((h, i) => (
                <th key={h} style={{ ...th, cursor: "default", textAlign: i ? "right" : "left" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {consultants.map(c => (
              <tr key={c.id}>
                <td style={{ ...td, color: C.text, fontWeight: 600 }}>{c.name}</td>
                <td style={num}>{fmtH(c.total)}</td>
                <td style={num}>{fmtPct(pct(c.billable, c.total))}</td>
                <td style={num}>{fmtPct(pct(c.utilized, c.total))}</td>
                <td style={num}>{fmtPct(pct(c.productive, c.total))}</td>
                <td style={num}>{c.planned ? fmtH(c.planned) : "—"}</td>
                <td style={num}>{fmtPct(pct(c.total, c.planned))}</td>
                <td style={num}>{c.projects.size}</td>
              </tr>
            ))}
            {consultants.length === 0 && (
              <tr><td colSpan={8} style={{ ...td, textAlign: "center", padding: 24, color: C.textSub }}>
                {loading ? "Loading…" : "No time logged in the period."}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Phases */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
        <div style={{ fontWeight: 700, fontSize: 14, color: C.text }}>Hours by NetSuite phase</div>
        {phaseProjects.length > 0 && (
          <select value={phaseSel ?? ""} onChange={e => setPhaseProject(parseInt(e.target.value))} style={selStyle}>
            {phaseProjects.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        )}
        <span style={{ fontSize: 11, color: C.textSub }}>project to date</span>
      </div>
      {phaseRows.length === 0 ? (
        <div style={{ fontSize: 12, color: C.textSub, padding: "12px 0" }}>No NetSuite phases for the projects shown.</div>
      ) : (
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <div style={chartBox}>
            <ResponsiveContainer width="100%" height={Math.max(220, phaseChart.length * 34)}>
              <BarChart data={phaseChart} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 8 }} barGap={2}>
                <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" horizontal={false} />
                <XAxis type="number" tick={axisTick} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="name" width={150} tick={axisTick} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={tooltipStyle} formatter={(v, name) => [`${v} h`, name]} />
                <Legend wrapperStyle={{ fontSize: 12, paddingTop: 6 }} />
                <Bar dataKey="budgeted" name="Budgeted" fill={C.mid}  radius={[0, 3, 3, 0]} />
                <Bar dataKey="actual"   name="Actual"   fill={C.blue} radius={[0, 3, 3, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div style={{ flex: "1 1 420px", minWidth: 0, overflowX: "auto", border: `1px solid ${C.border}`, borderRadius: 10, alignSelf: "flex-start" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: C.font }}>
              <thead style={{ background: C.alt }}>
                <tr>
                  {["Phase", "Budgeted", "Actual", "Remaining", "Used", "Status"].map((h, i) => (
                    <th key={h} style={{ ...th, cursor: "default", textAlign: i && i < 5 ? "right" : "left" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {phaseRows.map(ph => {
                  const used = pct(ph.actualHours, ph.budgetedHours);
                  return (
                    <tr key={ph.phaseId}>
                      <td style={{ ...td, color: C.text }}>{ph.phaseName}</td>
                      <td style={num}>{fmtH(ph.budgetedHours)}</td>
                      <td style={num}>{fmtH(ph.actualHours)}</td>
                      <td style={num}>{fmtH(ph.remainingHours)}</td>
                      <td style={{ ...num, color: used !== null && used > 100 ? C.red : C.textMid, fontWeight: used !== null && used > 100 ? 600 : 400 }}>
                        {fmtPct(used)}
                      </td>
                      <td style={td}>{ph.phaseStatus || "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
