import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { hasMyTime } from "@/lib/my-time-access";

export const revalidate = 0;

/** GET → { allowed } — whether to show Delivery Time's Time Entries subtab. Display only; every /api/my-time route re-checks. */
export async function GET() {
  const session = await auth();
  return NextResponse.json({ allowed: hasMyTime(session?.user?.email) });
}
