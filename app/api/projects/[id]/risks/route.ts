import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { patchRecord, runSuiteQLAll } from "@/lib/netsuite";
import { RISK_FIELD, cleanRisk, parseRisks } from "@/lib/risks";

/**
 * POST /api/projects/[id]/risks  { risk }
 *
 * Adds a risk (no `num`) or replaces the one with that `num`, then writes the
 * whole log back. The current log is re-read from NetSuite here rather than
 * taken from the browser, so two PMs saving different risks on the same project
 * don't erase each other's — unlike notes, which trust the client's copy.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { id } = await params;
    const projectId = parseInt(id);
    if (!Number.isFinite(projectId) || projectId <= 0) {
      return NextResponse.json({ error: "Invalid project id" }, { status: 400 });
    }

    const body = (await req.json()) as { risk?: unknown };
    const risk = cleanRisk(body.risk);
    if (!risk) {
      return NextResponse.json(
        { error: "A risk needs a description, a likelihood and an impact." },
        { status: 400 },
      );
    }
    if (!risk.raised) risk.raised = new Date().toISOString().slice(0, 10);
    // A new risk always starts Open; it can only be closed once it exists.
    if (risk.num === 0) Object.assign(risk, { status: "Open", closed: "", resolution: "" });
    if (risk.status === "Closed" && !risk.closed) risk.closed = new Date().toISOString().slice(0, 10);

    const rows = await runSuiteQLAll<{ risk_log: string | null }>(
      `SELECT ${RISK_FIELD} AS risk_log FROM job WHERE id = ?`, [projectId],
    );
    if (rows.length === 0) return NextResponse.json({ error: "Project not found" }, { status: 404 });
    const current = parseRisks(rows[0].risk_log);

    let risks;
    if (risk.num > 0) {
      if (!current.some(r => r.num === risk.num)) {
        return NextResponse.json({ error: `Risk #${risk.num} no longer exists on this project.` }, { status: 409 });
      }
      risks = current.map(r => (r.num === risk.num ? risk : r));
    } else {
      // Numbers are never reused, so a closed risk's # keeps meaning the same thing.
      risk.num = current.reduce((m, r) => Math.max(m, r.num), 0) + 1;
      risks = [...current, risk];
    }

    await patchRecord("job", projectId, { [RISK_FIELD]: JSON.stringify(risks) });
    console.log(`[/api/projects/${projectId}/risks] risk #${risk.num} saved by ${session.user.email}`);
    return NextResponse.json({ risk, risks });
  } catch (err) {
    console.error("[/api/projects/[id]/risks]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status: 500 },
    );
  }
}
