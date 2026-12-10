import { NextRequest, NextResponse } from "next/server";
import { runSuiteQLAll } from "@/lib/netsuite";
import { getStaffRoster } from "@/lib/roster";

export const revalidate = 0;

/**
 * GET /api/metrics/hours?projectIds=1,2,3&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * NetSuite figures for the Projects tab's Metrics/KPIs subtab, over the period:
 *
 *  - rows:    actual time (timetype 'A') per project, consultant and month, with
 *             its billable / utilized / productive parts.
 *  - pending: actual hours per project still pending approval.
 *  - planned: resource-allocation hours per project, consultant and month, up to
 *             `to` — what the plan said would be worked.
 *  - billableByDay: billable actual hours per project per day, for the progress
 *             vs budget chart's week / month / quarter views.
 *
 * Aggregated in SuiteQL so a 12-month window stays a few thousand rows rather
 * than every individual entry. pending and planned are read separately so a
 * failure there costs that figure (null + an error), not the whole response.
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "2026-11-02" → "11/02/2026", the literal format the other timebill routes use. */
function nsDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${m}/${d}/${y}`;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Unknown error");

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const from = searchParams.get("from") ?? "";
  const to   = searchParams.get("to")   ?? "";
  // Interpolated into SQL, so integers only — anything else is dropped, not escaped.
  const projectIds = (searchParams.get("projectIds") ?? "")
    .split(",").map(s => s.trim()).filter(s => /^\d+$/.test(s));

  if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) {
    return NextResponse.json({ error: "from and to must be YYYY-MM-DD" }, { status: 400 });
  }
  if (projectIds.length === 0) {
    return NextResponse.json({ rows: [], employees: {}, pending: [], planned: [] });
  }

  const ids     = projectIds.join(",");
  const dateSql = `tb.trandate >= TO_DATE('${nsDate(from)}', 'MM/DD/YYYY')
        AND tb.trandate <= TO_DATE('${nsDate(to)}',   'MM/DD/YYYY')`;

  try {
    // ── Actual time ───────────────────────────────────────────────────────────
    // Grouped per day (the shape /api/admin/utilization already runs) and rolled
    // up to months below. `= 'T'`: SuiteQL omits a never-set checkbox entirely
    // (see CLAUDE.md), so anything else counts as not set.
    const [raw, roster] = await Promise.all([
      runSuiteQLAll<{
        project_id: string; employee_id: string; day: string;
        total_hours: string; billable_hours: string; utilized_hours: string; productive_hours: string;
      }>(`
        SELECT
          tb.customer                                                    AS project_id,
          tb.employee                                                    AS employee_id,
          TO_CHAR(tb.trandate, 'YYYY-MM-DD')                             AS day,
          SUM(tb.hours)                                                  AS total_hours,
          SUM(CASE WHEN tb.isbillable   = 'T' THEN tb.hours ELSE 0 END) AS billable_hours,
          SUM(CASE WHEN tb.isutilized   = 'T' THEN tb.hours ELSE 0 END) AS utilized_hours,
          SUM(CASE WHEN tb.isproductive = 'T' THEN tb.hours ELSE 0 END) AS productive_hours
        FROM timebill tb
        WHERE tb.customer IN (${ids})
          AND tb.timetype = 'A'
          AND ${dateSql}
        GROUP BY tb.customer, tb.employee, tb.trandate
      `),
      getStaffRoster(),
    ]);

    type Row = { projectId: number; employeeId: number; month: string;
                 total: number; billable: number; utilized: number; productive: number };
    const byKey = new Map<string, Row>();
    const employees: Record<string, string> = {};
    // Billable hours per project per day, for the progress vs budget chart's
    // week / quarter views — months alone can't place a week's end.
    const billableDay = new Map<string, { projectId: number; day: string; billable: number }>();
    for (const r of raw) {
      const b = parseFloat(r.billable_hours) || 0;
      if (b && r.day) {
        const dk = `${r.project_id}|${r.day}`;
        const d  = billableDay.get(dk) ?? { projectId: parseInt(r.project_id), day: r.day, billable: 0 };
        d.billable += b;
        billableDay.set(dk, d);
      }
      const month = (r.day ?? "").slice(0, 7);
      const key   = `${r.project_id}|${r.employee_id}|${month}`;
      const row   = byKey.get(key) ?? {
        projectId: parseInt(r.project_id), employeeId: parseInt(r.employee_id), month,
        total: 0, billable: 0, utilized: 0, productive: 0,
      };
      row.total      += parseFloat(r.total_hours)      || 0;
      row.billable   += parseFloat(r.billable_hours)   || 0;
      row.utilized   += parseFloat(r.utilized_hours)   || 0;
      row.productive += parseFloat(r.productive_hours) || 0;
      byKey.set(key, row);
      const known = roster.byId[parseInt(r.employee_id)];
      if (known) employees[r.employee_id] ??= known.name;
    }

    // ── Pending approval ──────────────────────────────────────────────────────
    // Matched on the status label, as Time Entries does: "Pending Approval" is
    // the only pending status in use. Entries with no approval status are not
    // awaiting anyone, so they don't count.
    let pending: { projectId: number; hours: number }[] | null = null;
    let pendingError: string | null = null;
    try {
      const rows = await runSuiteQLAll<{ project_id: string; approval_label: string | null; hours: string }>(`
        SELECT
          tb.customer                   AS project_id,
          BUILTIN.DF(tb.approvalstatus) AS approval_label,
          SUM(tb.hours)                 AS hours
        FROM timebill tb
        WHERE tb.customer IN (${ids})
          AND tb.timetype = 'A'
          AND ${dateSql}
        GROUP BY tb.customer, BUILTIN.DF(tb.approvalstatus)
      `);
      const acc: Record<string, number> = {};
      for (const r of rows) {
        if (!/pending/i.test(r.approval_label ?? "")) continue;
        acc[r.project_id] = (acc[r.project_id] ?? 0) + (parseFloat(r.hours) || 0);
      }
      pending = Object.entries(acc).map(([id, hours]) => ({ projectId: parseInt(id), hours }));
    } catch (e) {
      console.error("[/api/metrics/hours] pending approval:", e);
      pendingError = errMsg(e);
    }

    // ── Planned (resource allocations) ────────────────────────────────────────
    // Spread over working days (Mon–Fri) at weekly hours / 5 — the same
    // pro-rating the Resource Allocation grid uses for part weeks. Weekly hours:
    // percentOfTime of a 40h week, or numberHours per day when that is 0.
    let planned: { projectId: number; employeeId: number; month: string; hours: number }[] | null = null;
    let plannedError: string | null = null;
    try {
      const rows = await runSuiteQLAll<{
        employee_id: string; project_id: string; start_day: string; end_day: string;
        percentoftime: string | null; numberhours: string | null; resource_name: string | null;
      }>(`
        SELECT
          ra.allocationResource                AS employee_id,
          ra.project                           AS project_id,
          TO_CHAR(ra.startDate, 'YYYY-MM-DD')  AS start_day,
          TO_CHAR(ra.endDate,   'YYYY-MM-DD')  AS end_day,
          ra.percentOfTime,
          ra.numberHours,
          BUILTIN.DF(ra.allocationResource)    AS resource_name
        FROM resourceallocation ra
        WHERE ra.project IN (${ids})
          AND ra.endDate   >= TO_DATE('${nsDate(from)}', 'MM/DD/YYYY')
          AND ra.startDate <= TO_DATE('${nsDate(to)}',   'MM/DD/YYYY')
      `);
      const utc = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d); };
      const lo = utc(from), hi = utc(to);
      const acc = new Map<string, { projectId: number; employeeId: number; month: string; hours: number }>();
      for (const r of rows) {
        if (!ISO_DATE.test(r.start_day ?? "") || !ISO_DATE.test(r.end_day ?? "")) continue;
        const pctTime = parseFloat(r.percentoftime ?? "") || 0;
        const weekly  = pctTime > 0 ? (pctTime / 100) * 40 : (parseFloat(r.numberhours ?? "") || 0) * 5;
        if (weekly <= 0) continue;
        const perDay = weekly / 5;
        const end = Math.min(utc(r.end_day), hi);
        for (let t = Math.max(utc(r.start_day), lo); t <= end; t += 86_400_000) {
          const d = new Date(t);
          const dow = d.getUTCDay();
          if (dow === 0 || dow === 6) continue;
          const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
          const key = `${r.project_id}|${r.employee_id}|${month}`;
          const row = acc.get(key) ?? { projectId: parseInt(r.project_id), employeeId: parseInt(r.employee_id), month, hours: 0 };
          row.hours += perDay;
          acc.set(key, row);
        }
        // An allocation can be booked to a generic resource or vendor, which the
        // staff roster (employees only) doesn't know — take NetSuite's own name.
        const resourceName = (r.resource_name ?? "").trim();
        if (!employees[r.employee_id] && resourceName) employees[r.employee_id] = resourceName;
      }
      planned = [...acc.values()];
    } catch (e) {
      console.error("[/api/metrics/hours] planned:", e);
      plannedError = errMsg(e);
    }

    // ── Billable after the period ─────────────────────────────────────────────
    // When `to` is before today, the billable hours logged since — the progress
    // vs budget chart rebuilds "used as at" from all-time billable minus these.
    // Non-fatal: without them that chart overstates usage, nothing else.
    const billableAfter: Record<string, number> = {};
    if (to < new Date().toISOString().slice(0, 10)) {
      try {
        const rows = await runSuiteQLAll<{ project_id: string; hours: string }>(`
          SELECT tb.customer AS project_id, SUM(tb.hours) AS hours
          FROM timebill tb
          WHERE tb.customer IN (${ids})
            AND tb.timetype = 'A'
            AND tb.isbillable = 'T'
            AND tb.trandate > TO_DATE('${nsDate(to)}', 'MM/DD/YYYY')
          GROUP BY tb.customer
        `);
        for (const r of rows) billableAfter[r.project_id] = parseFloat(r.hours) || 0;
      } catch (e) {
        console.error("[/api/metrics/hours] billable after period:", e);
      }
    }

    // Anyone still unnamed: look them up as an entity (employee, vendor, generic
    // resource…). Non-fatal — the page falls back to "Employee #id".
    const unnamed = [...new Set([
      ...[...byKey.values()].map(r => r.employeeId),
      ...(planned ?? []).map(r => r.employeeId),
    ])].filter(id => !employees[String(id)]);
    if (unnamed.length > 0) {
      try {
        const rows = await runSuiteQLAll<{ id: string; altname: string | null; entityid: string | null }>(`
          SELECT id, altname, entityid FROM entity WHERE id IN (${unnamed.join(",")})
        `);
        for (const r of rows) {
          const name = (r.altname ?? "").trim() || (r.entityid ?? "").trim();
          if (name) employees[r.id] = name;
        }
      } catch (e) {
        console.error("[/api/metrics/hours] name lookup:", e);
      }
    }

    return NextResponse.json({
      rows: [...byKey.values()], employees, pending, pendingError, planned, plannedError, billableAfter,
      billableByDay: [...billableDay.values()],
    });
  } catch (err) {
    console.error("[/api/metrics/hours]", err);
    return NextResponse.json(
      { rows: [], employees: {}, pending: null, planned: null, error: errMsg(err) },
      { status: 500 },
    );
  }
}
