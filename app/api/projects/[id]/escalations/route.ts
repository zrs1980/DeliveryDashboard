import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { patchRecord, runSuiteQLAll } from "@/lib/netsuite";
import { ESCALATION_FIELD, cleanEscalation, parseEscalations, type Escalation } from "@/lib/escalations";

/** The project's current log, re-read from NetSuite; null when the project doesn't exist. */
async function readLog(projectId: number): Promise<Escalation[] | null> {
  const rows = await runSuiteQLAll<{ escalation_log: string | null }>(
    `SELECT ${ESCALATION_FIELD} AS escalation_log FROM job WHERE id = ?`, [projectId],
  );
  return rows.length === 0 ? null : parseEscalations(rows[0].escalation_log);
}

const parseId = (id: string) => {
  const n = parseInt(id);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const fail = (where: string, err: unknown) => {
  console.error(`[/api/projects/[id]/escalations ${where}]`, err);
  return NextResponse.json(
    { error: err instanceof Error ? err.message : "Unknown error" },
    { status: 500 },
  );
};

/**
 * POST /api/projects/[id]/escalations  { escalation }
 *
 * Adds an escalation (no `num`) or replaces the one with that `num`, then writes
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

    const body = (await req.json()) as { escalation?: unknown };
    const esc = cleanEscalation(body.escalation);
    if (!esc) return NextResponse.json({ error: "An escalation needs an issue." }, { status: 400 });
    if (!esc.date) esc.date = new Date().toISOString().slice(0, 10);

    const current = await readLog(projectId);
    if (!current) return NextResponse.json({ error: "Project not found" }, { status: 404 });

    let escalations: Escalation[];
    if (esc.num > 0) {
      if (!current.some(e => e.num === esc.num)) {
        return NextResponse.json({ error: `Escalation #${esc.num} no longer exists on this project.` }, { status: 409 });
      }
      escalations = current.map(e => (e.num === esc.num ? esc : e));
    } else {
      // Numbers are never reused, so #3 keeps meaning the same escalation.
      esc.num = current.reduce((m, e) => Math.max(m, e.num), 0) + 1;
      escalations = [...current, esc];
    }

    await patchRecord("job", projectId, { [ESCALATION_FIELD]: JSON.stringify(escalations) });
    console.log(`[/api/projects/${projectId}/escalations] escalation #${esc.num} saved by ${session.user.email}`);
    return NextResponse.json({ escalation: esc, escalations });
  } catch (err) {
    return fail("POST", err);
  }
}

/**
 * DELETE /api/projects/[id]/escalations  { num }
 *
 * Removes an entry logged by mistake, so it stops counting toward the project's
 * escalation total.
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
      return NextResponse.json({ error: "Invalid escalation number" }, { status: 400 });
    }

    const current = await readLog(projectId);
    if (!current) return NextResponse.json({ error: "Project not found" }, { status: 404 });

    const escalations = current.filter(e => e.num !== num);
    if (escalations.length !== current.length) {
      await patchRecord("job", projectId, { [ESCALATION_FIELD]: JSON.stringify(escalations) });
      console.log(`[/api/projects/${projectId}/escalations] escalation #${num} deleted by ${session.user.email}`);
    }
    return NextResponse.json({ escalations });
  } catch (err) {
    return fail("DELETE", err);
  }
}
