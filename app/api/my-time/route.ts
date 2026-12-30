import { NextRequest, NextResponse } from "next/server";
import { requireMyTime } from "@/lib/my-time-access";
import {
  ISO_DATE, readMyEntries, parseInput, createEntry, updateEntry, removeEntry, linkEvent, unlinkEntry,
} from "@/lib/my-time";

export const revalidate = 0;
export const maxDuration = 60;

/**
 * The signed-in user's own NetSuite time entries (Delivery Time → Time Entries).
 *
 *   GET    ?from=YYYY-MM-DD&to=YYYY-MM-DD   → { entries }
 *   POST   { entries: MyTimeInput[] }        → { results: [{ ok, entry? , error? }] } in input order
 *   PATCH  { id, ...MyTimeInput }            → { entry }
 *   DELETE ?id=                               → { ok }
 *
 * The employee is always the signed-in user's (lib/my-time-access.ts); no
 * request field can name another one.
 */

const MAX_BATCH   = 60;
const CONCURRENCY = 3;   // NetSuite concurrency-limits REST writes (429)

const errText = (err: unknown) => (err instanceof Error ? err.message : "Unknown error");

export async function GET(req: NextRequest) {
  const me = await requireMyTime();
  if (me instanceof NextResponse) return me;

  const from = req.nextUrl.searchParams.get("from") ?? "";
  const to   = req.nextUrl.searchParams.get("to") ?? "";
  if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) {
    return NextResponse.json({ error: "from and to must be YYYY-MM-DD" }, { status: 400 });
  }
  try {
    const entries = await readMyEntries(me.employee.id, from, to);
    return NextResponse.json({ employee: { id: me.employee.id, name: me.employee.name }, entries });
  } catch (err) {
    console.error("[GET /api/my-time]", err);
    return NextResponse.json({ error: errText(err) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const me = await requireMyTime();
  if (me instanceof NextResponse) return me;

  const body = await req.json().catch(() => ({})) as { entries?: unknown };
  const raw = Array.isArray(body.entries) ? body.entries : [];
  if (raw.length === 0)        return NextResponse.json({ error: "No entries to save" }, { status: 400 });
  if (raw.length > MAX_BATCH)  return NextResponse.json({ error: `At most ${MAX_BATCH} entries per save` }, { status: 400 });

  const results: Array<{ ok: boolean; entry?: unknown; error?: string }> = new Array(raw.length);
  let next = 0;
  const worker = async () => {
    while (next < raw.length) {
      const i = next++;
      const { input, error } = parseInput(raw[i]);
      if (!input) { results[i] = { ok: false, error }; continue; }
      try {
        const entry = await createEntry(me.employee.id, input);
        await linkEvent(me.email, input, entry.id);
        results[i] = { ok: true, entry };
      } catch (err) {
        results[i] = { ok: false, error: errText(err) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, raw.length) }, worker));

  const saved = results.filter(r => r.ok).length;
  const firstError = results.find(r => !r.ok)?.error;
  console.log(`[POST /api/my-time] ${me.email} (employee ${me.employee.id}): saved ${saved}/${raw.length}` +
    (firstError ? ` — first failure: ${firstError}` : ""));
  return NextResponse.json({ results });
}

export async function PATCH(req: NextRequest) {
  const me = await requireMyTime();
  if (me instanceof NextResponse) return me;

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const id = Number(body.id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "id is required" }, { status: 400 });
  const { input, error } = parseInput(body);
  if (!input) return NextResponse.json({ error }, { status: 400 });

  try {
    const entry = await updateEntry(me.employee.id, id, input);
    console.log(`[PATCH /api/my-time] ${me.email}: updated ${id}`);
    return NextResponse.json({ entry });
  } catch (err) {
    return NextResponse.json({ error: errText(err) }, { status: 422 });
  }
}

export async function DELETE(req: NextRequest) {
  const me = await requireMyTime();
  if (me instanceof NextResponse) return me;

  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "id is required" }, { status: 400 });
  try {
    await removeEntry(me.employee.id, id);
    await unlinkEntry(me.email, id);
    console.log(`[DELETE /api/my-time] ${me.email}: deleted ${id}`);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: errText(err) }, { status: 422 });
  }
}
