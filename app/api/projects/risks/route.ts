import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { runSuiteQLAll } from "@/lib/netsuite";
import { RISK_FIELD, parseRisks, type Risk } from "@/lib/risks";

export const revalidate = 0;

/**
 * GET /api/projects/risks?projectIds=1,2,3
 *
 * Every listed project's risk log, read from custentity_loop_risk_log. Its own
 * request rather than a column in fetchActiveProjects, so a missing field costs
 * the Risk log column (which shows the error) and not the whole Projects tab.
 */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Interpolated into SQL, so integers only.
  const ids = (req.nextUrl.searchParams.get("projectIds") ?? "")
    .split(",").map(s => s.trim()).filter(s => /^\d+$/.test(s));
  if (ids.length === 0) return NextResponse.json({ risks: {} });

  try {
    const rows = await runSuiteQLAll<{ id: string; risk_log: string | null }>(`
      SELECT id, ${RISK_FIELD} AS risk_log FROM job WHERE id IN (${ids.join(",")})
    `);
    const risks: Record<string, Risk[]> = {};
    for (const r of rows) risks[r.id] = parseRisks(r.risk_log);
    return NextResponse.json({ risks });
  } catch (err) {
    console.error("[/api/projects/risks]", err);
    const msg = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json(
      {
        risks: {},
        error: /field|column|unknown identifier|invalid/i.test(msg)
          ? `Can't read ${RISK_FIELD} — has the field been created on the NetSuite project record? (${msg})`
          : msg,
      },
      { status: 500 },
    );
  }
}
