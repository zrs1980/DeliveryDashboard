import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { runSuiteQLAll } from "@/lib/netsuite";
import { ESCALATION_FIELD, parseEscalations, type Escalation } from "@/lib/escalations";

export const revalidate = 0;

/**
 * GET /api/projects/escalations?projectIds=1,2,3
 *
 * Every listed project's escalation log, read from custentity_loop_escalation_log.
 * Its own request rather than a column in fetchActiveProjects, so a missing field
 * costs the Escalation log column (which shows the error) and not the whole tab.
 */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Interpolated into SQL, so integers only.
  const ids = (req.nextUrl.searchParams.get("projectIds") ?? "")
    .split(",").map(s => s.trim()).filter(s => /^\d+$/.test(s));
  if (ids.length === 0) return NextResponse.json({ escalations: {} });

  try {
    const rows = await runSuiteQLAll<{ id: string; escalation_log: string | null }>(`
      SELECT id, ${ESCALATION_FIELD} AS escalation_log FROM job WHERE id IN (${ids.join(",")})
    `);
    const escalations: Record<string, Escalation[]> = {};
    for (const r of rows) escalations[r.id] = parseEscalations(r.escalation_log);
    return NextResponse.json({ escalations });
  } catch (err) {
    console.error("[/api/projects/escalations]", err);
    const msg = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json(
      {
        escalations: {},
        error: /field|column|unknown identifier|invalid/i.test(msg)
          ? `Can't read ${ESCALATION_FIELD} — has the field been created on the NetSuite project record? (${msg})`
          : msg,
      },
      { status: 500 },
    );
  }
}
