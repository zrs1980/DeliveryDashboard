"use client";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { C } from "@/lib/constants";
import { isFinishedForProgress, isMilestone, startOfToday } from "@/lib/clickup";
import type { CUTask, Project, ProjectPhase } from "@/lib/types";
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
 *  - NetSuite phases the dashboard already loads.
 */

type PeriodKey = "thisMonth" | "last3" | "last6" | "last12" | "ytd" | "custom";

const PERIODS: Array<{ id: PeriodKey; label: string }> = [
  { id: "thisMonth", label: "This month" },
  { id: "last3",     label: "Last 3 months" },
  { id: "last6",     label: "Last 6 months" },
  { id: "last12",    label: "Last 12 months" },
  { id: "ytd",       label: "Year to date" },
  { id: "custom",    label: "Custom range…" },
];

/** Longest custom range accepted — the hours query and charts are per month. */
const MAX_CUSTOM_DAYS = 3 * 366;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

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
/** A date-only "YYYY-MM-DD" as LOCAL midnight. Date.parse reads it as UTC, which is the previous day west of UTC. */
const localDay = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d).getTime(); };

/** Whole months, oldest first, ending with the current month. */
function periodMonths(p: Exclude<PeriodKey, "custom">): string[] {
  const now = new Date();
  const count = p === "thisMonth" ? 1 : p === "last3" ? 3 : p === "last6" ? 6 : p === "last12" ? 12 : now.getMonth() + 1;
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) out.push(monthKey(new Date(now.getFullYear(), now.getMonth() - i, 1)));
  return out;
}

/** Every month touched by [fromMs, toMs], oldest first. */
function monthsBetween(fromMs: number, toMs: number): string[] {
  const out: string[] = [];
  const d = new Date(fromMs); d.setDate(1);
  while (d.getTime() <= toMs) { out.push(monthKey(d)); d.setMonth(d.getMonth() + 1); }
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
  /** Billable hours per project logged after `to` (to today) — 0/absent when `to` is today. */
  billableAfter?: Record<string, number>;
  /** Billable actual hours per project per day ("YYYY-MM-DD") in the period. */
  billableByDay?: { projectId: number; day: string; billable: number }[];
  error?:       string;
}
const EMPTY: MetricsData = { rows: [], employees: {}, pending: [], planned: [] };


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
  /** Budget hours − billable hours logged to date. */
  remaining:       number;
  /** Billable hours logged to date ÷ budget hours; 0 without a budget. */
  used:            number;
  /** Work done ÷ used, capped at 2; 1 while almost nothing is used. */
  spi:             number;
  /** Months of budget left at the period's burn; null = no budget or no burn. */
  runwayMonths:    number | null;
  runoutMs:        number | null;
  hasTasks:        boolean;
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : null);
const fmtPct = (v: number | null) => (v === null ? "—" : `${v}%`);
const fmtH = (h: number) => h.toLocaleString("en-US", { maximumFractionDigits: 1 });
const sumBy = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);


interface Col {
  key:    string;
  label:  string;
  title?: string;
  right?: boolean;
  sort:   (s: ProjectStats) => number | string;
  cell:   (s: ProjectStats) => ReactNode;
}

export function ProjectMetrics({ projects, phases = [] }: {
  projects: Project[];
  phases?:  ProjectPhase[];
}) {
  const [period, setPeriod]   = useState<PeriodKey>("last6");
  const [data, setData]       = useState<MetricsData>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState<string | null>(null);
  const [sortKey, setSortKey] = useState("project");
  const [sortAsc, setSortAsc] = useState(true);
  const [phaseProject, setPhaseProject] = useState<number | null>(null);
  const [trendProject, setTrendProject] = useState<number | null>(null);
  const [trendGrain, setTrendGrain]     = useState<"week" | "month" | "quarter">("month");

  // Custom range: defaults to the start of the month 2 months back → today.
  const [customFrom, setCustomFrom] = useState(() => { const d = new Date(); return isoDay(new Date(d.getFullYear(), d.getMonth() - 2, 1)); });
  const [customTo, setCustomTo]     = useState(() => isoDay(new Date()));

  const todayMs = startOfToday();
  // An unusable custom range falls back to the default period, and says why.
  const customError = period !== "custom" ? null
    : !ISO_DAY.test(customFrom) || !ISO_DAY.test(customTo) ? "Pick both dates"
    : localDay(customTo) < localDay(customFrom) ? "End date is before the start date"
    : localDay(customFrom) > todayMs ? "Start date is in the future"
    : (localDay(customTo) - localDay(customFrom)) / DAY_MS > MAX_CUSTOM_DAYS ? "Range is longer than 3 years"
    : null;
  const isCustom = period === "custom" && !customError;

  //  fromMs  — first day of the period.
  //  dueToMs — last day a due date counts (presets: the end of the current
  //            month, future days included; custom: the end date).
  //  endMs   — last day of logged hours and finished work: today, or the custom
  //            end date when that is earlier.
  const months = useMemo(
    () => isCustom ? monthsBetween(localDay(customFrom), localDay(customTo))
                   : periodMonths(period === "custom" ? "last6" : period),
    [isCustom, period, customFrom, customTo],
  );
  const [fy, fm] = months[0].split("-").map(Number);
  const fromMs  = isCustom ? localDay(customFrom) : new Date(fy, fm - 1, 1).getTime();
  const dueToMs = isCustom ? localDay(customTo) : todayMs;
  const endMs   = isCustom ? Math.min(localDay(customTo), todayMs) : todayMs;
  const from    = isoDay(new Date(fromMs));
  const to      = isoDay(new Date(endMs));
  const monthSet = useMemo(() => new Set(months), [months]);
  const inPeriod = (ms: number | null) => ms !== null && ms >= fromMs && dayOf(ms) <= endMs;
  const dueInPeriod = (t: CUTask) => {
    if (!t.due_date) return false;
    const due = parseInt(t.due_date);
    return isCustom ? dayOf(due) >= fromMs && dayOf(due) <= dueToMs : monthSet.has(monthKey(new Date(due)));
  };
  // Months of the period elapsed so far — the burn-rate denominator.
  const elapsedMonths = Math.max((endMs + DAY_MS - fromMs) / MONTH_MS, 0.25);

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


    // Remaining = budget − billable hours logged to date (not NetSuite's hand-kept
    // remaining-hours field).
    const remaining = project.budget_hours - (project.billableHours ?? 0);
    // Budget used on the same basis, and the schedule index built on it (same
    // rule as /api/projects, only over billable hours).
    const used = project.budget_hours > 0 ? (project.billableHours ?? 0) / project.budget_hours : 0;
    const spi  = used > 0.01 ? Math.min(project.pct / used, 2) : 1;

    // Runway: what's left of the budget at this period's burn. Burn is billable
    // hours where the project logs them (time & materials), all hours otherwise
    // (fixed fee logs non-billable by design).
    const burnPerMonth = (billable > 0 ? billable : hours) / elapsedMonths;
    let runwayMonths: number | null = null;
    let runoutMs: number | null = null;
    if (project.budget_hours > 0 && burnPerMonth > 0) {
      runwayMonths = Math.max(remaining, 0) / burnPerMonth;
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
      remaining, used, spi, runwayMonths, runoutMs,
      hasTasks: tasks.length > 0,
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [projects, data, fromMs, endMs, dueToMs, isCustom, todayMs, monthSet]);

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
  };
  const runsOutEarly = stats.filter(s => s.runoutMs !== null && s.project.goliveDate
    && s.runoutMs < localDay(s.project.goliveDate)).length;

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
  // Both kept inside the period, which a custom range can start or end mid-month.
  const dueChart = (items: CUTask[]) => months.map(m => ({
    month: monthLabel(m),
    due: items.filter(t => dueInPeriod(t) && monthKey(new Date(parseInt(t.due_date!))) === m).length,
    achieved: items.filter(t => {
      const f = isAchieved(t) ? finishedAt(t) : null;
      return f !== null && inPeriod(f) && monthKey(new Date(f)) === m;
    }).length,
  }));
  const delivChart = dueChart(allLive.filter(t => !isMilestone(t)));

  // ── Progress vs budget, by week / month / quarter (one project) ────────────
  //  - Budget used: billable hours to date minus those logged after that month,
  //    over budget hours — as the Budget used column.
  //  - Progress: tasks finished by then ÷ tasks created by then, finished as
  //    Progress % counts it (cancelled included).
  const trendProjects = projects
    .filter(p => p.budget_hours > 0 && (p.tasks ?? []).length > 0)
    .sort((a, b) => a.label.localeCompare(b.label));
  const trendP = trendProjects.find(p => p.id === trendProject) ?? trendProjects[0] ?? null;
  // Points: one per week / month / quarter that has started by the period's end,
  // each as at that bucket's last day (or the period's end, if sooner). Only the
  // end matters — a point is a snapshot, so a bucket starting before the period
  // is fine.
  const trendBuckets = (() => {
    const out: { label: string; endDay: number }[] = [];
    const push = (label: string, lastDay: number) => out.push({ label, endDay: Math.min(lastDay, endMs) });
    if (trendGrain === "week") {
      const d = new Date(fromMs); d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - ((d.getDay() + 6) % 7));            // Monday
      while (d.getTime() <= endMs) {
        const last = new Date(d); last.setDate(d.getDate() + 6);
        push(d.toLocaleDateString("en-US", { month: "short", day: "numeric" }), last.getTime());
        d.setDate(d.getDate() + 7);
      }
    } else if (trendGrain === "quarter") {
      const s = new Date(fromMs);
      const d = new Date(s.getFullYear(), Math.floor(s.getMonth() / 3) * 3, 1);
      while (d.getTime() <= endMs) {
        const last = new Date(d.getFullYear(), d.getMonth() + 3, 0);
        push(`Q${Math.floor(d.getMonth() / 3) + 1} ${String(d.getFullYear()).slice(2)}`, last.getTime());
        d.setMonth(d.getMonth() + 3);
      }
    } else {
      for (const m of months) {
        const [y, mo] = m.split("-").map(Number);
        if (new Date(y, mo - 1, 1).getTime() > endMs) continue;
        push(monthLabel(m), new Date(y, mo, 0).getTime());
      }
    }
    return out;
  })();

  // Rebuilt backwards from today's figures, so the last point always equals
  // Work done / Budget used.
  const trendChart = (() => {
    if (!trendP) return [];
    const budget = trendP.budget_hours;
    const billableToDate = trendP.billableHours ?? 0;
    // Logged after the period's end (a custom range ending before today).
    const afterPeriod = data.billableAfter?.[String(trendP.id)] ?? 0;
    const days = (data.billableByDay ?? []).filter(r => r.projectId === trendP.id);
    const tasks = trendP.tasks ?? [];
    return trendBuckets.map(b => {
      const end    = b.endDay + DAY_MS - 1;
      const endIso = isoDay(new Date(b.endDay));
      // Billable hours logged after this point, inside the period and beyond it.
      const after = sumBy(days.filter(r => r.day > endIso), r => r.billable) + afterPeriod;
      const created  = tasks.filter(t => (msOf(t.date_created) ?? 0) <= end);
      const finished = created.filter(t => isFinishedForProgress(t) && (finishedAt(t) ?? todayMs) <= end);
      const progress = created.length ? Math.round((finished.length / created.length) * 100) : 0;
      const used = budget > 0 ? Math.max(0, Math.round(((billableToDate - after) / budget) * 100)) : 0;
      return { month: b.label, progress, used, gap: progress - used };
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
  // Parent tasks only: each NetSuite phase is a parent task with child tasks under it.
  const topPhases = phases.filter(ph => ph.parentId == null);
  const phaseProjects = projects
    .filter(p => topPhases.some(ph => ph.projectId === p.id))
    .sort((a, b) => a.label.localeCompare(b.label));
  const phaseSel = phaseProjects.find(p => p.id === phaseProject)?.id ?? phaseProjects[0]?.id ?? null;
  const phaseRows = topPhases
    .filter(ph => ph.projectId === phaseSel && projectIds.has(ph.projectId))
    .sort((a, b) => (a.phaseStart ?? "").localeCompare(b.phaseStart ?? "") || a.phaseId - b.phaseId);
  const phaseChart = phaseRows.map(ph => ({
    name: ph.phaseTitle || ph.phaseName,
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
        {fmtDate(localDay(s.project.goliveDate))}
        <span style={{ color: C.textSub }}> · {s.project.daysLeft! >= 0 ? `${s.project.daysLeft}d` : `${-s.project.daysLeft!}d late`}</span>
      </span>
    ) : "—",
  };

  const cols: Col[] = [
    C_PROJECT, C_PM,
    { key: "budget", label: "Budget used", right: true, title: "Billable hours logged to date ÷ budget hours",
      sort: s => (s.project.budget_hours > 0 ? s.used : -1),
      cell: s => (s.project.budget_hours > 0
        ? <span title={`${fmtH(s.project.billableHours ?? 0)} of ${fmtH(s.project.budget_hours)} h billable`}>{Math.round(s.used * 100)}%</span>
        : "—") },
    { key: "spi", label: "Schedule index", right: true, title: "Work done ÷ budget used. Below 1 = burning hours faster than delivering.",
      sort: s => (s.project.budget_hours > 0 ? s.spi : 99),
      cell: s => (s.project.budget_hours > 0 && s.hasTasks
        ? <span style={{ color: spiColor(s.spi), fontWeight: 600 }}>{s.spi.toFixed(2)}</span> : "—") },
    { key: "rem", label: "Remaining", right: true, title: "Budget hours − billable hours logged to date", sort: s => (s.project.budget_hours > 0 ? s.remaining : -1),
      cell: s => (s.project.budget_hours > 0 ? `${fmtH(s.remaining)} h` : "—") },
    { key: "runway", label: "Runway", right: true,
      title: "When the remaining budget runs out at this period's burn. Red = before go-live.",
      sort: s => s.runwayMonths ?? 9999,
      cell: s => {
        if (s.project.budget_hours <= 0) return "—";
        if (s.remaining <= 0) return <span style={{ color: C.red, fontWeight: 600 }}>Exhausted</span>;
        if (s.runoutMs === null) return <span style={{ color: C.textSub }}>no burn</span>;
        const early = !!s.project.goliveDate && s.runoutMs < localDay(s.project.goliveDate);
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
    { key: "pending", label: "Pending approval", right: true, sort: s => s.pending,
      cell: s => (s.pending ? <span style={{ color: C.orange }}>{fmtH(s.pending)} h</span> : "—") },
  ];
  const sortCol = cols.find(c => c.key === sortKey) ?? cols[0];
  const rows = [...stats].sort((a, b) => {
    const va = sortCol.sort(a), vb = sortCol.sort(b);
    const c = typeof va === "string" ? va.localeCompare(vb as string) : (va as number) - (vb as number);
    return sortAsc ? c : -c;
  });
  const clickSort = (k: string) => {
    if (k === sortKey) setSortAsc(a => !a);
    else { setSortKey(k); setSortAsc(k === "project" || k === "pm" || k === "spi" || k === "golive" || k === "runway"); }
  };

  return (
    <div style={{ padding: "16px 22px 22px" }}>
      {/* Period */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: C.textSub, textTransform: "uppercase" }}>Period</span>
        <select value={period} onChange={e => setPeriod(e.target.value as PeriodKey)} style={selStyle}>
          {PERIODS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        {period === "custom" && <>
          <input type="date" value={customFrom} max={customTo || undefined} onChange={e => setCustomFrom(e.target.value)}
            aria-label="Period start" style={selStyle} />
          <span style={{ fontSize: 12, color: C.textSub }}>to</span>
          <input type="date" value={customTo} min={customFrom || undefined} onChange={e => setCustomTo(e.target.value)}
            aria-label="Period end" style={selStyle} />
        </>}
        {customError && <span style={{ fontSize: 12, color: C.orange }}>{customError} — showing the last 6 months.</span>}
        <span style={{ fontSize: 12, color: C.textSub }}>
          {from} → {to}{isCustom && dueToMs > endMs ? ` (due dates to ${isoDay(new Date(dueToMs))})` : ""}
          {loading ? " · loading NetSuite hours…" : ""}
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
          <div style={{ display: "inline-flex", border: `1px solid ${C.border}`, borderRadius: 6, overflow: "hidden" }}>
            {(["week", "month", "quarter"] as const).map(g => (
              <button key={g} onClick={() => setTrendGrain(g)} style={{
                padding: "4px 12px", fontSize: 12, fontFamily: C.font, cursor: "pointer", border: "none",
                fontWeight: trendGrain === g ? 700 : 500,
                background: trendGrain === g ? C.blueBg : C.surface,
                color: trendGrain === g ? C.blue : C.textMid,
              }}>
                {g === "week" ? "Week" : g === "month" ? "Month" : "Quarter"}
              </button>
            ))}
          </div>
        </div>
        <div style={{ fontSize: 11, color: C.textSub, marginTop: 2, marginBottom: 8 }}>
          At each {trendGrain} end, over the selected period · bars = gap (progress − budget used, points): negative/red = burning budget faster than delivering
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
              <Bar dataKey="gap" name="Gap" maxBarSize={18} radius={[3, 3, 0, 0]}>
                {trendChart.map((d, i) => <Cell key={i} fill={d.gap < 0 ? C.redBd : C.greenBd} />)}
              </Bar>
              <Line dataKey="used"     name="Budget used" stroke={C.blue} strokeWidth={2} dot={trendChart.length > 26 ? false : { r: 3 }} />
              <Line dataKey="progress" name="Progress"    stroke={C.teal} strokeWidth={2} dot={trendChart.length > 26 ? false : { r: 3 }} />
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <div style={{ fontSize: 12, color: C.textSub, padding: "12px 0" }}>No project shown has both a budget and ClickUp tasks.</div>
        )}
      </div>

      {/* Per-project table */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        <div style={{ fontWeight: 700, fontSize: 14, color: C.text, marginRight: 8 }}>By project</div>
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
        Runway uses this period&apos;s burn (billable hours, or all hours where none are billable).
      </div>

      {/* Consultants */}
      <div style={{ fontWeight: 700, fontSize: 14, color: C.text, marginBottom: 8 }}>By consultant</div>
      <div style={{ overflowX: "auto", border: `1px solid ${C.border}`, borderRadius: 10, marginBottom: 22 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: C.font }}>
          <thead style={{ background: C.alt }}>
            <tr>
              {["Consultant", "Hours", "Billable %", "Planned", "Actual vs plan"].map((h, i) => (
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
                <td style={num}>{c.planned ? fmtH(c.planned) : "—"}</td>
                <td style={num}>{fmtPct(pct(c.total, c.planned))}</td>
              </tr>
            ))}
            {consultants.length === 0 && (
              <tr><td colSpan={5} style={{ ...td, textAlign: "center", padding: 24, color: C.textSub }}>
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
                <YAxis type="category" dataKey="name" width={220} tick={axisTick} tickFormatter={(v: string) => (v.length > 32 ? `${v.slice(0, 31)}…` : v)} axisLine={false} tickLine={false} />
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
                      <td style={{ ...td, color: C.text }}>{ph.phaseTitle || ph.phaseName}</td>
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
