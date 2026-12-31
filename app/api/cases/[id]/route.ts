import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { CaseEditError, parseCaseEdit, updateCase } from "@/lib/support-case-edit";

/**
 * PATCH /api/cases/[id]  { statusId?, priorityId?, assignedId? (null = unassign) }
 *
 * Writes to the NetSuite supportcase through the integration user, so the case's
 * system notes show that user, not the person who clicked. The editor's email is
 * logged here for that reason.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  const email = session?.user?.email;
  if (!email) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { id } = await params;
  const caseId = Number(id);
  if (!Number.isInteger(caseId) || caseId <= 0) {
    return NextResponse.json({ error: "Invalid case id" }, { status: 400 });
  }

  let body: unknown;
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const input = parseCaseEdit(body);
  if (typeof input === "string") return NextResponse.json({ error: input }, { status: 400 });

  try {
    const updated = await updateCase(caseId, input);
    console.info(`[/api/cases/${caseId}] updated by ${email}`, input);
    return NextResponse.json({ case: updated });
  } catch (err) {
    const status = err instanceof CaseEditError ? err.status : 500;
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[/api/cases/${caseId}] update by ${email} failed`, err);
    return NextResponse.json({ error: message }, { status });
  }
}
