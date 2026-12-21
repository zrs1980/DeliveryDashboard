"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { C } from "@/lib/constants";
import { useStaff } from "@/lib/use-staff";
import { customerLabel, useCustomers } from "@/lib/use-customers";
import {
  DEFAULT_PRIORITY, IDEA_PRIORITIES, IDEA_STATUSES, JIRA_STATUS, REJECTED_STATUS,
  type IdeaPriority, type IdeaStatus, type IntakeIdea,
} from "@/lib/intake-ideas";

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** "2026-12-03" → "3 Dec 2026", parsed as a local date. */
const fmtDay = (iso: string) => {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
};

const blankIdea = (submittedBy: string): IntakeIdea => ({
  id: 0, date: todayIso(), customerId: null, customerName: "", submittedBy,
  name: "", userStory: "", dod: "", priority: DEFAULT_PRIORITY,
  status: IDEA_STATUSES[0], jiraLink: "", rejection: "",
});

// Not RAG: these are workflow steps, not health.
const STATUS_CHIP: Record<IdeaStatus, { color: string; bg: string; bd: string }> = {
  "To Review":                         { color: C.blue,    bg: C.blueBg,   bd: C.blueBd },
  "In Review":                         { color: C.purple,  bg: C.purpleBg, bd: C.purpleBd },
  "Approved to include in Jira board": { color: C.orange,  bg: C.orangeBg, bd: C.orangeBd },
  "Added in Jira Board":               { color: C.teal,    bg: C.tealBg,   bd: C.tealBd },
  "Rejected":                          { color: C.textMid, bg: C.alt,      bd: C.mid },
};

/** Only http(s) links are rendered as links; anything else shows as text. */
const safeHref = (u: string) => (/^https?:\/\//i.test(u) ? u : null);

// Not RAG: priority is a ranking, not health.
const PRIORITY_CHIP: Record<IdeaPriority, { color: string; bg: string; bd: string }> = {
  High:   { color: C.purple,  bg: C.purpleBg, bd: C.purpleBd },
  Medium: { color: C.blue,    bg: C.blueBg,   bd: C.blueBd },
  Low:    { color: C.textMid, bg: C.alt,      bd: C.mid },
};
const PRIORITY_RANK: Record<IdeaPriority, number> = { High: 0, Medium: 1, Low: 2 };

const INTERNAL = "Delivery team (internal)";

const label: React.CSSProperties = {
  fontSize: 10, fontWeight: 700, color: C.textSub, textTransform: "uppercase",
  letterSpacing: "0.05em", marginBottom: 3, display: "block",
};
const hint: React.CSSProperties = { fontSize: 11, color: C.textSub, marginBottom: 4, lineHeight: 1.4 };
const input: React.CSSProperties = {
  width: "100%", boxSizing: "border-box", fontSize: 12.5, fontFamily: C.font, color: C.text,
  padding: "6px 8px", border: `1px solid ${C.border}`, borderRadius: 5, background: C.surface,
};
const inputOff: React.CSSProperties = { ...input, background: C.alt, color: C.textSub, cursor: "not-allowed" };
const th: React.CSSProperties = {
  padding: "8px 10px", textAlign: "left", fontSize: 10, fontWeight: 700, color: C.textSub,
  textTransform: "uppercase", letterSpacing: "0.05em", borderBottom: `1px solid ${C.border}`,
  whiteSpace: "nowrap", background: C.alt,
};
const td: React.CSSProperties = {
  padding: "8px 10px", fontSize: 12, color: C.text, borderBottom: `1px solid ${C.border}`, verticalAlign: "top",
};
const wrap: React.CSSProperties = { whiteSpace: "pre-wrap", wordBreak: "break-word" };
/** Long text in the table is cut to a few lines; the full text is in the form. */
const clamp: React.CSSProperties = {
  ...wrap, display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden",
};

const btn = (primary: boolean): React.CSSProperties => ({
  fontSize: 12, fontWeight: 600, padding: "6px 14px", borderRadius: 6, cursor: "pointer", fontFamily: C.font,
  background: primary ? C.blue : C.surface, color: primary ? "#fff" : C.textMid,
  border: `1px solid ${primary ? C.blue : C.border}`,
});
const rowBtn = (danger: boolean): React.CSSProperties => ({
  fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 4, cursor: "pointer", fontFamily: C.font,
  background: danger ? C.surface : C.blueBg, color: danger ? C.textSub : C.blue,
  border: `1px solid ${danger ? C.border : C.blueBd}`,
});

export function IntakeIdeasView() {
  const { data: session } = useSession();
  const staff = useStaff("all");
  const { customers } = useCustomers();

  const [ideas, setIdeas]     = useState<IntakeIdea[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft]     = useState<IntakeIdea | null>(null);
  const [saving, setSaving]   = useState(false);
  const [error, setError]     = useState<string | null>(null);

  const [q, setQ]               = useState("");
  const [fPriority, setFPriority] = useState("");
  const [fStatus, setFStatus]   = useState("");
  const [fRaised, setFRaised]   = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/intake-ideas");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setIdeas(data.ideas as IntakeIdea[]);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Failed to load ideas");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const customerOptions = useMemo(
    () => customers.map(c => ({ id: c.id, label: customerLabel(c) })).sort((a, b) => a.label.localeCompare(b.label)),
    [customers],
  );
  const nameOf = useCallback(
    (i: IntakeIdea) => (i.customerId
      ? customerOptions.find(c => c.id === i.customerId)?.label || i.customerName || `Customer ${i.customerId}`
      : INTERNAL),
    [customerOptions],
  );

  const raisedOptions = useMemo(() => [...new Set(ideas.map(nameOf))].sort((a, b) => a.localeCompare(b)), [ideas, nameOf]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return ideas
      .filter(i => !fStatus || i.status === fStatus)
      .filter(i => !fPriority || i.priority === fPriority)
      .filter(i => !fRaised || nameOf(i) === fRaised)
      .filter(i => !needle || [i.name, i.userStory, i.dod, i.submittedBy, nameOf(i)].some(s => s.toLowerCase().includes(needle))
        || [i.jiraLink, i.rejection].some(s => s.toLowerCase().includes(needle)))
      .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || b.date.localeCompare(a.date) || b.id - a.id);
  }, [ideas, q, fStatus, fPriority, fRaised, nameOf]);

  const set = <K extends keyof IntakeIdea>(k: K, v: IntakeIdea[K]) => setDraft(d => (d ? { ...d, [k]: v } : d));

  async function save() {
    if (!draft) return;
    if (!draft.name.trim()) { setError("Give the idea a name."); return; }
    if (draft.status === REJECTED_STATUS && !draft.rejection.trim()) { setError("Give the rejection reason."); return; }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/intake-ideas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idea: draft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      const saved = data.idea as IntakeIdea;
      setIdeas(list => [saved, ...list.filter(i => i.id !== saved.id)]);
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save the idea");
    } finally {
      setSaving(false);
    }
  }

  async function remove(i: IntakeIdea) {
    if (!window.confirm(`Delete the idea "${i.name}"?`)) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/intake-ideas", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: i.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setIdeas(list => list.filter(x => x.id !== i.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete the idea");
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape" && draft && !saving) setDraft(null); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draft, saving]);

  return (
    <div style={{ fontFamily: C.font }}>
      <div style={{
        background: C.surface, borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)",
      }}>
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "16px 20px", borderBottom: `1px solid ${C.border}` }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 16, fontWeight: 800, color: C.text }}>💡 Intake Ideas</div>
            <div style={{ fontSize: 12, color: C.textSub }}>
              Improvements and enhancements identified by the delivery team or raised by our customers.
            </div>
          </div>
          <button onClick={() => void load()} disabled={loading} style={btn(false)}>{loading ? "Loading…" : "↻ Refresh"}</button>
          {!loadError && (
            <button onClick={() => { setError(null); setDraft(blankIdea(session?.user?.name ?? "")); }} style={btn(true)}>
              + New idea
            </button>
          )}
        </div>

        {/* Filters */}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", padding: "12px 20px", borderBottom: `1px solid ${C.border}` }}>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search ideas…" style={{ ...input, width: 240 }} />
          <select value={fStatus} onChange={e => setFStatus(e.target.value)} style={{ ...input, width: 240 }}>
            <option value="">All statuses</option>
            {IDEA_STATUSES.map(s => (
              <option key={s} value={s}>{s} ({ideas.filter(i => i.status === s).length})</option>
            ))}
          </select>
          <select value={fPriority} onChange={e => setFPriority(e.target.value)} style={{ ...input, width: 150 }}>
            <option value="">All priorities</option>
            {IDEA_PRIORITIES.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
          <select value={fRaised} onChange={e => setFRaised(e.target.value)} style={{ ...input, width: 240 }}>
            <option value="">Raised by: anyone</option>
            {raisedOptions.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
          <span style={{ marginLeft: "auto", fontSize: 12, color: C.textSub }}>
            <span style={{ fontFamily: C.mono, fontWeight: 700, color: C.text }}>{rows.length}</span>
            {rows.length !== ideas.length && <> of <span style={{ fontFamily: C.mono }}>{ideas.length}</span></>} ideas
          </span>
        </div>

        <div style={{ padding: "14px 20px 20px" }}>
          {loadError && (
            <div style={{
              fontSize: 12.5, color: C.red, background: C.redBg, border: `1px solid ${C.redBd}`,
              borderRadius: 6, padding: "10px 12px", marginBottom: 12, ...wrap,
            }}>{loadError}</div>
          )}
          {!draft && error && <div style={{ fontSize: 12, color: C.red, marginBottom: 8, ...wrap }}>{error}</div>}

          <div style={{ overflowX: "auto", border: `1px solid ${C.border}`, borderRadius: 6 }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={th}>Date</th>
                  <th style={{ ...th, minWidth: 180 }}>Idea</th>
                  <th style={th}>Raised by</th>
                  <th style={th}>Submitted by</th>
                  <th style={th}>Priority</th>
                  <th style={{ ...th, minWidth: 170 }}>Status</th>
                  <th style={{ ...th, minWidth: 260 }}>User story</th>
                  <th style={{ ...th, minWidth: 220 }}>Definition of done</th>
                  <th style={th} />
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr><td colSpan={9} style={{ ...td, color: C.textSub, textAlign: "center", padding: 20 }}>
                    {loading ? "Loading ideas…"
                      : loadError ? "Ideas couldn't be loaded."
                      : ideas.length ? "No ideas match these filters."
                      : "No ideas logged yet — click “+ New idea” to add the first one."}
                  </td></tr>
                ) : rows.map((i, n) => (
                  <tr key={i.id} style={{ background: n % 2 ? C.alt : C.surface }}>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{fmtDay(i.date)}</td>
                    <td style={{ ...td, fontWeight: 700, ...wrap }}>
                      <button onClick={() => { setError(null); setDraft({ ...i }); }} style={{
                        background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: C.font,
                        fontSize: 12.5, fontWeight: 700, color: C.blue, textAlign: "left",
                      }}>{i.name}</button>
                    </td>
                    <td style={{ ...td, whiteSpace: "nowrap", color: i.customerId ? C.text : C.textMid }}>{nameOf(i)}</td>
                    <td style={{ ...td, whiteSpace: "nowrap", color: i.submittedBy ? C.text : C.textSub }}>{i.submittedBy || "—"}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      <span style={{
                        fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 4,
                        background: PRIORITY_CHIP[i.priority].bg, color: PRIORITY_CHIP[i.priority].color,
                        border: `1px solid ${PRIORITY_CHIP[i.priority].bd}`,
                      }}>{i.priority}</span>
                    </td>
                    <td style={td}>
                      <span style={{
                        fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 4, whiteSpace: "nowrap",
                        background: STATUS_CHIP[i.status].bg, color: STATUS_CHIP[i.status].color,
                        border: `1px solid ${STATUS_CHIP[i.status].bd}`,
                      }}>{i.status}</span>
                      {i.status === JIRA_STATUS && i.jiraLink && (
                        <div style={{ marginTop: 5, fontSize: 11.5 }}>
                          {safeHref(i.jiraLink)
                            ? <a href={safeHref(i.jiraLink)!} target="_blank" rel="noopener noreferrer" style={{ color: C.blue, fontWeight: 600 }}>↗ Jira board</a>
                            : <span style={{ ...wrap, color: C.textMid }}>{i.jiraLink}</span>}
                        </div>
                      )}
                      {i.status === REJECTED_STATUS && i.rejection && (
                        <div style={{ marginTop: 5, fontSize: 11.5, color: C.textMid, ...clamp }} title={i.rejection}>{i.rejection}</div>
                      )}
                    </td>
                    <td style={{ ...td, color: i.userStory ? C.text : C.textSub }}><div style={clamp}>{i.userStory || "—"}</div></td>
                    <td style={{ ...td, color: i.dod ? C.text : C.textSub }}><div style={clamp}>{i.dod || "—"}</div></td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      <span style={{ display: "inline-flex", gap: 6 }}>
                        <button onClick={() => { setError(null); setDraft({ ...i }); }} disabled={saving} style={rowBtn(false)}>Edit</button>
                        <button onClick={() => void remove(i)} disabled={saving} style={rowBtn(true)}>Delete</button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Staff names as suggestions; free text, so anyone can be named. */}
      <datalist id="idea-people">
        {staff.map(s => <option key={s.id} value={s.name} />)}
      </datalist>

      {/* New / edit form */}
      {draft && (
        <div
          onClick={() => { if (!saving) setDraft(null); }}
          style={{
            position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.45)",
            display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "40px 16px", overflowY: "auto",
          }}
        >
          <div onClick={e => e.stopPropagation()} style={{
            width: "100%", maxWidth: 820, background: C.surface, borderRadius: 10, boxShadow: C.shMd, border: `1px solid ${C.border}`,
          }}>
            <div style={{ display: "flex", alignItems: "center", padding: "14px 18px", borderBottom: `1px solid ${C.border}` }}>
              <div style={{ flex: 1, fontSize: 15, fontWeight: 700, color: C.text }}>
                💡 {draft.id ? "Edit idea" : "New idea"}
              </div>
              <button onClick={() => setDraft(null)} disabled={saving} aria-label="Close" style={{
                fontSize: 18, lineHeight: 1, background: "none", border: "none", cursor: "pointer", color: C.textSub, padding: 4,
              }}>×</button>
            </div>

            <div style={{ padding: 18, display: "grid", gap: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 10 }}>
                <div>
                  <span style={label}>Date</span>
                  <input type="date" value={draft.date} onChange={e => set("date", e.target.value)} style={input} />
                </div>
                <div>
                  <span style={label}>Raised by</span>
                  <select value={draft.customerId ?? ""} onChange={e => set("customerId", e.target.value ? Number(e.target.value) : null)} style={input}>
                    <option value="">{INTERNAL}</option>
                    {/* Keep a stored customer selectable even if it dropped off the list. */}
                    {draft.customerId && !customerOptions.some(c => c.id === draft.customerId) && (
                      <option value={draft.customerId}>{draft.customerName || `Customer ${draft.customerId}`}</option>
                    )}
                    {customerOptions.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </div>
                <div>
                  <span style={label}>Submitted by</span>
                  <input list="idea-people" value={draft.submittedBy} onChange={e => set("submittedBy", e.target.value)}
                    placeholder="Who is logging the idea" style={input} />
                </div>
                <div>
                  <span style={label}>Priority</span>
                  <select value={draft.priority} onChange={e => set("priority", e.target.value as IdeaPriority)} style={input}>
                    {IDEA_PRIORITIES.map(p => <option key={p} value={p}>{p}</option>)}
                  </select>
                </div>
                <div>
                  <span style={label}>Status</span>
                  <select value={draft.status} onChange={e => set("status", e.target.value as IdeaStatus)}
                    disabled={!draft.id} title={draft.id ? undefined : "New ideas start at To Review"}
                    style={draft.id ? input : inputOff}>
                    {IDEA_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 10 }}>
                <div>
                  <span style={label}>Jira board link</span>
                  <input value={draft.status === JIRA_STATUS ? draft.jiraLink : ""} onChange={e => set("jiraLink", e.target.value)}
                    disabled={draft.status !== JIRA_STATUS} maxLength={300}
                    title={draft.status === JIRA_STATUS ? undefined : `Available once the status is "${JIRA_STATUS}"`}
                    placeholder={draft.status === JIRA_STATUS ? "https://…atlassian.net/…" : ""}
                    style={draft.status === JIRA_STATUS ? input : inputOff} />
                </div>
                <div>
                  <span style={label}>Rejection reason{draft.status === REJECTED_STATUS ? " *" : ""}</span>
                  <textarea rows={2} value={draft.status === REJECTED_STATUS ? draft.rejection : ""} onChange={e => set("rejection", e.target.value)}
                    disabled={draft.status !== REJECTED_STATUS}
                    title={draft.status === REJECTED_STATUS ? undefined : `Available once the status is "${REJECTED_STATUS}"`}
                    placeholder={draft.status === REJECTED_STATUS ? "Why was the idea rejected?" : ""}
                    style={{ ...(draft.status === REJECTED_STATUS ? input : inputOff), resize: "vertical" }} />
                </div>
              </div>

              <div>
                <span style={label}>Idea name</span>
                <input value={draft.name} onChange={e => set("name", e.target.value)} maxLength={250}
                  placeholder="A short name for the idea" style={input} autoFocus />
              </div>

              <div>
                <span style={label}>User story</span>
                <div style={hint}>
                  The narrative needed to understand the idea. What problem are we solving? What value are we adding to the
                  customer? Add each point of view that applies (sales, billing, A/R, A/P, management…).
                </div>
                <textarea rows={7} value={draft.userStory} onChange={e => set("userStory", e.target.value)}
                  placeholder={"As a … I want … so that …\n\nSales: …\nBilling: …\nA/R: …"} style={{ ...input, resize: "vertical" }} />
              </div>

              <div>
                <span style={label}>Definition of done</span>
                <div style={hint}>
                  When is the idea considered done? What needs to happen for it to count as developed and implemented?
                </div>
                <textarea rows={5} value={draft.dod} onChange={e => set("dod", e.target.value)}
                  placeholder={"- …\n- …"} style={{ ...input, resize: "vertical" }} />
              </div>

              {error && <div style={{ fontSize: 12, color: C.red, ...wrap }}>{error}</div>}
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button onClick={() => { setDraft(null); setError(null); }} disabled={saving} style={btn(false)}>Cancel</button>
                <button onClick={() => void save()} disabled={saving} style={{ ...btn(true), opacity: saving ? 0.6 : 1 }}>
                  {saving ? "Saving…" : draft.id ? "Save changes" : "Save idea"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
