"use client";
import { useEffect, useState } from "react";
import { C } from "@/lib/constants";
import { useStaff } from "@/lib/use-staff";
import {
  LIKELIHOODS, IMPACTS, riskRating, RATING_RANK,
  type Risk, type RiskRating, type Likelihood, type Impact, type RiskStatus,
} from "@/lib/risks";

interface Props {
  projectId: number;
  title: string;
  risks: Risk[];
  /** Set when the log couldn't be read — shown instead of an empty list. */
  loadError: string | null;
  onRisksChange: (updated: Risk[]) => void;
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

export const ratingStyle = (r: RiskRating) =>
  r === "High"   ? { color: C.red,    bg: C.redBg,    bd: C.redBd }
  : r === "Medium" ? { color: C.yellow, bg: C.yellowBg, bd: C.yellowBd }
  : { color: C.green, bg: C.greenBg, bd: C.greenBd };

function RatingBadge({ rating }: { rating: RiskRating }) {
  const s = ratingStyle(rating);
  return (
    <span style={{
      fontSize: 10.5, fontWeight: 700, padding: "2px 7px", borderRadius: 4, whiteSpace: "nowrap",
      color: s.color, background: s.bg, border: `1px solid ${s.bd}`,
    }}>
      {rating}
    </span>
  );
}

type Draft = Omit<Risk, "num"> & { num: number };

const blankDraft = (): Draft => ({
  num: 0, raised: todayIso(), description: "", impactNote: "", likelihood: "Possible", impact: "Medium",
  mitigation: "", action: "", ownerId: null, ownerName: "", nextCheck: "", status: "Open", closed: "", resolution: "",
});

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

export function RiskLogModal({ projectId, title, risks, loadError, onRisksChange, onClose }: Props) {
  const staff = useStaff("all");
  const [draft, setDraft]   = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError]   = useState<string | null>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape" && !draft) onClose(); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, draft]);

  const open   = risks.filter(r => r.status === "Open").sort((a, b) => a.num - b.num);
  const closed = risks.filter(r => r.status === "Closed")
    .sort((a, b) => b.closed.localeCompare(a.closed) || b.num - a.num);
  const today  = todayIso();

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft(d => (d ? { ...d, [k]: v } : d));

  async function save() {
    if (!draft) return;
    if (!draft.description.trim()) { setError("Describe the risk."); return; }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/risks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ risk: draft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      onRisksChange(data.risks as Risk[]);
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save the risk");
    } finally {
      setSaving(false);
    }
  }

  // An owner who has left is still listed on their own risks, so editing one
  // doesn't silently clear its owner.
  const ownerOptions = draft?.ownerId != null && !staff.some(s => s.id === draft.ownerId)
    ? [{ id: draft.ownerId, name: draft.ownerName || `Employee #${draft.ownerId}` }, ...staff]
    : staff;

  const btn = (primary: boolean): React.CSSProperties => ({
    fontSize: 12, fontWeight: 600, padding: "5px 12px", borderRadius: 5, cursor: "pointer", fontFamily: C.font,
    background: primary ? C.blue : C.surface, color: primary ? "#fff" : C.textMid,
    border: `1px solid ${primary ? C.blue : C.border}`,
  });
  const editBtn: React.CSSProperties = {
    fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 4, cursor: "pointer", fontFamily: C.font,
    background: C.blueBg, color: C.blue, border: `1px solid ${C.blueBd}`,
  };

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
          width: "100%", maxWidth: 1180, background: C.surface, borderRadius: 10,
          boxShadow: C.shMd, border: `1px solid ${C.border}`,
        }}
      >
        {/* Header */}
        <div style={{
          display: "flex", alignItems: "center", gap: 12, padding: "14px 18px",
          borderBottom: `1px solid ${C.border}`,
        }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: C.text }}>⚠ Risk log</div>
            <div style={{ fontSize: 12, color: C.textSub, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {title}
            </div>
          </div>
          {!draft && !loadError && (
            <button onClick={() => { setError(null); setDraft(blankDraft()); }} style={btn(true)}>+ New risk</button>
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

          {/* New / edit form */}
          {draft && (
            <div style={{
              background: C.alt, border: `1px solid ${C.border}`, borderRadius: 8, padding: 14, marginBottom: 16,
            }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: C.textMid, marginBottom: 10 }}>
                {draft.num ? `Edit risk #${draft.num}` : "New risk"}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gap: 10 }}>
                <div>
                  <span style={label}>Date raised</span>
                  <input type="date" value={draft.raised} onChange={e => set("raised", e.target.value)} style={input} />
                </div>
                <div>
                  <span style={label}>Likelihood</span>
                  <select value={draft.likelihood} onChange={e => set("likelihood", e.target.value as Likelihood)} style={input}>
                    {LIKELIHOODS.map(l => <option key={l}>{l}</option>)}
                  </select>
                </div>
                <div>
                  <span style={label}>Impact level</span>
                  <select value={draft.impact} onChange={e => set("impact", e.target.value as Impact)} style={input}>
                    {IMPACTS.map(i => <option key={i}>{i}</option>)}
                  </select>
                </div>
                <div>
                  <span style={label}>Rating</span>
                  <div style={{ paddingTop: 6 }}><RatingBadge rating={riskRating(draft.likelihood, draft.impact)} /></div>
                </div>
                <div>
                  <span style={label}>Owner</span>
                  <select
                    value={draft.ownerId ?? ""}
                    onChange={e => {
                      const id = e.target.value ? parseInt(e.target.value) : null;
                      setDraft(d => d ? { ...d, ownerId: id, ownerName: ownerOptions.find(s => s.id === id)?.name ?? "" } : d);
                    }}
                    style={input}
                  >
                    <option value="">— Pick a resource —</option>
                    {ownerOptions.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div>
                  <span style={label}>Next check</span>
                  <input type="date" value={draft.nextCheck} onChange={e => set("nextCheck", e.target.value)} style={input} />
                </div>
                <div>
                  <span style={label}>Status</span>
                  {/* A new risk is always Open; it can be closed once it exists. */}
                  {draft.num === 0 ? (
                    <div style={{ ...input, background: C.alt, color: C.textMid }}>Open</div>
                  ) : (
                    <select
                      value={draft.status}
                      onChange={e => {
                        const status = e.target.value as RiskStatus;
                        setDraft(d => d ? { ...d, status, closed: status === "Closed" ? d.closed || todayIso() : d.closed } : d);
                      }}
                      style={input}
                    >
                      <option>Open</option>
                      <option>Closed</option>
                    </select>
                  )}
                </div>
                {draft.status === "Closed" && (
                  <div>
                    <span style={label}>Date closed</span>
                    <input type="date" value={draft.closed} onChange={e => set("closed", e.target.value)} style={input} />
                  </div>
                )}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 10, marginTop: 10 }}>
                <div>
                  <span style={label}>Risk (description)</span>
                  <textarea rows={3} value={draft.description} onChange={e => set("description", e.target.value)}
                    style={{ ...input, resize: "vertical" }} />
                </div>
                <div>
                  <span style={label}>Impact</span>
                  <textarea rows={3} value={draft.impactNote} onChange={e => set("impactNote", e.target.value)}
                    style={{ ...input, resize: "vertical" }} />
                </div>
                <div>
                  <span style={label}>Actions to mitigate it</span>
                  <textarea rows={3} value={draft.mitigation} onChange={e => set("mitigation", e.target.value)}
                    style={{ ...input, resize: "vertical" }} />
                </div>
                <div>
                  <span style={label}>Action taken</span>
                  <textarea rows={3} value={draft.action} onChange={e => set("action", e.target.value)}
                    style={{ ...input, resize: "vertical" }} />
                </div>
                {draft.status === "Closed" && (
                  <div>
                    <span style={label}>How it was resolved</span>
                    <textarea rows={3} value={draft.resolution} onChange={e => set("resolution", e.target.value)}
                      style={{ ...input, resize: "vertical" }} />
                  </div>
                )}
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

          {/* Open risks */}
          <div style={{ fontSize: 12, fontWeight: 700, color: C.textMid, marginBottom: 6 }}>
            Open risks <span style={{ color: C.textSub }}>({open.length})</span>
          </div>
          <div style={{ overflowX: "auto", border: `1px solid ${C.border}`, borderRadius: 6, marginBottom: 18 }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={th}>#</th>
                  <th style={th}>Date raised</th>
                  <th style={{ ...th, minWidth: 220 }}>Risk</th>
                  <th style={{ ...th, minWidth: 180 }}>Impact</th>
                  <th style={th}>Likelihood</th>
                  <th style={th}>Impact level</th>
                  <th style={th}>Rating</th>
                  <th style={{ ...th, minWidth: 200 }}>Actions to mitigate it</th>
                  <th style={{ ...th, minWidth: 200 }}>Action taken</th>
                  <th style={th}>Owner</th>
                  <th style={th}>Next check</th>
                  <th style={th}>Status</th>
                  <th style={th} />
                </tr>
              </thead>
              <tbody>
                {open.length === 0 ? (
                  <tr><td colSpan={13} style={{ ...td, color: C.textSub, textAlign: "center", padding: 16 }}>
                    {loadError ? "Risks couldn't be loaded." : "No open risks."}
                  </td></tr>
                ) : open
                  .slice()
                  .sort((a, b) =>
                    RATING_RANK[riskRating(a.likelihood, a.impact)] - RATING_RANK[riskRating(b.likelihood, b.impact)]
                    || a.num - b.num)
                  .map(r => {
                    const overdueCheck = !!r.nextCheck && r.nextCheck < today;
                    return (
                      <tr key={r.num}>
                        <td style={{ ...td, fontFamily: C.mono, fontWeight: 700 }}>{r.num}</td>
                        <td style={{ ...td, whiteSpace: "nowrap" }}>{fmtDay(r.raised)}</td>
                        <td style={{ ...td, ...wrap }}>{r.description}</td>
                        <td style={{ ...td, ...wrap, color: r.impactNote ? C.text : C.textSub }}>{r.impactNote || "—"}</td>
                        <td style={td}>{r.likelihood}</td>
                        <td style={td}>{r.impact}</td>
                        <td style={td}><RatingBadge rating={riskRating(r.likelihood, r.impact)} /></td>
                        <td style={{ ...td, ...wrap, color: r.mitigation ? C.text : C.textSub }}>{r.mitigation || "—"}</td>
                        <td style={{ ...td, ...wrap, color: r.action ? C.text : C.textSub }}>{r.action || "—"}</td>
                        <td style={{ ...td, whiteSpace: "nowrap" }}>{r.ownerName || "—"}</td>
                        <td
                          style={{ ...td, whiteSpace: "nowrap", color: overdueCheck ? C.red : C.text, fontWeight: overdueCheck ? 700 : 400 }}
                          title={overdueCheck ? "Next check date has passed" : undefined}
                        >
                          {fmtDay(r.nextCheck)}
                        </td>
                        <td style={td}>{r.status}</td>
                        <td style={td}>
                          {!draft && (
                            <button onClick={() => { setError(null); setDraft({ ...r }); }} style={editBtn}>Edit</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>

          {/* Closed risks */}
          <div style={{ fontSize: 12, fontWeight: 700, color: C.textMid, marginBottom: 6 }}>
            Closed risks <span style={{ color: C.textSub }}>({closed.length})</span>
          </div>
          <div style={{ overflowX: "auto", border: `1px solid ${C.border}`, borderRadius: 6 }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={th}>#</th>
                  <th style={{ ...th, minWidth: 260 }}>Risk</th>
                  <th style={th}>Date closed</th>
                  <th style={{ ...th, minWidth: 260 }}>How it was resolved</th>
                  <th style={th} />
                </tr>
              </thead>
              <tbody>
                {closed.length === 0 ? (
                  <tr><td colSpan={5} style={{ ...td, color: C.textSub, textAlign: "center", padding: 16 }}>
                    No closed risks.
                  </td></tr>
                ) : closed.map(r => (
                  <tr key={r.num}>
                    <td style={{ ...td, fontFamily: C.mono, fontWeight: 700 }}>{r.num}</td>
                    <td style={{ ...td, ...wrap }}>{r.description}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{fmtDay(r.closed)}</td>
                    <td style={{ ...td, ...wrap, color: r.resolution ? C.text : C.textSub }}>{r.resolution || "—"}</td>
                    <td style={td}>
                      {!draft && (
                        <button onClick={() => { setError(null); setDraft({ ...r }); }} style={editBtn}>Edit</button>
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
