import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { matchesAny, normaliseEmail, samePerson } from "@/lib/identity";
import { getStaffRoster, type StaffMember } from "@/lib/roster";

// ─── My Time (Delivery Time → Time Entries) — who may use it ─────────────────
//
// PILOT: one user. The subtab writes real timebill records into NetSuite, so it
// is rolled out by hand. Add an address here (and deploy) to open it to someone.
//
// Server-only, like lib/cs-permissions.ts: the client asks /api/my-time/access
// rather than importing this list, and EVERY /api/my-time route calls
// requireMyTime() — hiding the subtab is not the boundary.
//
// ⚠ OWN TIME ONLY. The NetSuite employee is resolved from the signed-in email on
// the server, never taken from the request. Reads filter on it; every update or
// delete re-reads the entry's employee from NetSuite first. Nothing in these
// routes accepts an employee id.

if (typeof window !== "undefined") {
  throw new Error("lib/my-time-access.ts is server-only and must not be imported by a client component.");
}

export const MY_TIME_EMAILS = [
  "rodrigo@cebasolutions.com",
];

export function hasMyTime(email: string | null | undefined): boolean {
  return !!email && matchesAny(email, MY_TIME_EMAILS);
}

export interface MyTimeSession {
  email:    string;
  employee: StaffMember;
}

/**
 * Signed in, on the pilot list, and matched to an active NetSuite employee.
 * Returns the session, or a NextResponse to return as-is.
 */
export async function requireMyTime(): Promise<MyTimeSession | NextResponse> {
  const session = await auth();
  const email = normaliseEmail(session?.user?.email);
  if (!email) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  if (!hasMyTime(email)) return NextResponse.json({ error: "Time Entries isn't enabled for your user" }, { status: 403 });

  const roster = await getStaffRoster();
  if (roster.fallback) {
    // The fallback roster has no emails, so nobody could be matched — and a
    // guessed employee id would write time onto someone else's record.
    return NextResponse.json({ error: "NetSuite employee list unavailable — try again shortly" }, { status: 503 });
  }
  const matches = roster.members.filter(m => !m.isInactive && samePerson(m.email, email));
  if (matches.length !== 1) {
    return NextResponse.json({
      error: matches.length === 0
        ? `No active NetSuite employee has the email ${email}`
        : `More than one active NetSuite employee matches ${email} — fix the duplicate in NetSuite`,
    }, { status: 409 });
  }
  return { email, employee: matches[0] };
}
