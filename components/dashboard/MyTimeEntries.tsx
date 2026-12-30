"use client";
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { C } from "@/lib/constants";
import { mondayOf, toISODate } from "@/lib/status-report";
import type { MyTimeEntry, MyTimeMeeting, MyTimeProject, MyTimeTask } from "@/lib/my-time-types";

// ─── Delivery Time → Time Entries ────────────────────────────────────────────
//
// The signed-in user's own week: Google Calendar meetings on the left, their
// NetSuite time on the right. New rows are drafts (kept in localStorage per
// week, so a reload loses nothing) until "Save to NetSuite" creates them.
// Saved rows come straight from NetSuite and can be edited or deleted until
// they are approved.

interface Draft {
  key:         string;
  /** Set when this draft edits a saved NetSuite entry rather than creating one. */
  entryId?:    number;
  date:        string;
  projectText: string;
  projectId:   number | null;
  taskId:      number | null;
  hours:       string;
  memo:        string;
  isBillable:  boolean;
  calendarEventId?:  string | null;
  recurringEventId?: string | null;
  error?:      string;
}

const DAY_TARGET  = 8;
const WEEK_TARGET = 40;

const fmtH = (n: number) => (Math.round(n * 100) / 100).toString() + "h";
const addDays = (iso: string, n: number) => {
  const d = new Date(iso + "T00:00:00");
  d.setDate(d.getDate() + n);
  return toISODate(d);
};
const dayLabel = (iso: string) =>
  new Date(iso + "T00:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const timeLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const newKey = () => Math.random().toString(36).slice(2);

/** "1.5", "1,5", "1:30", "90m" → hours. NaN when unreadable. */
function parseHours(s: string): number {
  const t = s.trim().toLowerCase().replace(",", ".");
  if (!t) return NaN;
  const hm = t.match(/^(\d+):(\d{1,2})$/);
  if (hm) return Number(hm[1]) + Number(hm[2]) / 60;
  const m = t.match(/^(\d+(?:\.\d+)?)\s*m$/);
  if (m) return Number(m[1]) / 60;
  return Number(t.replace(/h$/, ""));
}
/** Meeting minutes → hours, rounded to the nearest quarter (min 0.25). */
const quarterHours = (min: number) => Math.max(0.25, Math.round(min / 15) / 4);

function draftError(d: Draft): string | null {
  if (!d.projectId) return "Pick a project";
  if (!d.taskId)    return "Pick a project task";
  const h = parseHours(d.hours);
  if (!(h > 0) || h > 24) return "Hours must be between 0 and 24";
  if (!d.memo.trim()) return "Add a description";
  return null;
}

const toPayload = (d: Draft) => ({
  date: d.date, projectId: d.projectId, taskId: d.taskId,
  hours: Math.round(parseHours(d.hours) * 100) / 100,
  memo: d.memo.trim(), isBillable: d.isBillable,
  calendarEventId: d.calendarEventId ?? null, recurringEventId: d.recurringEventId ?? null,
});

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const input: React.CSSProperties = {
  border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 7px", fontSize: 12,
  fontFamily: C.font, color: C.text, background: C.surface, minWidth: 0,
};
const btn = (kind: "primary" | "ghost" | "danger" = "ghost"): React.CSSProperties => ({
  border: `1px solid ${kind === "primary" ? C.blue : kind === "danger" ? C.redBd : C.border}`,
  background: kind === "primary" ? C.blue : C.surface,
  color: kind === "primary" ? "#fff" : kind === "danger" ? C.red : C.textMid,
  borderRadius: 6, padding: "5px 10px", fontSize: 12, fontWeight: 600, cursor: "pointer",
  fontFamily: C.font, whiteSpace: "nowrap",
});

// ─── Component ────────────────────────────────────────────────────────────────

export function MyTimeEntries() {
  const [weekStart, setWeekStart] = useState(() => toISODate(mondayOf(new Date())));
  const weekEnd = addDays(weekStart, 6);
  const draftKey = `myTime.drafts.${weekStart}`;

  const [employeeName, setEmployeeName] = useState("");
  const [entries, setEntries]   = useState<MyTimeEntry[]>([]);
  const [meetings, setMeetings] = useState<MyTimeMeeting[]>([]);
  const [projects, setProjects] = useState<MyTimeProject[]>([]);
  const [tasks, setTasks]       = useState<Record<number, MyTimeTask[] | "loading" | string>>({});
  const [drafts, setDrafts]     = useState<Draft[]>([]);
  const [loadingEntries, setLoadingEntries]   = useState(true);
  const [loadingMeetings, setLoadingMeetings] = useState(true);
  const [entriesError, setEntriesError]   = useState<string | null>(null);
  const [meetingsError, setMeetingsError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [saving, setSaving]     = useState(false);
  const [notice, setNotice]     = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const loadedKey = useRef<string | null>(null);

  const projectById = useMemo(() => new Map(projects.map(p => [p.id, p])), [projects]);
  const projectByName = useMemo(() => new Map(projects.map(p => [p.name.toLowerCase(), p])), [projects]);

  // ── Loading ──
  const loadEntries = useCallback(async () => {
    setLoadingEntries(true); setEntriesError(null);
    try {
      const r = await getJson<{ employee: { name: string }; entries: MyTimeEntry[] }>(
        `/api/my-time?from=${weekStart}&to=${weekEnd}`);
      setEntries(r.entries); setEmployeeName(r.employee.name);
    } catch (e) { setEntriesError(e instanceof Error ? e.message : String(e)); }
    finally { setLoadingEntries(false); }
  }, [weekStart, weekEnd]);

  const loadMeetings = useCallback(async () => {
    setLoadingMeetings(true); setMeetingsError(null);
    try {
      const r = await getJson<{ meetings: MyTimeMeeting[]; warnings: string[] }>(
        `/api/my-time/meetings?from=${weekStart}&to=${weekEnd}`);
      setMeetings(r.meetings); setWarnings(r.warnings ?? []);
    } catch (e) { setMeetingsError(e instanceof Error ? e.message : String(e)); }
    finally { setLoadingMeetings(false); }
  }, [weekStart, weekEnd]);

  useEffect(() => { loadEntries(); loadMeetings(); }, [loadEntries, loadMeetings]);

  useEffect(() => {
    getJson<{ projects: MyTimeProject[] }>("/api/my-time/options")
      .then(r => setProjects(r.projects))
      .catch(e => setNotice({ tone: "err", text: `Projects didn't load: ${e.message}` }));
  }, []);

  const requestedTasks = useRef(new Set<number>());
  const ensureTasks = useCallback((projectId: number | null) => {
    if (!projectId || requestedTasks.current.has(projectId)) return;
    requestedTasks.current.add(projectId);
    setTasks(p => ({ ...p, [projectId]: "loading" }));
    getJson<{ tasks: MyTimeTask[] }>(`/api/my-time/options?projectId=${projectId}`)
      .then(r => setTasks(p => ({ ...p, [projectId]: r.tasks })))
      .catch(e => {
        requestedTasks.current.delete(projectId);   // let the next render retry
        setTasks(p => ({ ...p, [projectId]: `Tasks didn't load: ${e.message}` }));
      });
  }, []);

  // A draft made before the project list arrived has an id but no label yet.
  useEffect(() => {
    if (!projects.length) return;
    setDrafts(ds => ds.some(d => d.projectId && !d.projectText)
      ? ds.map(d => {
          if (!d.projectId || d.projectText) return d;
          const p = projectById.get(d.projectId);
          return p ? { ...d, projectText: p.name, isBillable: d.calendarEventId ? p.billable : d.isBillable } : d;
        })
      : ds);
  }, [projects, projectById]);

  // ── Drafts: per-week localStorage ──
  useEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      setDrafts(raw ? (JSON.parse(raw) as Draft[]).filter(d => !d.entryId) : []);
    } catch { setDrafts([]); }
    loadedKey.current = draftKey;
  }, [draftKey]);

  useEffect(() => {
    if (loadedKey.current !== draftKey) return;   // don't write last week's drafts into this week
    const fresh = drafts.filter(d => !d.entryId);
    if (fresh.length) localStorage.setItem(draftKey, JSON.stringify(fresh));
    else localStorage.removeItem(draftKey);
  }, [drafts, draftKey]);

  useEffect(() => { drafts.forEach(d => ensureTasks(d.projectId)); }, [drafts, ensureTasks]);

  const patchDraft = (key: string, patch: Partial<Draft>) =>
    setDrafts(ds => ds.map(d => (d.key === key ? { ...d, ...patch, error: undefined } : d)));
  const removeDraft = (key: string) => setDrafts(ds => ds.filter(d => d.key !== key));

  const setProjectText = (d: Draft, text: string) => {
    const p = projectByName.get(text.trim().toLowerCase());
    patchDraft(d.key, {
      projectText: text,
      projectId: p?.id ?? null,
      taskId: p && p.id === d.projectId ? d.taskId : null,
      isBillable: p ? p.billable : d.isBillable,
    });
  };

  const blankDraft = (date: string, from?: Partial<Draft>): Draft => {
    const p = from?.projectId ? projectById.get(from.projectId) : undefined;
    return {
      key: newKey(), date, projectText: p?.name ?? "", projectId: p?.id ?? null,
      taskId: from?.taskId ?? null, hours: from?.hours ?? "", memo: from?.memo ?? "",
      isBillable: from?.isBillable ?? p?.billable ?? false,
      calendarEventId: from?.calendarEventId ?? null, recurringEventId: from?.recurringEventId ?? null,
    };
  };

  // ── Meetings → drafts ──
  const savedIds = useMemo(() => new Set(entries.map(e => e.id)), [entries]);
  const meetingState = (m: MyTimeMeeting): "logged" | "drafted" | "open" =>
    m.loggedEntryIds.some(id => savedIds.has(id)) ? "logged"
      : drafts.some(d => d.calendarEventId === m.eventId) ? "drafted" : "open";

  const draftFromMeeting = (m: MyTimeMeeting): Draft => blankDraft(m.date, {
    projectId: m.suggestion?.projectId ?? null,
    taskId: m.suggestion?.taskId ?? null,
    hours: String(quarterHours(m.minutes)),
    memo: m.title,
    calendarEventId: m.eventId,
    recurringEventId: m.recurringEventId,
  });

  const addMeeting = (m: MyTimeMeeting) => setDrafts(ds => [...ds, draftFromMeeting(m)]);
  const addAllMeetings = () =>
    setDrafts(ds => [...ds, ...meetings.filter(m => meetingState(m) === "open").map(draftFromMeeting)]);

  // ── Copy last week ──
  const copyLastWeek = async () => {
    try {
      const prev = addDays(weekStart, -7);
      const r = await getJson<{ entries: MyTimeEntry[] }>(`/api/my-time?from=${prev}&to=${addDays(prev, 6)}`);
      if (!r.entries.length) { setNotice({ tone: "err", text: "Last week has no entries to copy." }); return; }
      setDrafts(ds => [...ds, ...r.entries.map(e => blankDraft(addDays(e.date, 7), {
        projectId: e.projectId, taskId: e.taskId, hours: String(e.hours), memo: e.memo, isBillable: e.isBillable,
      }))]);
      setNotice({ tone: "ok", text: `Copied ${r.entries.length} entries from last week as drafts — review, then save.` });
    } catch (e) { setNotice({ tone: "err", text: e instanceof Error ? e.message : String(e) }); }
  };

  // ── Save new drafts ──
  const newDrafts = drafts.filter(d => !d.entryId);
  const saveAll = async () => {
    const checked = newDrafts.map(d => ({ d, err: draftError(d) }));
    const bad = checked.filter(c => c.err);
    if (bad.length) {
      setDrafts(ds => ds.map(d => { const b = bad.find(x => x.d.key === d.key); return b ? { ...d, error: b.err! } : d; }));
      setNotice({ tone: "err", text: `${bad.length} draft${bad.length > 1 ? "s need" : " needs"} fixing before saving.` });
      return;
    }
    if (!newDrafts.length) return;
    setSaving(true); setNotice(null);
    try {
      const r = await getJson<{ results: Array<{ ok: boolean; error?: string }> }>("/api/my-time", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: newDrafts.map(toPayload) }),
      });
      const failed = new Map<string, string>();
      r.results.forEach((res, i) => { if (!res.ok) failed.set(newDrafts[i].key, res.error ?? "Failed"); });
      const okCount = newDrafts.length - failed.size;
      setDrafts(ds => ds.filter(d => d.entryId || failed.has(d.key)).map(d => (failed.has(d.key) ? { ...d, error: failed.get(d.key) } : d)));
      setNotice(failed.size
        ? { tone: "err", text: `Saved ${okCount} of ${newDrafts.length}. The rest show their NetSuite error.` }
        : { tone: "ok", text: `Saved ${okCount} entr${okCount === 1 ? "y" : "ies"} to NetSuite.` });
      await Promise.all([loadEntries(), loadMeetings()]);
    } catch (e) {
      setNotice({ tone: "err", text: e instanceof Error ? e.message : String(e) });
    } finally { setSaving(false); }
  };

  // ── Edit / delete saved entries ──
  const startEdit = (e: MyTimeEntry) => {
    if (drafts.some(d => d.entryId === e.id)) return;
    setDrafts(ds => [...ds, {
      ...blankDraft(e.date, { projectId: e.projectId, taskId: e.taskId, hours: String(e.hours), memo: e.memo, isBillable: e.isBillable }),
      entryId: e.id,
      projectText: projectById.get(e.projectId)?.name ?? e.projectName,
    }]);
  };

  const saveEdit = async (d: Draft) => {
    const err = draftError(d);
    if (err) { setDrafts(ds => ds.map(x => (x.key === d.key ? { ...x, error: err } : x))); return; }
    setSaving(true);
    try {
      await getJson("/api/my-time", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: d.entryId, ...toPayload(d) }),
      });
      removeDraft(d.key);
      setNotice({ tone: "ok", text: "Entry updated in NetSuite." });
      await loadEntries();
    } catch (e) {
      setDrafts(ds => ds.map(x => (x.key === d.key ? { ...x, error: e instanceof Error ? e.message : String(e) } : x)));
    } finally { setSaving(false); }
  };

  const deleteEntry = async (e: MyTimeEntry) => {
    if (!confirm(`Delete ${fmtH(e.hours)} on ${dayLabel(e.date)} (${e.projectName}) from NetSuite?`)) return;
    setSaving(true);
    try {
      await getJson(`/api/my-time?id=${e.id}`, { method: "DELETE" });
      setNotice({ tone: "ok", text: "Entry deleted from NetSuite." });
      await Promise.all([loadEntries(), loadMeetings()]);
    } catch (err) { setNotice({ tone: "err", text: err instanceof Error ? err.message : String(err) }); }
    finally { setSaving(false); }
  };

  // ── Totals ──
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const savedByDay = (day: string) => entries.filter(e => e.date === day).reduce((s, e) => s + e.hours, 0);
  const draftByDay = (day: string) =>
    newDrafts.filter(d => d.date === day).reduce((s, d) => s + (parseHours(d.hours) || 0), 0);
  const weekSaved = entries.reduce((s, e) => s + e.hours, 0);
  const weekDraft = newDrafts.reduce((s, d) => s + (parseHours(d.hours) || 0), 0);
  const visibleDays = days.filter((d, i) => i < 5
    || entries.some(e => e.date === d) || drafts.some(x => x.date === d) || meetings.some(m => m.date === d));

  // Ctrl/Cmd+Enter saves all drafts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !saving) { e.preventDefault(); saveAll(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const thisWeek = toISODate(mondayOf(new Date()));

  // ─── Render ─────────────────────────────────────────────────────────────────

  return (
    <div style={{ fontFamily: C.font, color: C.text }}>
      <datalist id="my-time-projects">
        {projects.map(p => <option key={p.id} value={p.name}>{p.recent ? "Recent" : ""}</option>)}
      </datalist>

      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
        <button style={btn()} onClick={() => setWeekStart(w => addDays(w, -7))} aria-label="Previous week">‹</button>
        <div style={{ fontWeight: 700, fontSize: 15, minWidth: 200, textAlign: "center" }}>
          {dayLabel(weekStart)} – {dayLabel(weekEnd)}
        </div>
        <button style={btn()} onClick={() => setWeekStart(w => addDays(w, 7))} aria-label="Next week">›</button>
        {weekStart !== thisWeek && <button style={btn()} onClick={() => setWeekStart(thisWeek)}>This week</button>}
        <button style={btn()} onClick={() => { loadEntries(); loadMeetings(); }}>↻ Refresh</button>
        <div style={{ flex: 1 }} />
        {employeeName && <span style={{ fontSize: 12, color: C.textSub }}>Logging as <b style={{ color: C.textMid }}>{employeeName}</b></span>}
        <span style={{ fontFamily: C.mono, fontSize: 13, fontWeight: 600 }}>
          {fmtH(weekSaved)}{weekDraft > 0 && <span style={{ color: C.blue }}> +{fmtH(weekDraft)}</span>}
          <span style={{ color: C.textSub }}> / {WEEK_TARGET}h</span>
        </span>
      </div>

      {/* Day totals */}
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${visibleDays.length}, 1fr)`, gap: 6, marginBottom: 14 }}>
        {visibleDays.map(d => {
          const s = savedByDay(d), dr = draftByDay(d);
          return (
            <div key={d} style={{ background: C.alt, border: `1px solid ${C.border}`, borderRadius: 8, padding: "6px 10px" }}>
              <div style={{ fontSize: 11, color: C.textSub, fontWeight: 600 }}>{dayLabel(d)}</div>
              <div style={{ fontFamily: C.mono, fontSize: 13 }}>
                {fmtH(s)}{dr > 0 && <span style={{ color: C.blue }}> +{fmtH(dr)}</span>}
                <span style={{ color: C.textSub }}> / {DAY_TARGET}h</span>
              </div>
            </div>
          );
        })}
      </div>

      {notice && (
        <div style={{
          marginBottom: 12, padding: "8px 12px", borderRadius: 8, fontSize: 12,
          background: notice.tone === "ok" ? C.blueBg : C.redBg,
          border: `1px solid ${notice.tone === "ok" ? C.blueBd : C.redBd}`,
          color: notice.tone === "ok" ? C.blue : C.red, display: "flex", justifyContent: "space-between",
        }}>
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} style={{ border: 0, background: "none", cursor: "pointer", color: "inherit" }}>✕</button>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(280px, 340px) 1fr", gap: 16, alignItems: "start" }}>
        {/* Meetings */}
        <div style={{ border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
          <div style={{ padding: "10px 12px", background: C.alt, borderBottom: `1px solid ${C.border}`, display: "flex", alignItems: "center", gap: 8 }}>
            <b style={{ fontSize: 13 }}>📅 My meetings</b>
            <div style={{ flex: 1 }} />
            {meetings.some(m => meetingState(m) === "open") && (
              <button style={btn()} onClick={addAllMeetings} title="Add every meeting not yet logged as a draft">+ Add all</button>
            )}
          </div>
          <div style={{ maxHeight: 640, overflowY: "auto" }}>
            {loadingMeetings && <div style={{ padding: 14, fontSize: 12, color: C.textSub }}>Loading calendar…</div>}
            {meetingsError && <div style={{ padding: 14, fontSize: 12, color: C.red }}>{meetingsError}</div>}
            {!loadingMeetings && !meetingsError && meetings.length === 0 && (
              <div style={{ padding: 14, fontSize: 12, color: C.textSub }}>No meetings this week.</div>
            )}
            {warnings.map(w => <div key={w} style={{ padding: "6px 12px", fontSize: 11, color: C.orange, background: C.orangeBg }}>{w}</div>)}
            {!loadingMeetings && visibleDays.map(day => {
              const ms = meetings.filter(m => m.date === day);
              if (!ms.length) return null;
              return (
                <div key={day}>
                  <div style={{ padding: "6px 12px", fontSize: 11, fontWeight: 700, color: C.textSub, background: C.surface, borderBottom: `1px solid ${C.border}` }}>
                    {dayLabel(day)}
                  </div>
                  {ms.map(m => {
                    const st = meetingState(m);
                    const sp = m.suggestion ? projectById.get(m.suggestion.projectId) : undefined;
                    return (
                      <div key={m.eventId} style={{ padding: "8px 12px", borderBottom: `1px solid ${C.border}`, opacity: st === "logged" ? 0.55 : 1 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={m.title}>{m.title}</div>
                            <div style={{ fontSize: 11, color: C.textSub, fontFamily: C.mono }}>
                              {timeLabel(m.start)}–{timeLabel(m.end)} · {fmtH(quarterHours(m.minutes))}
                            </div>
                            {m.externalDomains.length > 0 && (
                              <div style={{ fontSize: 11, color: C.textMid }}>{m.externalDomains.join(", ")}</div>
                            )}
                            {sp && st === "open" && (
                              <div style={{ fontSize: 11, color: C.purple }} title={m.suggestion!.source === "series" ? "Used for this recurring meeting before" : "From attendee email domains"}>
                                → {sp.name}{m.suggestion!.source === "series" ? " ↻" : ""}
                              </div>
                            )}
                          </div>
                          {st === "logged"  && <span style={{ fontSize: 11, color: C.textSub, whiteSpace: "nowrap" }}>✓ Logged</span>}
                          {st === "drafted" && <span style={{ fontSize: 11, color: C.blue, whiteSpace: "nowrap" }}>Added</span>}
                          {st === "open"    && <button style={btn()} onClick={() => addMeeting(m)}>+ Log</button>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>

        {/* Entries */}
        <div style={{ border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
          <div style={{ padding: "10px 12px", background: C.alt, borderBottom: `1px solid ${C.border}`, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <b style={{ fontSize: 13 }}>⏱ My time</b>
            <div style={{ flex: 1 }} />
            <button style={btn()} onClick={copyLastWeek}>⧉ Copy last week</button>
            <button style={{ ...btn("primary"), opacity: saving || !newDrafts.length ? 0.5 : 1 }}
              disabled={saving || !newDrafts.length} onClick={saveAll} title="Ctrl+Enter">
              {saving ? "Saving…" : `Save ${newDrafts.length || ""} to NetSuite`}
            </button>
          </div>

          {entriesError && <div style={{ padding: 14, fontSize: 12, color: C.red }}>{entriesError}</div>}
          {loadingEntries && !entries.length && <div style={{ padding: 14, fontSize: 12, color: C.textSub }}>Loading your time from NetSuite…</div>}

          {visibleDays.map(day => {
            const saved = entries.filter(e => e.date === day);
            const ds = newDrafts.filter(d => d.date === day);
            return (
              <div key={day} style={{ borderBottom: `1px solid ${C.border}` }}>
                <div style={{ display: "flex", alignItems: "center", padding: "6px 12px", background: C.surface }}>
                  <span style={{ fontSize: 12, fontWeight: 700 }}>{dayLabel(day)}</span>
                  <span style={{ fontSize: 11, color: C.textSub, fontFamily: C.mono, marginLeft: 8 }}>{fmtH(savedByDay(day) + draftByDay(day))}</span>
                  <div style={{ flex: 1 }} />
                  <button style={{ ...btn(), padding: "2px 8px" }} onClick={() => setDrafts(x => [...x, blankDraft(day)])}>+ Add</button>
                </div>

                {saved.map(e => {
                  const editing = drafts.find(d => d.entryId === e.id);
                  if (editing) return (
                    <DraftRow key={e.id} d={editing} tasks={tasks} onChange={patchDraft} onProject={setProjectText}
                      actions={<>
                        <button style={btn("primary")} disabled={saving} onClick={() => saveEdit(editing)}>Update</button>
                        <button style={btn()} onClick={() => removeDraft(editing.key)}>Cancel</button>
                      </>} />
                  );
                  return (
                    <div key={e.id} style={{ display: "grid", gridTemplateColumns: "minmax(0,2fr) minmax(0,2fr) 56px minmax(0,3fr) auto", gap: 8, padding: "6px 12px", fontSize: 12, alignItems: "center", background: C.alt }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={e.projectName}>{e.projectName}</span>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: C.textMid }} title={e.taskName ?? ""}>{e.taskName ?? "—"}</span>
                      <span style={{ fontFamily: C.mono, textAlign: "right" }}>{fmtH(e.hours)}</span>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: C.textMid }} title={e.memo}>
                        {e.isBillable && <span style={{ color: C.purple, fontWeight: 700 }} title="Billable">$ </span>}{e.memo}
                      </span>
                      <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <span style={{ fontSize: 10, color: C.textSub, border: `1px solid ${C.border}`, borderRadius: 10, padding: "1px 7px", whiteSpace: "nowrap" }}>
                          {e.approvalStatus}
                        </span>
                        {!e.locked && <>
                          <button style={{ ...btn(), padding: "2px 7px" }} onClick={() => startEdit(e)} title="Edit">✎</button>
                          <button style={{ ...btn("danger"), padding: "2px 7px" }} onClick={() => deleteEntry(e)} title="Delete">🗑</button>
                        </>}
                      </span>
                    </div>
                  );
                })}

                {ds.map(d => (
                  <DraftRow key={d.key} d={d} tasks={tasks} onChange={patchDraft} onProject={setProjectText}
                    actions={<button style={{ ...btn(), padding: "2px 7px" }} onClick={() => removeDraft(d.key)} title="Remove draft">✕</button>} />
                ))}

                {!saved.length && !ds.length && (
                  <div style={{ padding: "4px 12px 8px", fontSize: 11, color: C.textSub }}>No time.</div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ─── One editable row ─────────────────────────────────────────────────────────

function DraftRow({ d, tasks, onChange, onProject, actions }: {
  d: Draft;
  tasks: Record<number, MyTimeTask[] | "loading" | string>;
  onChange: (key: string, patch: Partial<Draft>) => void;
  onProject: (d: Draft, text: string) => void;
  actions: React.ReactNode;
}) {
  const t = d.projectId ? tasks[d.projectId] : undefined;
  return (
    <div style={{ padding: "6px 12px", background: d.error ? C.redBg : C.blueBg }}>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,2fr) minmax(0,2fr) 56px minmax(0,3fr) auto auto", gap: 8, alignItems: "center" }}>
        <input list="my-time-projects" placeholder="Project…" value={d.projectText} style={input}
          onChange={e => onProject(d, e.target.value)} autoFocus={!d.projectText} />
        <select value={d.taskId ?? ""} style={input} disabled={!d.projectId || !Array.isArray(t)}
          onChange={e => onChange(d.key, { taskId: e.target.value ? Number(e.target.value) : null })}>
          <option value="">{!d.projectId ? "Task…" : t === "loading" ? "Loading…" : typeof t === "string" ? "Error" : "Task…"}</option>
          {Array.isArray(t) && t.map(x => <option key={x.id} value={x.id}>{x.title}</option>)}
        </select>
        <input placeholder="h" value={d.hours} style={{ ...input, fontFamily: C.mono, textAlign: "right" }}
          onChange={e => onChange(d.key, { hours: e.target.value })} title="1.5, 1:30 or 90m" />
        <input placeholder="Description" value={d.memo} style={input} onChange={e => onChange(d.key, { memo: e.target.value })} />
        <label style={{ fontSize: 11, color: C.textMid, display: "flex", alignItems: "center", gap: 3, whiteSpace: "nowrap" }}>
          <input type="checkbox" checked={d.isBillable} onChange={e => onChange(d.key, { isBillable: e.target.checked })} /> Billable
        </label>
        <span style={{ display: "flex", gap: 6 }}>{actions}</span>
      </div>
      {(d.error || typeof t === "string" && t !== "loading") && (
        <div style={{ fontSize: 11, color: C.red, marginTop: 4 }}>{d.error ?? (t as string)}</div>
      )}
      {Array.isArray(t) && t.length === 0 && (
        <div style={{ fontSize: 11, color: C.orange, marginTop: 4 }}>This project has no tasks to log time on — add one in NetSuite first.</div>
      )}
    </div>
  );
}
