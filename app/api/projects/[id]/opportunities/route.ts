import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { patchRecord, runSuiteQLAll } from "@/lib/netsuite";
import { OPPORTUNITY_FIELD, OPPORTUNITY_STATUSES, cleanOpportunity, parseOpportunities, type Opportunity } from "@/lib/opportunities";

/** The project's current log, re-read from NetSuite; null when the project doesn't exist. */
async function readLog(projectId: number): Promise<Opportunity[] | null> {
  const rows = await runSuiteQLAll<{ opportunity_log: string | null }>(
    `SELECT ${OPPORTUNITY_FIELD} AS opportunity_log FROM job WHERE id = ?`, [projectId],
  );
  return rows.length === 0 ? null : parseOpportunities(rows[0].opportunity_log);
}

const parseId = (id: string) => {
  const n = parseInt(id);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const fail = (where: string, err: unknown) => {
  console.error(`[/api/projects/[id]/opportunities ${where}]`, err);
  return NextResponse.json(
    { error: err instanceof Error ? err.message : "Unknown error" },
    { status: 500 },
  );
};

/**
 * POST /api/projects/[id]/opportunities  { opportunity }
 *
 * Adds an opportunity (no `num`) or replaces the one with that `num`, then writes
 * the whole log back. Like the risk log, the current log is re-read from
 * NetSuite here rather than taken from the browser, so two PMs logging on the
 * same project don't erase each other's entries.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const projectId = parseId((await params).id);
    if (!projectId) return NextResponse.json({ error: "Invalid project id" }, { status: 400 });

    const body = (await req.json()) as { opportunity?: unknown };
    const opp = cleanOpportunity(body.opportunity);
    if (!opp) return NextResponse.json({ error: "Describe the opportunity (the real need)." }, { status: 400 });
    if (!opp.date) opp.date = new Date().toISOString().slice(0, 10);

    const current = await readLog(projectId);
    if (!current) return NextResponse.json({ error: "Project not found" }, { status: 404 });

    let opportunities: Opportunity[];
    if (opp.num > 0) {
      if (!current.some(e => e.num === opp.num)) {
        return NextResponse.json({ error: `Opportunity #${opp.num} no longer exists on this project.` }, { status: 409 });
      }
      opportunities = current.map(e => (e.num === opp.num ? opp : e));
    } else {
      // Numbers are never reused, so #3 keeps meaning the same opportunity.
      opp.num = current.reduce((m, e) => Math.max(m, e.num), 0) + 1;
      // A new opportunity always starts at To review, whatever the browser sent.
      opp.status = OPPORTUNITY_STATUSES[0];
      opp.noodleSr = "";
      opportunities = [...current, opp];
    }

    await patchRecord("job", projectId, { [OPPORTUNITY_FIELD]: JSON.stringify(opportunities) });
    console.log(`[/api/projects/${projectId}/opportunities] opportunity #${opp.num} saved by ${session.user.email}`);
    return NextResponse.json({ opportunity: opp, opportunities });
  } catch (err) {
    return fail("POST", err);
  }
}

/**
 * DELETE /api/projects/[id]/opportunities  { num }
 *
 * Removes an entry logged by mistake, so it stops counting toward the project's
 * opportunity total.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const projectId = parseId((await params).id);
    if (!projectId) return NextResponse.json({ error: "Invalid project id" }, { status: 400 });

    const { num } = (await req.json()) as { num?: unknown };
    if (typeof num !== "number" || !Number.isInteger(num) || num <= 0) {
      return NextResponse.json({ error: "Invalid opportunity number" }, { status: 400 });
    }

    const current = await readLog(projectId);
    if (!current) return NextResponse.json({ error: "Project not found" }, { status: 404 });

    const opportunities = current.filter(e => e.num !== num);
    if (opportunities.length !== current.length) {
      await patchRecord("job", projectId, { [OPPORTUNITY_FIELD]: JSON.stringify(opportunities) });
      console.log(`[/api/projects/${projectId}/opportunities] opportunity #${num} deleted by ${session.user.email}`);
    }
    return NextResponse.json({ opportunities });
  } catch (err) {
    return fail("DELETE", err);
  }
}
