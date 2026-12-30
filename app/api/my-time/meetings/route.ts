import { NextRequest, NextResponse } from "next/server";
import { google, type calendar_v3 } from "googleapis";
import { requireMyTime } from "@/lib/my-time-access";
import { getGoogleCalendarClient } from "@/lib/google-tokens";
import { buildDomainMap } from "@/lib/customer-meetings";
import { runSuiteQL, runSuiteQLAll } from "@/lib/netsuite";
import { getSupabaseAdmin } from "@/lib/supabase";
import { isInternalEmail } from "@/lib/constants";
import { ISO_DATE } from "@/lib/my-time";
import type { MyTimeMeeting } from "@/lib/my-time-types";

export const revalidate = 0;
export const maxDuration = 60;

/**
 * GET /api/my-time/meetings?from=YYYY-MM-DD&to=YYYY-MM-DD → { meetings, warnings }
 *
 * The signed-in user's own Google Calendar meetings for the week, each with:
 *   - loggedEntryIds — NetSuite entries already made from it (no double logging)
 *   - suggestion     — project (+ task) to pre-fill:
 *       "series"  the project/task last used for this recurring meeting, else
 *       "domain"  the one active project of the customer whose email domain is
 *                 in the room (only when that is unambiguous)
 *
 * Skipped: all-day events, events you declined, out-of-office and
 * working-location blocks — none of them are time anyone worked.
 *
 * Each enrichment fails on its own: no Supabase tables → no "logged" marks or
 * series memory; no domain map → no domain suggestions. The meetings still list.
 */

const SKIP_TYPES = new Set(["outOfOffice", "workingLocation"]);

const domainOf = (email: string | null | undefined) => {
  const e = (email ?? "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  return at > 0 ? e.slice(at + 1) : null;
};

export async function GET(req: NextRequest) {
  const me = await requireMyTime();
  if (me instanceof NextResponse) return me;

  const from = req.nextUrl.searchParams.get("from") ?? "";
  const to   = req.nextUrl.searchParams.get("to") ?? "";
  if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) {
    return NextResponse.json({ error: "from and to must be YYYY-MM-DD" }, { status: 400 });
  }

  const authClient = await getGoogleCalendarClient(me.email);
  if (!authClient) {
    return NextResponse.json({ error: "Google Calendar isn't linked — sign out and sign in again." }, { status: 401 });
  }

  // Pad a day each side so time-zone edges don't drop a Monday-morning or
  // Friday-evening meeting; trimmed to [from, to] by the event's own date below.
  const timeMin = new Date(new Date(from + "T00:00:00Z").getTime() - 86_400_000).toISOString();
  const timeMax = new Date(new Date(to + "T00:00:00Z").getTime() + 2 * 86_400_000).toISOString();

  let items: calendar_v3.Schema$Event[] = [];
  try {
    const calendar = google.calendar({ version: "v3", auth: authClient });
    let pageToken: string | undefined;
    do {
      const res = await calendar.events.list({
        calendarId: "primary", timeMin, timeMax, singleEvents: true,
        orderBy: "startTime", maxResults: 250, pageToken,
      });
      items.push(...(res.data.items ?? []));
      pageToken = res.data.nextPageToken ?? undefined;
    } while (pageToken && items.length < 1000);
  } catch (err) {
    console.error("[my-time/meetings] calendar read failed:", err);
    return NextResponse.json({ error: `Google Calendar: ${err instanceof Error ? err.message : String(err)}` }, { status: 502 });
  }

  items = items.filter(e => {
    if (!e.id || !e.start?.dateTime || !e.end?.dateTime) return false;   // all-day
    if (e.status === "cancelled") return false;
    if (e.eventType && SKIP_TYPES.has(e.eventType)) return false;
    if (e.attendees?.some(a => a.self && a.responseStatus === "declined")) return false;
    const date = e.start.dateTime.slice(0, 10);   // the event's own local date
    return date >= from && date <= to;
  });

  const meetings: MyTimeMeeting[] = items.map(e => {
    const start = e.start!.dateTime!, end = e.end!.dateTime!;
    const external = (e.attendees ?? []).filter(a => !a.resource && a.email && !isInternalEmail(a.email));
    return {
      eventId:          e.id!,
      recurringEventId: e.recurringEventId ?? null,
      title:            (e.summary ?? "").trim() || "(no title)",
      start, end,
      date:             start.slice(0, 10),
      minutes:          Math.max(0, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000)),
      externalDomains:  [...new Set(external.map(a => domainOf(a.email)).filter((d): d is string => !!d))],
      attendeeCount:    (e.attendees ?? []).filter(a => !a.resource).length,
      loggedEntryIds:   [],
      suggestion:       null,
    };
  });

  const warnings: string[] = [];
  const db = getSupabaseAdmin();

  // ── Already logged ──
  if (meetings.length) {
    const { data, error } = await db.from("my_time_event_links")
      .select("event_id, timebill_id")
      .eq("user_email", me.email)
      .in("event_id", meetings.map(m => m.eventId));
    if (error) warnings.push("Couldn't check which meetings are already logged (run supabase/my-time-schema.sql).");
    for (const row of data ?? []) {
      meetings.find(m => m.eventId === row.event_id)?.loggedEntryIds.push(Number(row.timebill_id));
    }
  }

  // ── Series memory ──
  const seriesIds = [...new Set(meetings.map(m => m.recurringEventId).filter((s): s is string => !!s))];
  if (seriesIds.length) {
    const { data, error } = await db.from("my_time_series_defaults")
      .select("recurring_event_id, project_id, task_id")
      .eq("user_email", me.email)
      .in("recurring_event_id", seriesIds);
    if (error && !warnings.length) warnings.push("Couldn't read remembered projects for recurring meetings.");
    const bySeries = new Map((data ?? []).map(r => [r.recurring_event_id as string, r]));
    for (const m of meetings) {
      const d = m.recurringEventId ? bySeries.get(m.recurringEventId) : undefined;
      if (d) m.suggestion = { projectId: Number(d.project_id), taskId: d.task_id ? Number(d.task_id) : null, source: "series" };
    }
  }

  // ── Customer domain ──
  const needDomain = meetings.filter(m => !m.suggestion && m.externalDomains.length);
  if (needDomain.length) {
    try {
      const [domainMap, jobs, recent] = await Promise.all([
        buildDomainMap(),
        runSuiteQLAll<{ id: string; customer: string | null }>(
          `SELECT id, customer FROM job WHERE entitystatus = 2 AND isinactive = 'F'`),
        runSuiteQL<{ project_id: string }>(`
          SELECT DISTINCT tb.customer AS project_id FROM timebill tb
          WHERE tb.employee = ? AND tb.timetype = 'A' AND tb.trandate >= SYSDATE - 90
        `, [me.employee.id]).catch(() => [] as Array<{ project_id: string }>),
      ]);
      const recentIds = new Set(recent.map(r => r.project_id));
      const byCustomer = new Map<string, string[]>();
      for (const j of jobs) if (j.customer) byCustomer.set(j.customer, [...(byCustomer.get(j.customer) ?? []), j.id]);

      for (const m of needDomain) {
        const customers = new Set(m.externalDomains.map(d => domainMap.get(d)).filter((c): c is string => !!c));
        let candidates = [...customers].flatMap(c => byCustomer.get(c) ?? []);
        const mine = candidates.filter(id => recentIds.has(id));
        if (mine.length) candidates = mine;
        // Only an unambiguous match is suggested; a wrong pre-fill is worse than none.
        if (candidates.length === 1) m.suggestion = { projectId: Number(candidates[0]), taskId: null, source: "domain" };
      }
    } catch (err) {
      console.error("[my-time/meetings] domain suggestions failed:", err);
      warnings.push("Couldn't suggest projects from attendee domains.");
    }
  }

  return NextResponse.json({ meetings, warnings });
}
