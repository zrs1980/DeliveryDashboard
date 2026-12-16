"use client";
import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { C } from "@/lib/constants";
import { useStaff } from "@/lib/use-staff";
import { OPPORTUNITY_STATUSES, SR_CREATED_STATUS, type Opportunity, type OpportunityStatus } from "@/lib/opportunities";

interface Props {
  projectId: number;
  title: string;
  opportunities: Opportunity[];
  /** Set when the log couldn't be read — shown instead of an empty list. */
  loadError: string | null;
  onOpportunitiesChange: (updated: Opportunity[]) => void;
  onClose: () => void;
}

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

const blankDraft = (submittedBy: string): Opportunity => ({
  num: 0, date: todayIso(), submittedBy, opportunity: "", value: "", solution: "", status: OPPORTUNITY_STATUSES[0], noodleSr: "",
});

// Not RAG: these are workflow steps, not health.
const STATUS_CHIP: Record<OpportunityStatus, { color: string; bg: string; bd: string }> = {
  "To review":             { color: C.blue,    bg: C.blueBg,   bd: C.blueBd },
  "Approved (SR pending)": { color: C.purple,  bg: C.purpleBg, bd: C.purpleBd },
  "Rejected":              { color: C.textMid, bg: C.alt,      bd: C.mid },
  "SR created in Noodle":  { color: C.teal,    bg: C.tealBg,   bd: C.tealBd },
};

const label: React.CSSProperties = {
  fontSize: 10, fontWeight: 700, color: C.textSub, textTransform: "uppercase",
  letterSpacing: "0.05em", marginBottom: 3, display: "block",
};
const input: React.CSSProperties = {
  width: "100%", boxSizing: "border-box", fontSize: 12.5, fontFamily: C.font, color: C.text,
  padding: "6px 8px", border: `1px solid ${C.border}`, borderRadius: 5, background: C.surface,
};
const th: React.CSSProperties = {
  padding: "7px 8px", textAlign: "left", fontSize: 10, fontWeight: 700, color: C.textSub,
  textTransform: "uppercase", letterSpacing: "0.05em", borderBottom: `1px solid ${C.border}`,
  whiteSpace: "nowrap", background: C.alt,
};
const td: React.CSSProperties = {
  padding: "7px 8px", fontSize: 12, color: C.text, borderBottom: `1px solid ${C.border}`, verticalAlign: "top",
};
const inputOff: React.CSSProperties = { ...input, background: C.alt, color: C.textSub, cursor: "not-allowed" };
const wrap: React.CSSProperties = { whiteSpace: "pre-wrap", wordBreak: "break-word" };

export function OpportunityLogModal({ projectId, title, opportunities, loadError, onOpportunitiesChange, onClose }: Props) {
  const staff = useStaff("all");
  const { data: session } = useSession();
  const [draft, setDraft]   = useState<Opportunity | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError]   = useState<string | null>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape" && !draft) onClose(); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, draft]);

  // Newest first: the latest opportunity is the one still waiting on a review.
  const rows = opportunities.slice().sort((a, b) => b.date.localeCompare(a.date) || b.num - a.num);

  const set = <K extends keyof Opportunity>(k: K, v: Opportunity[K]) => setDraft(d => (d ? { ...d, [k]: v } : d));

  async function send(method: "POST" | "DELETE", body: unknown) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/opportunities`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      onOpportunitiesChange(data.opportunities as Opportunity[]);
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save the opportunity");
    } finally {
      setSaving(false);
    }
  }

  function save() {
    if (!draft) return;
    if (!draft.opportunity.trim()) { setError("Describe the opportunity (the real need)."); return; }
    void send("POST", { opportunity: draft });
  }

  function remove(o: Opportunity) {
    if (!window.confirm(`Delete opportunity #${o.num}?`)) return;
    void send("DELETE", { num: o.num });
  }

  const btn = (primary: boolean): React.CSSProperties => ({
    fontSize: 12, fontWeight: 600, padding: "5px 12px", borderRadius: 5, cursor: "pointer", fontFamily: C.font,
    background: primary ? C.blue : C.surface, color: primary ? "#fff" : C.textMid,
    border: `1px solid ${primary ? C.blue : C.border}`,
  });
  const rowBtn = (danger: boolean): React.CSSProperties => ({
    fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 4, cursor: "pointer", fontFamily: C.font,
    background: danger ? C.surface : C.blueBg, color: danger ? C.textSub : C.blue,
    border: `1px solid ${danger ? C.border : C.blueBd}`,
  });

  return (
    <div
      onClick={() => { if (!draft) onClose(); }}
      style={{
        position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.45)",
        display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "40px 16px",
        overflowY: "auto", fontFamily: C.font,
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: "100%", maxWidth: 1240, background: C.surface, borderRadius: 10,
          boxShadow: C.shMd, border: `1px solid ${C.border}`,
        }}
      >
        {/* Header */}
        <div style={{
          display: "flex", alignItems: "center", gap: 12, padding: "14px 18px",
          borderBottom: `1px solid ${C.border}`,
        }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: C.text }}>💡 Opportunities Log</div>
            <div style={{ fontSize: 12, color: C.textSub, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {title}
            </div>
          </div>
          {!draft && !loadError && (
            <button onClick={() => { setError(null); setDraft(blankDraft(session?.user?.name ?? "")); }} style={btn(true)}>+ Add opportunity</button>
          )}
          <button onClick={onClose} aria-label="Close" style={{
            fontSize: 18, lineHeight: 1, background: "none", border: "none", cursor: "pointer", color: C.textSub, padding: 4,
          }}>×</button>
        </div>

        <div style={{ padding: "14px 18px 18px" }}>
          {loadError && (
            <div style={{
              fontSize: 12.5, color: C.red, background: C.redBg, border: `1px solid ${C.redBd}`,
              borderRadius: 6, padding: "10px 12px", marginBottom: 12, ...wrap,
            }}>
              {loadError}
            </div>
          )}

          {/* Staff names as suggestions; free text, so anyone can be named. */}
          <datalist id="opportunity-people">
            {staff.map(s => <option key={s.id} value={s.name} />)}
          </datalist>

          {/* New / edit form */}
          {draft && (
            <div style={{
              background: C.alt, border: `1px solid ${C.border}`, borderRadius: 8, padding: 14, marginBottom: 16,
            }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: C.textMid, marginBottom: 10 }}>
                {draft.num ? `Edit opportunity #${draft.num}` : "New opportunity"}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 10 }}>
                <div>
                  <span style={label}>Date</span>
                  <input type="date" value={draft.date} onChange={e => set("date", e.target.value)} style={input} />
                </div>
                <div>
                  <span style={label}>Submitted by</span>
                  <input list="opportunity-people" value={draft.submittedBy} onChange={e => set("submittedBy", e.target.value)}
                    placeholder="Who is submitting the opportunity" style={input} />
                </div>
                <div>
                  <span style={label}>Status</span>
                  <select value={draft.status} onChange={e => set("status", e.target.value as OpportunityStatus)}
                    disabled={!draft.num} title={draft.num ? undefined : "New opportunities start at To review"}
                    style={draft.num ? input : inputOff}>
                    {OPPORTUNITY_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div>
                  <span style={label}># Noodle SR</span>
                  <input value={draft.status === SR_CREATED_STATUS ? draft.noodleSr : ""} onChange={e => set("noodleSr", e.target.value)}
                    disabled={draft.status !== SR_CREATED_STATUS}
                    title={draft.status === SR_CREATED_STATUS ? undefined : `Available once the status is "${SR_CREATED_STATUS}"`}
                    placeholder={draft.status === SR_CREATED_STATUS ? "SR number" : ""}
                    style={draft.status === SR_CREATED_STATUS ? input : inputOff} />
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 10, marginTop: 10 }}>
                <div>
                  <span style={label}>Opportunity (real need)</span>
                  <textarea rows={4} value={draft.opportunity} onChange={e => set("opportunity", e.target.value)}
                    placeholder="What does the customer really need?" style={{ ...input, resize: "vertical" }} />
                </div>
                <div>
                  <span style={label}>Problem it solves / value it provides</span>
                  <textarea rows={4} value={draft.value} onChange={e => set("value", e.target.value)}
                    placeholder="What problem does it solve, or what value would it provide?" style={{ ...input, resize: "vertical" }} />
                </div>
                <div>
                  <span style={label}>Potential solution</span>
                  <textarea rows={4} value={draft.solution} onChange={e => set("solution", e.target.value)}
                    placeholder="What should we do?" style={{ ...input, resize: "vertical" }} />
                </div>
              </div>
              {error && <div style={{ fontSize: 12, color: C.red, marginTop: 8, ...wrap }}>{error}</div>}
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
                <button onClick={() => { setDraft(null); setError(null); }} disabled={saving} style={btn(false)}>Cancel</button>
                <button onClick={save} disabled={saving} style={{ ...btn(true), opacity: saving ? 0.6 : 1 }}>
                  {saving ? "Saving…" : "Save"}
                </button>
              </div>
            </div>
          )}

          {!draft && error && <div style={{ fontSize: 12, color: C.red, marginBottom: 8, ...wrap }}>{error}</div>}

          <div style={{ fontSize: 12, fontWeight: 700, color: C.textMid, marginBottom: 6 }}>
            Opportunities <span style={{ color: C.textSub }}>({rows.length})</span>
          </div>
          <div style={{ overflowX: "auto", border: `1px solid ${C.border}`, borderRadius: 6 }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={th}>#</th>
                  <th style={th}>Date</th>
                  <th style={th}>Submitted by</th>
                  <th style={{ ...th, minWidth: 200 }}>Opportunity (real need)</th>
                  <th style={{ ...th, minWidth: 200 }}>Problem solved / value</th>
                  <th style={{ ...th, minWidth: 200 }}>Potential solution</th>
                  <th style={th}>Status</th>
                  <th style={th}># Noodle SR</th>
                  <th style={th} />
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr><td colSpan={9} style={{ ...td, color: C.textSub, textAlign: "center", padding: 16 }}>
                    {loadError ? "The opportunities log couldn't be loaded." : "No opportunities logged on this project."}
                  </td></tr>
                ) : rows.map(o => (
                  <tr key={o.num}>
                    <td style={{ ...td, fontFamily: C.mono, fontWeight: 700 }}>{o.num}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{fmtDay(o.date)}</td>
                    <td style={{ ...td, whiteSpace: "nowrap", color: o.submittedBy ? C.text : C.textSub }}>{o.submittedBy || "—"}</td>
                    <td style={{ ...td, ...wrap }}>{o.opportunity}</td>
                    <td style={{ ...td, ...wrap, color: o.value ? C.text : C.textSub }}>{o.value || "—"}</td>
                    <td style={{ ...td, ...wrap, color: o.solution ? C.text : C.textSub }}>{o.solution || "—"}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      <span style={{
                        fontSize: 11, fontWeight: 600, padding: "2px 7px", borderRadius: 4,
                        background: STATUS_CHIP[o.status].bg, color: STATUS_CHIP[o.status].color,
                        border: `1px solid ${STATUS_CHIP[o.status].bd}`,
                      }}>{o.status}</span>
                    </td>
                    <td style={{ ...td, whiteSpace: "nowrap", fontFamily: C.mono, color: o.noodleSr ? C.text : C.textSub }}>{o.noodleSr || "—"}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      {!draft && (
                        <span style={{ display: "inline-flex", gap: 6 }}>
                          <button onClick={() => { setError(null); setDraft({ ...o }); }} disabled={saving} style={rowBtn(false)}>Edit</button>
                          <button onClick={() => remove(o)} disabled={saving} style={rowBtn(true)}>Delete</button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
