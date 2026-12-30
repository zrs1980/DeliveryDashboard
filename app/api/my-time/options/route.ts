import { NextRequest, NextResponse } from "next/server";
import { requireMyTime } from "@/lib/my-time-access";
import { runSuiteQL, runSuiteQLAll } from "@/lib/netsuite";
import type { MyTimeProject, MyTimeTask } from "@/lib/my-time-types";

export const revalidate = 0;

/**
 * Pickers for the Time Entries form.
 *
 *   GET                → { projects }  every active project, the user's recent ones first
 *   GET ?projectId=N   → { tasks }     that project's leaf tasks (time can't go on a summary task)
 */
export async function GET(req: NextRequest) {
  const me = await requireMyTime();
  if (me instanceof NextResponse) return me;

  const projectParam = req.nextUrl.searchParams.get("projectId");
  try {
    if (projectParam) {
      const projectId = Number(projectParam);
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return NextResponse.json({ error: "projectId must be a number" }, { status: 400 });
      }
      const rows = await runSuiteQLAll<{ id: string; title: string | null; parent: string | null }>(`
        SELECT pt.id, pt.title, pt.parent
        FROM projecttask pt
        WHERE pt.project = ?
        ORDER BY pt.id ASC
      `, [projectId]);
      const parents = new Set(rows.map(r => r.parent).filter(Boolean));
      const byId = new Map(rows.map(r => [r.id, r]));
      // "Phase › Task" so same-named tasks under different phases are distinguishable.
      const tasks: MyTimeTask[] = rows
        .filter(r => !parents.has(r.id))
        .map(r => {
          const parent = r.parent ? byId.get(r.parent) : undefined;
          const title = (r.title ?? "").trim() || `Task ${r.id}`;
          return { id: Number(r.id), title: parent?.title ? `${parent.title.trim()} › ${title}` : title };
        });
      return NextResponse.json({ tasks });
    }

    const [jobs, recent] = await Promise.all([
      runSuiteQLAll<{ id: string; project: string | null; customer_name: string | null; customer: string | null; billable: string | null }>(`
        SELECT j.id, j.companyname AS project, BUILTIN.DF(j.customer) AS customer_name, j.customer,
               j.custentity_ceba_is_billable AS billable
        FROM job j
        WHERE j.entitystatus = 2 AND j.isinactive = 'F'
      `),
      runSuiteQL<{ project_id: string }>(`
        SELECT DISTINCT tb.customer AS project_id
        FROM timebill tb
        WHERE tb.employee = ? AND tb.timetype = 'A' AND tb.trandate >= SYSDATE - 90
      `, [me.employee.id]).catch(err => {
        console.error("[my-time/options] recent projects lookup failed:", err);
        return [] as Array<{ project_id: string }>;
      }),
    ]);
    const recentIds = new Set(recent.map(r => r.project_id));
    const projects: MyTimeProject[] = jobs
      .map(j => ({
        id:         Number(j.id),
        // companyname is the PROJECT name in this account, not the client's.
        name:       [j.customer_name?.trim(), j.project?.trim() || `Project ${j.id}`].filter(Boolean).join(" : "),
        customerId: j.customer ? Number(j.customer) : null,
        billable:   j.billable === "T",
        recent:     recentIds.has(j.id),
      }))
      .sort((a, b) => Number(b.recent) - Number(a.recent) || a.name.localeCompare(b.name));
    return NextResponse.json({ projects });
  } catch (err) {
    console.error("[GET /api/my-time/options]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}
