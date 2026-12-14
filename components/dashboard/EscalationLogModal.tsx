"use client";
import { useEffect, useState } from "react";
import { C } from "@/lib/constants";
import { useStaff } from "@/lib/use-staff";
import type { Escalation } from "@/lib/escalations";

interface Props {
  projectId: number;
  title: string;
  escalations: Escalation[];
  /** Set when the log couldn't be read — shown instead of an empty list. */
  loadError: string | null;
  onEscalationsChange: (updated: Escalation[]) => void;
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

const blankDraft = (): Escalation => ({ num: 0, date: todayIso(), issue: "", raisedBy: "", wentTo: "", outcome: "" });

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
const wrap: React.CSSProperties = { whiteSpace: "pre-wrap", wordBreak: "break-word" };

export function EscalationLogModal({ projectId, title, escalations, loadError, onEscalationsChange, onClose }: Props) {
  const staff = useStaff("all");
  const [draft, setDraft]   = useState<Escalation | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError]   = useState<string | null>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape" && !draft) onClose(); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, draft]);

  // Newest first: the latest escalation is the one a PM opens the log to see.
  const rows = escalations.slice().sort((a, b) => b.date.localeCompare(a.date) || b.num - a.num);

  const set = <K extends keyof Escalation>(k: K, v: Escalation[K]) => setDraft(d => (d ? { ...d, [k]: v } : d));

  async function send(method: "POST" | "DELETE", body: unknown) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/escalations`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      onEscalationsChange(data.escalations as Escalation[]);
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save the escalation");
    } finally {
      setSaving(false);
    }
  }

  function save() {
    if (!draft) return;
    if (!draft.issue.trim()) { setError("Describe the issue that was escalated."); return; }
    void send("POST", { escalation: draft });
  }

  function remove(e: Escalation) {
    if (!window.confirm(`Delete escalation #${e.num}? It will no longer count toward this project's escalations.`)) return;
    void send("DELETE", { num: e.num });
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
          width: "100%", maxWidth: 1080, background: C.surface, borderRadius: 10,
          boxShadow: C.shMd, border: `1px solid ${C.border}`,
        }}
      >
        {/* Header */}
        <div style={{
          display: "flex", alignItems: "center", gap: 12, padding: "14px 18px",
          borderBottom: `1px solid ${C.border}`,
        }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: C.text }}>⇪ Escalation log</div>
            <div style={{ fontSize: 12, color: C.textSub, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {title}
            </div>
          </div>
          {!draft && !loadError && (
            <button onClick={() => { setError(null); setDraft(blankDraft()); }} style={btn(true)}>+ Log escalation</button>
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

          {/* Staff names as suggestions; free text, since a client often raises it. */}
          <datalist id="escalation-people">
            {staff.map(s => <option key={s.id} value={s.name} />)}
          </datalist>

          {/* New / edit form */}
          {draft && (
            <div style={{
              background: C.alt, border: `1px solid ${C.border}`, borderRadius: 8, padding: 14, marginBottom: 16,
            }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: C.textMid, marginBottom: 10 }}>
                {draft.num ? `Edit escalation #${draft.num}` : "New escalation"}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 10 }}>
                <div>
                  <span style={label}>Date</span>
                  <input type="date" value={draft.date} onChange={e => set("date", e.target.value)} style={input} />
                </div>
                <div>
                  <span style={label}>Raised by</span>
                  <input list="escalation-people" value={draft.raisedBy} onChange={e => set("raisedBy", e.target.value)}
                    placeholder="Name (staff or client)" style={input} />
                </div>
                <div>
                  <span style={label}>Went to</span>
                  <input list="escalation-people" value={draft.wentTo} onChange={e => set("wentTo", e.target.value)}
                    placeholder="Name" style={input} />
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 10, marginTop: 10 }}>
                <div>
                  <span style={label}>Issue</span>
                  <textarea rows={3} value={draft.issue} onChange={e => set("issue", e.target.value)}
                    style={{ ...input, resize: "vertical" }} />
                </div>
                <div>
                  <span style={label}>Outcome</span>
                  <textarea rows={3} value={draft.outcome} onChange={e => set("outcome", e.target.value)}
                    placeholder="Leave blank while it's still being worked" style={{ ...input, resize: "vertical" }} />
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
            Times escalated <span style={{ color: C.textSub }}>({rows.length})</span>
          </div>
          <div style={{ overflowX: "auto", border: `1px solid ${C.border}`, borderRadius: 6 }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={th}>#</th>
                  <th style={th}>Date</th>
                  <th style={{ ...th, minWidth: 240 }}>Issue</th>
                  <th style={th}>Raised by</th>
                  <th style={th}>Went to</th>
                  <th style={{ ...th, minWidth: 220 }}>Outcome</th>
                  <th style={th} />
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr><td colSpan={7} style={{ ...td, color: C.textSub, textAlign: "center", padding: 16 }}>
                    {loadError ? "The escalation log couldn't be loaded." : "No escalations logged on this project."}
                  </td></tr>
                ) : rows.map(e => (
                  <tr key={e.num}>
                    <td style={{ ...td, fontFamily: C.mono, fontWeight: 700 }}>{e.num}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{fmtDay(e.date)}</td>
                    <td style={{ ...td, ...wrap }}>{e.issue}</td>
                    <td style={{ ...td, whiteSpace: "nowrap", color: e.raisedBy ? C.text : C.textSub }}>{e.raisedBy || "—"}</td>
                    <td style={{ ...td, whiteSpace: "nowrap", color: e.wentTo ? C.text : C.textSub }}>{e.wentTo || "—"}</td>
                    <td style={{ ...td, ...wrap, color: e.outcome ? C.text : C.textSub }}>{e.outcome || "Pending"}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      {!draft && (
                        <span style={{ display: "inline-flex", gap: 6 }}>
                          <button onClick={() => { setError(null); setDraft({ ...e }); }} disabled={saving} style={rowBtn(false)}>Edit</button>
                          <button onClick={() => remove(e)} disabled={saving} style={rowBtn(true)}>Delete</button>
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
