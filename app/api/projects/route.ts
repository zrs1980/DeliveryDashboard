import { NextRequest, NextResponse } from "next/server";
import { fetchActiveProjects, fetchActualHoursBetween, fetchTimebillHours, fetchBillableHours, fetchProjectStatuses, fetchKickoffDates, PROJECT_STATUS_NAMES, type ProjectScope } from "@/lib/netsuite";
import { fetchListTasks, resolveClickUpListId, extractClickUpListId, getWorkspaceLists, matchListByCompanyName, deriveTaskRollup } from "@/lib/clickup";
import { nsProjectUrl, CLICKUP_LIST_OVERRIDES, STANDALONE_CLICKUP_LISTS, HIDDEN_SUPPORT_PROJECT_IDS } from "@/lib/constants";
import { getPmRoster, getStaffRoster, nameFor } from "@/lib/roster";
import type { Project, ProjectHealth, ProjectNote, SupportFields } from "@/lib/types";

// List value name (custentity_loop_internal_status) → status. Anything else,
// including "Not set" and an empty field, reads as "unset".
const HEALTH_BY_NAME: Record<string, ProjectHealth> = Object.fromEntries(
  Object.entries(PROJECT_STATUS_NAMES).map(([h, name]) => [name.toLowerCase(), h as ProjectHealth])
);

export const revalidate = 0; // always fresh

// SuiteQL returns dates as "M/D/YYYY" — normalize to "YYYY-MM-DD"
function normalizeNSDate(raw: string | null): string | null {
  if (!raw) return null;
  const parts = raw.split("/");
  if (parts.length === 3) {
    const [m, d, y] = parts;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return raw; // already ISO or unknown — pass through
}

function daysUntil(isoDate: string): number {
  const d = new Date(isoDate.slice(0, 10) + "T00:00:00");
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - today.getTime()) / 86400000);
}

function supportFields(
  p: { monthly_hours?: string | null; renewal_date?: string | null },
  monthActual: number,
): SupportFields {
  // The list option's label, e.g. "20" — or "20 hours", so take the first number in it.
  const monthly     = parseFloat((p.monthly_hours ?? "").replace(/,/g, "").match(/\d+(\.\d+)?/)?.[0] ?? "");
  const renewalDate = normalizeNSDate(p.renewal_date ?? null);
  return {
    monthlyHours:    Number.isFinite(monthly) ? monthly : null,
    monthActual,
    renewalDate,
    renewalDaysLeft: renewalDate ? daysUntil(renewalDate) : null,
  };
}

function parseNotes(raw: string | null): ProjectNote[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * GET /api/projects[?scope=support|msaTasks]
 *
 * Default: Implementation/Service projects plus the standalone internal ClickUp
 * lists. scope=support: the Projects tab's Support projects (MSA, General
 * Consulting, Standard/Premium/Platinum Support), built the same way so the
 * same table renders them; no standalone lists. scope=msaTasks: the MSA
 * projects flagged custentity_loop_msa_show_in_pm_dash_task, with their ClickUp
 * tasks, for the Tasks tab's project list only.
 */
export async function GET(req: NextRequest) {
  try {
    const scopeParam = req.nextUrl.searchParams.get("scope");
    const scope: ProjectScope = scopeParam === "support" || scopeParam === "msaTasks" ? scopeParam : "delivery";
    const rawProjects = (await fetchActiveProjects(scope))
      .filter(p => scope !== "support" || !HIDDEN_SUPPORT_PROJECT_IDS.has(parseInt(p.id)));
    const projectIds  = rawProjects.map(p => parseInt(p.id));

    // Support: actual time this calendar month, measured against custentity9.
    const monthHours: Record<number, number> = {};
    if (scope === "support") {
      const now = new Date();
      const rows = await fetchActualHoursBetween(
        projectIds,
        new Date(now.getFullYear(), now.getMonth(), 1),
        new Date(now.getFullYear(), now.getMonth() + 1, 0),
      );
      for (const r of rows) monthHours[parseInt(r.project_id)] = parseFloat(r.actual_hours) || 0;
    }

    // Fetch timebill hours (per employee) + billable hours (per project) in parallel.
    // The rosters come along: staff resolves the projectmanager field to a name,
    // and the PM roster drives the most-hours fallback when that field is empty.
    // Kick-off date applies to Implementation projects (jobtype 1) only.
    // Kick-off dates for every delivery project — Implementation and Service alike.
    const kickoffIds = scope !== "delivery" ? [] : rawProjects.map(p => parseInt(p.id));
    const [timebillRows, billableRows, pmRoster, staffRoster, statusRows, kickoffRows] = await Promise.all([
      fetchTimebillHours(projectIds),
      fetchBillableHours(projectIds).catch(() => [] as Awaited<ReturnType<typeof fetchBillableHours>>),
      getPmRoster({ includeInactive: true }),
      getStaffRoster(),
      // A failed read (e.g. the field not created yet) leaves every project
      // "Not set" rather than failing the whole Projects tab.
      fetchProjectStatuses(projectIds).catch(err => {
        console.error("[/api/projects] project status:", err);
        return [] as Awaited<ReturnType<typeof fetchProjectStatuses>>;
      }),
      fetchKickoffDates(kickoffIds).catch(err => {
        console.error("[/api/projects] kick-off date:", err);
        return [] as Awaited<ReturnType<typeof fetchKickoffDates>>;
      }),
    ]);

    const kickoffByProject: Record<number, string | null> = {};
    for (const r of kickoffRows) kickoffByProject[parseInt(r.id)] = normalizeNSDate(r.kickoff_date);

    const healthByProject: Record<number, ProjectHealth> = {};
    for (const r of statusRows) {
      healthByProject[parseInt(r.id)] = HEALTH_BY_NAME[(r.status ?? "").trim().toLowerCase()] ?? "unset";
    }

    // Build timebill map: projectId → total hours logged
    const timebillByProject: Record<number, number> = {};
    for (const row of timebillRows) {
      const pid = parseInt(row.project_id);
      timebillByProject[pid] = (timebillByProject[pid] ?? 0) + parseFloat(row.total_hours);
    }

    // Build billable map: projectId → billable-flagged hours
    const billableByProject: Record<number, number> = {};
    for (const row of billableRows) {
      const pid = parseInt(row.project_id);
      billableByProject[pid] = (billableByProject[pid] ?? 0) + (parseFloat(row.billable_hours) || 0);
    }

    // Support projects skip ClickUp entirely: the Support tab doesn't use it, and
    // the per-project task fetches were most of that tab's load time.
    const withClickUp = scope !== "support";

    // Pre-fetch workspace lists for name-based fallback matching (cached 1h)
    const TEAM_ID = process.env.CLICKUP_TEAM_ID!;
    const workspaceLists = withClickUp ? await getWorkspaceLists(TEAM_ID).catch(() => []) : [];

    // Fetch ClickUp tasks for each project (with ClickUp URL)
    const projects: Project[] = await Promise.all(
      rawProjects.map(async (p) => {
        const id            = parseInt(p.id);
        const budget_hours  = parseFloat(p.budget_hours) || 0;
        const remaining     = parseFloat(p.remaining_hours) || 0;
        const actual        = budget_hours - remaining;
        const clickupListId = extractClickUpListId(p.clickup_url);

        // Fetch ClickUp tasks — priority: override map → URL resolution → name match
        let tasks: Awaited<ReturnType<typeof fetchListTasks>> = [];
        let clickupError: string | null = null;
        try {
          const overrideListId = CLICKUP_LIST_OVERRIDES[id];
          if (!withClickUp) {
            // Not fetched — see withClickUp. No error: nothing is missing.
          } else if (overrideListId) {
            tasks = await fetchListTasks(overrideListId);
          } else if (p.clickup_url) {
            const resolvedListId = await resolveClickUpListId(p.clickup_url);
            if (resolvedListId) {
              tasks = await fetchListTasks(resolvedListId);
            } else {
              // Fall back to matching by company name in workspace list catalog
              const nameListId = matchListByCompanyName(p.companyname, workspaceLists);
              if (nameListId) {
                tasks = await fetchListTasks(nameListId);
              } else {
                clickupError = `Could not resolve list ID from URL: ${p.clickup_url}`;
              }
            }
          } else if (workspaceLists.length > 0) {
            // No URL — try name match anyway
            const nameListId = matchListByCompanyName(p.companyname, workspaceLists);
            if (nameListId) {
              tasks = await fetchListTasks(nameListId);
            } else {
              clickupError = "No ClickUp URL set on this project (custentity20 is empty)";
            }
          } else {
            clickupError = "No ClickUp URL set on this project (custentity20 is empty)";
          }
        } catch (e) {
          clickupError = e instanceof Error ? e.message : String(e);
          console.error(`[ClickUp] project ${p.id} (${p.companyname}):`, clickupError);
        }

        const rollup    = deriveTaskRollup(tasks);
        const pct       = rollup.pct;
        const totalH    = actual + remaining;
        const burnRate  = totalH > 0 ? actual / totalH : 0;
        const spi       = burnRate > 0.01 ? Math.min(pct / burnRate, 2) : 1;
        const budgetGap = burnRate - pct;

        // Go-live date & days left
        const goliveDate = normalizeNSDate(p.golive_date);
        let daysLeft: number | null = null;
        let isOverdue = false;
        if (goliveDate) {
          const gl = new Date(goliveDate);
          gl.setHours(0, 0, 0, 0);
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          daysLeft = Math.round((gl.getTime() - today.getTime()) / 86400000);
          isOverdue = daysLeft < 0 && pct < 1;
        }


        // PM is the NetSuite projectmanager field. Only when that is empty does it
        // fall back to the PM-roster employee with the most hours on the project.
        let pm: string;
        if (p.project_manager_id) {
          pm = nameFor(staffRoster, p.project_manager_id);
        } else {
          const pmEntry = timebillRows
            .filter(r => parseInt(r.project_id) === id && pmRoster.byId[parseInt(r.employee)])
            .sort((a, b) => parseFloat(b.total_hours) - parseFloat(a.total_hours))[0];
          pm = pmEntry ? pmRoster.byId[parseInt(pmEntry.employee)].name : "—";
        }

        // Timebill integrity warning. timebillByProject is actual time only
        // (timetype='A') — allocated time is a forecast, not work done, and
        // counting it here made this fire on almost every project.
        const timebillTotal = timebillByProject[id] ?? 0;
        const consumed = budget_hours - remaining;
        const timebillWarning = timebillTotal > consumed + 20;

        const clientName   = p.customer_name || p.companyname;
        const projectName  = p.companyname || p.entityid;

        return {
          id,
          entityid:      p.entityid,
          projectName,
          label:         `${clientName} — ${projectName}`,
          client:        clientName,
          customerNsId:  p.customer_ns_id ? String(p.customer_ns_id) : null,
          projectType:   scope !== "delivery"
            ? (p.jobtype_name ?? "").trim() || "Support"
            : parseInt(p.jobtype) === 1 ? "Implementation" : "Service",
          pm,
          goliveDate,
          kickoffDate:   kickoffByProject[id] ?? null,
          daysLeft,
          isOverdue,
          budget_hours,
          actual,
          billableHours: billableByProject[id] ?? 0,
          rem:           remaining,
          pct,
          burnRate,
          spi,
          budgetGap,
          health:        healthByProject[id] ?? "unset",
          nsUrl:         nsProjectUrl(id),
          clickupUrl:    p.clickup_url ?? null,
          clickupListId,
          tasks,
          blocked:       rollup.blocked,
          clientPending: rollup.clientPending,
          milestones:    rollup.milestones,
          timebillWarning,
          notes: parseNotes(p.user_notes),
          clickupError,
          slackCanvasId: p.slack_canvas_id ?? null,
          projectFolderUrl: p.project_folder ?? null,
          support: scope === "support" ? supportFields(p, monthHours[id] ?? 0) : undefined,
        } satisfies Project;
      })
    );

    // Fetch standalone internal ClickUp lists (no NS project backing)
    const standaloneProjects: Project[] = scope !== "delivery" ? [] : await Promise.all(
      STANDALONE_CLICKUP_LISTS.map(async ({ listId, label }, idx) => {
        let tasks: Awaited<ReturnType<typeof fetchListTasks>> = [];
        let clickupError: string | null = null;
        try {
          tasks = await fetchListTasks(listId);
        } catch (e) {
          clickupError = e instanceof Error ? e.message : String(e);
        }
        const rollup = deriveTaskRollup(tasks);
        const pct    = rollup.pct;
        return {
          id:            -(idx + 1),
          entityid:      "INTERNAL",
          projectName:   label,
          label,
          client:        "Loop Services Internal",
          // Internal ClickUp lists have no NetSuite job, so no customer to join
          // to. The CS layer never sees these.
          customerNsId:  null,
          projectType:   "Service" as const,
          pm:            "—",
          goliveDate:    null,
          daysLeft:      null,
          isOverdue:     false,
          budget_hours:  0,
          actual:        0,
          billableHours: 0,
          rem:           0,
          pct,
          burnRate:      0,
          spi:           1,
          budgetGap:     0,
          health:        "unset" as const,
          nsUrl:         "",
          clickupUrl:    `https://app.clickup.com/42022327/v/l/li/${listId}`,
          clickupListId: listId,
          tasks,
          blocked:       rollup.blocked,
          clientPending: rollup.clientPending,
          milestones:    rollup.milestones,
          timebillWarning: false,
          notes:         [],
          clickupError,
          isInternal:    true,
          slackCanvasId: null,
          projectFolderUrl: null,
        } satisfies Project;
      })
    );

    return NextResponse.json({ projects: [...projects, ...standaloneProjects], updatedAt: new Date().toISOString() });
  } catch (err) {
    console.error("[/api/projects]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status: 500 }
    );
  }
}
