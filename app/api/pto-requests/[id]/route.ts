import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getGoogleCalendarClient } from "@/lib/google-tokens";
import { google } from "googleapis";
import { encodeHeader } from "@/lib/gmail-send";
import { PTO_APPROVER_EMAILS } from "@/lib/constants";
import { runSuiteQL } from "@/lib/netsuite";

function buildMime(from: string, to: string, subject: string, body: string): string {
  const nl = "\r\n";
  return [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset="UTF-8"`,
    "",
    body,
  ].join(nl);
}

/** Sends from the signed-in user's Gmail. Never throws; returns whether it was sent. */
async function sendEmail(userEmail: string, to: string, subject: string, body: string): Promise<boolean> {
  try {
    const oauth2 = await getGoogleCalendarClient(userEmail);
    if (!oauth2) return false;
    const gmail  = google.gmail({ version: "v1", auth: oauth2 });
    const raw    = Buffer.from(buildMime(userEmail, to, subject, body)).toString("base64url");
    await gmail.users.messages.send({ userId: "me", requestBody: { raw } });
    return true;
  } catch (err) {
    console.error(`[/api/pto-requests] email to ${to} failed`, err);
    return false;
  }
}

/**
 * The employee's supervisor's email, from the NetSuite employee record's
 * Supervisor field. Two plain queries rather than a self-join on `employee`,
 * which SuiteQL has refused elsewhere. Null when unset or unreadable.
 */
async function supervisorEmail(employeeEmail: string): Promise<string | null> {
  try {
    const e = employeeEmail.toLowerCase().replace(/'/g, "''");
    const [me] = await runSuiteQL<{ supervisor: string | null }>(
      `SELECT supervisor FROM employee WHERE LOWER(email) = '${e}'`,
    );
    const supId = parseInt(me?.supervisor ?? "");
    if (!Number.isFinite(supId)) return null;
    const [sup] = await runSuiteQL<{ email: string | null }>(`SELECT email FROM employee WHERE id = ${supId}`);
    return sup?.email?.trim().toLowerCase() || null;
  } catch (err) {
    console.error("[/api/pto-requests] supervisor lookup failed", err);
    return null;
  }
}

function fmtDate(s: string) {
  const d = new Date(s.length === 10 ? s + "T12:00:00" : s);
  return isNaN(d.getTime()) ? s : d.toLocaleDateString("en-AU", { day: "2-digit", month: "short", year: "numeric" });
}

// ─── PATCH /api/pto-requests/[id] — approve or reject ────────────────────────

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.email) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  if (!PTO_APPROVER_EMAILS.includes(session.user.email.toLowerCase())) {
    return NextResponse.json({ error: "Not authorised" }, { status: 403 });
  }

  const { id } = await params;
  const { status, reviewer_notes } = await req.json();

  if (status !== "approved" && status !== "rejected") {
    return NextResponse.json({ error: "status must be 'approved' or 'rejected'" }, { status: 400 });
  }

  const sb = getSupabaseAdmin();
  const { data, error } = await sb
    .from("pto_requests")
    .update({
      status,
      reviewer_notes: reviewer_notes || null,
      reviewed_at:    new Date().toISOString(),
      reviewed_by:    session.user.name ?? session.user.email,
    })
    .eq("id", id)
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Notify the employee
  const typeLabel   = data.type === "pto" ? "PTO" : "Sick Leave";
  const statusLabel = status === "approved" ? "Approved ✅" : "Rejected ❌";

  const emailBody = [
    `Your ${typeLabel} request has been ${status}.`,
    "",
    `Type:     ${typeLabel}`,
    `Dates:    ${fmtDate(data.start_date)} → ${fmtDate(data.end_date)}`,
    `Hours:    ${data.hours}h`,
    ...(reviewer_notes ? [`Notes:    ${reviewer_notes}`] : []),
    "",
    status === "approved"
      ? "Please remember to log this time in NetSuite once it occurs."
      : "Please reach out to Zabe if you have any questions.",
  ].join("\n");

  await sendEmail(
    session.user.email,
    data.employee_email,
    `Time Off Request ${statusLabel} — ${fmtDate(data.start_date)} to ${fmtDate(data.end_date)}`,
    emailBody,
  );

  return NextResponse.json({ request: data });
}

// ─── DELETE /api/pto-requests/[id] — the employee cancels their own request ───
//
// ⚠ A CANCEL IS A DELETE. pto_requests.status has a CHECK constraint allowing
// only pending/approved/rejected, and the Supabase project can't be altered by
// the current team, so there is no "cancelled" status to set. The row is
// removed and the cancellation email carries the request's details, so the
// record of it lives in the supervisor's inbox. An approve/reject link from
// the original email then lands on "not found — it may have been cancelled".
//
// Rejected requests can't be cancelled: there is nothing left to call off.
// Nor can leave that started before today.

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  const me = session?.user?.email?.toLowerCase();
  if (!me) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const { id } = await params;
  const sb = getSupabaseAdmin();

  const { data: request, error: readErr } = await sb.from("pto_requests").select("*").eq("id", id).maybeSingle();
  if (readErr) return NextResponse.json({ error: readErr.message }, { status: 500 });
  if (!request) return NextResponse.json({ error: "This request no longer exists." }, { status: 404 });
  if (String(request.employee_email).toLowerCase() !== me) {
    return NextResponse.json({ error: "You can only cancel your own requests." }, { status: 403 });
  }
  if (request.status === "rejected") {
    return NextResponse.json({ error: "A rejected request can't be cancelled." }, { status: 409 });
  }
  // Leave that started before today can't be cancelled. The browser applies
  // this against the user's local date; here the server's UTC date gets one
  // day of grace so someone behind UTC (the US) isn't refused a request that is
  // still today-or-later where they are.
  const cutoff = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  if (String(request.start_date).slice(0, 10) < cutoff) {
    return NextResponse.json({ error: "This leave has already started, so it can't be cancelled." }, { status: 409 });
  }

  const { error: delErr } = await sb.from("pto_requests").delete().eq("id", id);
  if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });
  console.log(`[/api/pto-requests/${id}] ${request.status} request cancelled by ${me}`);

  // The supervisor from NetSuite, plus the PTO approvers — they received the
  // original request with its approve/reject links and need to know it's off.
  const supervisor = await supervisorEmail(me);
  const recipients = [...new Set([supervisor, ...PTO_APPROVER_EMAILS].filter((e): e is string => !!e))]
    .filter(e => e !== me);

  const name      = request.employee_name || request.employee_email;
  const typeLabel = request.type === "pto" ? "PTO" : "Sick Leave";
  const wasLabel  = request.status === "approved" ? "Approved" : "Pending approval";
  const subject   = `Time Off Request Cancelled — ${name} — ${fmtDate(request.start_date)} to ${fmtDate(request.end_date)}`;
  const body = [
    `${name} has cancelled a time off request.`,
    "",
    `Type:       ${typeLabel}`,
    `Dates:      ${fmtDate(request.start_date)} → ${fmtDate(request.end_date)}`,
    `Hours:      ${request.hours}h`,
    `Reason:     ${request.reason || "Not provided"}`,
    `Submitted:  ${fmtDate(request.submitted_at)}`,
    `Status:     ${wasLabel} at the time of cancelling`,
    ...(request.reviewed_by ? [`Reviewed by: ${request.reviewed_by}`] : []),
    ...(request.reviewer_notes ? [`Notes:      ${request.reviewer_notes}`] : []),
    "",
    request.status === "approved"
      ? "This request had already been approved. If any of this time was logged in NetSuite, it should be removed."
      : "No action is needed — the request has been withdrawn and its approve/reject links no longer work.",
  ].join("\n");

  const sent: string[] = [];
  for (const to of recipients) {
    if (await sendEmail(me, to, subject, body)) sent.push(to);
  }
  const failed = recipients.filter(r => !sent.includes(r));

  return NextResponse.json({
    ok: true,
    notified: sent,
    warning: failed.length
      ? `The request was cancelled, but the email to ${failed.join(", ")} could not be sent from your Gmail. Please let them know directly.`
      : null,
  });
}
