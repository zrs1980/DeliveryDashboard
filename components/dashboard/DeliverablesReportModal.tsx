"use client";
import { useState, useMemo, useEffect } from "react";
import { C } from "@/lib/constants";
import { isDone } from "@/lib/clickup";
import type { CUTask, Project } from "@/lib/types";

/**
 * "Post Deliverables Week End Report" — posts a status report of the tasks in
 * the Tasks tab's selected section (Overdue, This Week, …) for the selected
 * project to the project's Slack channel: done ones first with a ✅, then the
 * rest with a ❌, then those waiting on the customer with a ⚠️, then cancelled
 * ones with a 🚫, each group followed by its count.
 *
 * The channel is custentity_slack_channel on the NetSuite job, read through
 * /api/projects/folders (Project doesn't carry it). The text is built here so the
 * preview is exactly what gets posted.
 */

interface Props {
  project: Project;
  /** The tasks shown in the selected section, under the current filters. */
  tasks: CUTask[];
  sectionLabel: string;
  onClose: () => void;
}

const PRIORITY_LABEL: Record<string, string> = { "1": "Urgent", "2": "High", "3": "Normal", "4": "Low" };

function priorityLabel(task: CUTask): string {
  return PRIORITY_LABEL[task.priority?.orderindex ?? ""] ?? "No priority";
}

function priorityRank(task: CUTask): number {
  const n = parseInt(task.priority?.orderindex ?? "");
  return isNaN(n) ? 5 : n;
}

/** Slack mrkdwn treats &, < and > as control characters. */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function taskLine(task: CUTask, icon: string): string {
  const assignees = task.assignees.map(a => a.username).join(", ") || "Unassigned";
  const name = task.url ? `<${task.url}|${esc(task.name)}>` : esc(task.name);
  return `${icon} ${name}  ·  Priority: ${priorityLabel(task)}  ·  ${esc(assignees)}`;
}

/**
 * Open tasks the customer has to act on next ("awaiting confirmation",
 * "input required", …). Reported apart from Not completed, so the pending count
 * is only what's on our side.
 */
function isWaitingOnCustomer(task: CUTask): boolean {
  const s = task.status.status.toLowerCase();
  return s.includes("awaiting") || s.includes("input required");
}

/**
 * Cancelled tasks are reported in their own group: they are not outstanding
 * work, so counting them as Pending overstates what's left, and they are not
 * done either (isDone is deliberately false for them).
 */
function isCancelled(task: CUTask): boolean {
  const s = task.status.status.trim().toLowerCase();
  return s === "cancelled" || s === "canceled";
}

function buildReport(
  project: Project, tasks: CUTask[], sectionLabel: string, sentAt: Date,
): { text: string; done: number; open: number; waiting: number; cancelled: number } {
  const byPriority = (a: CUTask, b: CUTask) =>
    priorityRank(a) - priorityRank(b) || a.name.localeCompare(b.name);
  const done      = tasks.filter(isDone).sort(byPriority);
  const cancelled = tasks.filter(t => !isDone(t) && isCancelled(t)).sort(byPriority);
  const notDone   = tasks.filter(t => !isDone(t) && !isCancelled(t));
  const open      = notDone.filter(t => !isWaitingOnCustomer(t)).sort(byPriority);
  const waiting   = notDone.filter(isWaitingOnCustomer).sort(byPriority);

  const sentLabel = sentAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

  const lines = [
    `*📋 Weekly Deliverables Status Report — ${sentLabel}*`,
    `_${esc(project.label)} · ${esc(sectionLabel)}_`,
    "",
    "*Completed*",
    ...(done.length ? done.map(t => taskLine(t, "✅")) : ["_None_"]),
    `*Done deliverables: ${done.length}*`,
    "",
    "*Not completed*",
    ...(open.length ? open.map(t => taskLine(t, "❌")) : ["_None_"]),
    `*Pending deliverables: ${open.length}*`,
    "",
    "*Waiting on customer*",
    ...(waiting.length ? waiting.map(t => taskLine(t, "⚠️")) : ["_None_"]),
    `*Waiting on customer: ${waiting.length}*`,
    "",
    "*Cancelled*",
    ...(cancelled.length ? cancelled.map(t => taskLine(t, "🚫")) : ["_None_"]),
    `*Cancelled deliverables: ${cancelled.length}*`,
  ];
  return {
    text: lines.join("\n"),
    done: done.length, open: open.length, waiting: waiting.length, cancelled: cancelled.length,
  };
}

export function DeliverablesReportModal({ project, tasks, sectionLabel, onClose }: Props) {
  const [posting, setPosting] = useState(false);
  const [result,  setResult]  = useState<{ ok: boolean; error?: string } | null>(null);
  const [channel, setChannel] = useState<string | null | undefined>(undefined);  // undefined = loading
  const [loadError, setLoadError] = useState<string | null>(null);
  // "Project not in the list" and "field empty" are different fixes — say which.
  const [projectFound, setProjectFound] = useState(true);

  useEffect(() => {
    let cancelled = false;
    // include=msaTasks: the Tasks tab also lists opted-in MSA projects.
    fetch("/api/projects/folders?include=msaTasks")
      .then(r => r.json())
      // The route passes the SuiteQL id through, so it arrives as a string ("18380")
      // while Project.id is a number — compare as numbers or nothing ever matches.
      .then((d: { projects?: Array<{ id: number | string; slackChannel: string | null }>; error?: string }) => {
        if (cancelled) return;
        if (!d.projects) throw new Error(d.error ?? "No project list returned");
        const match = d.projects.find(p => Number(p.id) === project.id);
        setProjectFound(!!match);
        setChannel(match?.slackChannel ?? null);
      })
      // A failed lookup is not "the field is empty" — say which it was.
      .catch(e => {
        if (cancelled) return;
        setChannel(null);
        setLoadError(e instanceof Error ? e.message : "Request failed");
      });
    return () => { cancelled = true; };
  }, [project.id]);

  const report = useMemo(
    () => buildReport(project, tasks, sectionLabel, new Date()),
    [project, tasks, sectionLabel],
  );

  async function handlePost() {
    if (!channel) return;
    setPosting(true);
    setResult(null);
    try {
      // Rebuilt at send time so the title carries the date it was actually sent.
      const { text } = buildReport(project, tasks, sectionLabel, new Date());
      const res  = await fetch("/api/slack/deliverables-report", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ channel, text }),
      });
      const data = await res.json() as { ok?: boolean; error?: string };
      setResult(data.ok ? { ok: true } : { ok: false, error: data.error ?? "Unknown error" });
    } catch (e) {
      setResult({ ok: false, error: e instanceof Error ? e.message : "Network error" });
    } finally {
      setPosting(false);
    }
  }

  const canPost = !!channel && !posting;

  return (
    <>
      <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 999 }} />

      <div style={{
        position: "fixed", top: "50%", left: "50%", transform: "translate(-50%, -50%)",
        zIndex: 1000, width: 640, maxWidth: "calc(100vw - 32px)",
        background: C.surface, borderRadius: 10, boxShadow: "0 8px 40px rgba(0,0,0,0.18)",
        fontFamily: C.font, overflow: "hidden",
      }}>
        {/* Header */}
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "space-between",
          padding: "14px 18px", borderBottom: `1px solid ${C.border}`, background: C.alt,
        }}>
          <div>
            <span style={{ fontWeight: 700, fontSize: 14, color: C.text }}>Post Deliverables Week End Report</span>
            <span style={{ marginLeft: 10, fontSize: 12, color: C.textSub }}>
              {channel === undefined ? "Finding channel…" : channel ?? "No Slack channel"}
            </span>
          </div>
          <button
            onClick={onClose}
            style={{ background: "none", border: "none", cursor: "pointer", fontSize: 18, color: C.textSub, lineHeight: 1 }}
          >
            ×
          </button>
        </div>

        {/* Preview */}
        <div style={{ padding: "14px 18px" }}>
          <div style={{
            fontSize: 11, fontWeight: 700, color: C.textSub,
            textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 8,
          }}>
            Preview — {sectionLabel} · {report.done} done · {report.open} pending · {report.waiting} waiting on customer · {report.cancelled} cancelled
          </div>
          <pre style={{
            fontFamily: C.mono, fontSize: 11, lineHeight: 1.6,
            background: C.alt, border: `1px solid ${C.border}`, borderRadius: 6,
            padding: "10px 12px", maxHeight: 340, overflowY: "auto",
            whiteSpace: "pre-wrap", wordBreak: "break-word", color: C.text, margin: 0,
          }}>
            {report.text}
          </pre>
        </div>

        {channel === null && (
          <div style={{
            margin: "0 18px 8px", padding: "8px 12px", borderRadius: 6, fontSize: 12,
            background: C.yellowBg, color: C.yellow, border: `1px solid ${C.yellowBd}`,
          }}>
            {loadError
              ? `Couldn't look up this project's Slack channel: ${loadError}`
              : projectFound
                ? "This project has no Slack channel. Set custentity_slack_channel on the NetSuite project record."
                : "This project wasn't in the active project list (it must be In Progress), so its Slack channel couldn't be read."}
          </div>
        )}

        {result && (
          <div style={{
            margin: "0 18px 8px", padding: "8px 12px", borderRadius: 6, fontSize: 12, fontWeight: 600,
            background: result.ok ? C.greenBg : C.redBg,
            color:      result.ok ? C.green   : C.red,
            border:     `1px solid ${result.ok ? C.greenBd : C.redBd}`,
            whiteSpace: "pre-wrap", lineHeight: 1.5,
          }}>
            {result.ok ? `✓ Posted to ${channel}` : result.error}
          </div>
        )}

        {/* Footer */}
        <div style={{
          display: "flex", justifyContent: "flex-end", gap: 8,
          padding: "12px 18px", borderTop: `1px solid ${C.border}`,
        }}>
          <button
            onClick={onClose}
            style={{
              padding: "6px 16px", fontSize: 13, fontWeight: 600, borderRadius: 5,
              border: `1px solid ${C.border}`, background: C.surface, color: C.textMid,
              cursor: "pointer", fontFamily: C.font,
            }}
          >
            {result?.ok ? "Close" : "Cancel"}
          </button>

          {!result?.ok && (
            <button
              onClick={handlePost}
              disabled={!canPost}
              style={{
                padding: "6px 16px", fontSize: 13, fontWeight: 700, borderRadius: 5, border: "none",
                background: canPost ? "#3CB371" : C.textSub, color: "#fff",
                cursor: canPost ? "pointer" : "not-allowed", fontFamily: C.font,
                opacity: canPost ? 1 : 0.7,
              }}
            >
              {posting ? "Posting…" : "↗ Post to Slack"}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
