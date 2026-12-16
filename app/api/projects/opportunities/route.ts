import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { runSuiteQLAll } from "@/lib/netsuite";
import { OPPORTUNITY_FIELD, parseOpportunities, type Opportunity } from "@/lib/opportunities";

export const revalidate = 0;

/**
 * GET /api/projects/opportunities?projectIds=1,2,3
 *
 * Every listed project's opportunity log, read from custentity_loop_opportunity_log.
 * Its own request rather than a column in fetchActiveProjects, so a missing field
 * costs the Opportunities Log column (which shows the error) and not the whole tab.
 */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Interpolated into SQL, so integers only.
  const ids = (req.nextUrl.searchParams.get("projectIds") ?? "")
    .split(",").map(s => s.trim()).filter(s => /^\d+$/.test(s));
  if (ids.length === 0) return NextResponse.json({ opportunities: {} });

  try {
    const rows = await runSuiteQLAll<{ id: string; opportunity_log: string | null }>(`
      SELECT id, ${OPPORTUNITY_FIELD} AS opportunity_log FROM job WHERE id IN (${ids.join(",")})
    `);
    const opportunities: Record<string, Opportunity[]> = {};
    for (const r of rows) opportunities[r.id] = parseOpportunities(r.opportunity_log);
    return NextResponse.json({ opportunities });
  } catch (err) {
    console.error("[/api/projects/opportunities]", err);
    const msg = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json(
      {
        opportunities: {},
        error: /field|column|unknown identifier|invalid/i.test(msg)
          ? `Can't read ${OPPORTUNITY_FIELD} — has the field been created on the NetSuite project record? (${msg})`
          : msg,
      },
      { status: 500 },
    );
  }
}
