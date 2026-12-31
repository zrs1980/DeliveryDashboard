import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { fetchCaseEditOptions } from "@/lib/support-case-edit";

export const revalidate = 0;

/** GET /api/cases/options → { statuses, priorities, assignees, notes } for the Support Cases inline editors. */
export async function GET() {
  const session = await auth();
  if (!session?.user?.email) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  try {
    return NextResponse.json(await fetchCaseEditOptions());
  } catch (err) {
    console.error("[/api/cases/options]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
