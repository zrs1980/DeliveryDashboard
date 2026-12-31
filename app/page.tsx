"use client";
import { useState, useCallback, useRef, useEffect } from "react";
import { useSession, signOut } from "next-auth/react";
import { C, PTO_APPROVER_EMAILS } from "@/lib/constants";
import { startOfToday } from "@/lib/clickup";
import { KpiCards } from "@/components/dashboard/KpiCards";
import { ProjectTable } from "@/components/dashboard/ProjectTable";
import { PhaseHeatmap } from "@/components/dashboard/PhaseHeatmap";
import { TaskCommandCenter } from "@/components/dashboard/TaskCommandCenter";
import { ResourceAllocation } from "@/components/dashboard/ResourceAllocation";
import { TimeEntries } from "@/components/dashboard/TimeEntries";
import { ProjectMetrics } from "@/components/dashboard/ProjectMetrics";
import { TimeAnalysis } from "@/components/dashboard/TimeAnalysis";
import { DeliveryTimeArea } from "@/components/dashboard/DeliveryTimeArea";
import { ConsultantView } from "@/components/dashboard/ConsultantView";
import { CasesView, isClosedCase, type CaseUpdate } from "@/components/dashboard/CasesView";
import { AiInsights } from "@/components/dashboard/AiInsights";
import { CalendarView } from "@/components/dashboard/CalendarView";
import { MeetingsView } from "@/components/dashboard/MeetingsView";
import { FirefliesMeetingsView } from "@/components/dashboard/FirefliesMeetingsView";
import { WikiView } from "@/components/dashboard/WikiView";
import { IntakeIdeasView } from "@/components/dashboard/IntakeIdeasView";
import { ServiceRequestsView } from "@/components/dashboard/ServiceRequestsView";
import { SRDashboardView } from "@/components/dashboard/SRDashboardView";
import { EmployeeView } from "@/components/dashboard/EmployeeView";
import CustomersArea from "@/components/dashboard/CustomersArea";
import { onNavigate, type NavRequest } from "@/lib/app-nav";
import { useUrlState, writeUrl } from "@/lib/url-state";
import GlobalSearch from "@/components/dashboard/GlobalSearch";
import { AdminUtilizationView } from "@/components/dashboard/AdminUtilizationView";
import { PMView } from "@/components/dashboard/PMView";
import { ManagerReview } from "@/components/dashboard/ManagerReview";
import { ManagerPTOView } from "@/components/dashboard/ManagerPTOView";
import CustomerSuccessView from "@/components/dashboard/CustomerSuccessView";
import CrmView from "@/components/dashboard/CrmView";
import type { Project, ProjectPhase, NSAllocation, ConsultantRosterEntry } from "@/lib/types";

interface NSCase {
  id: string;
  caseNumber: string;
  title: string;
  status: string;
  priority: string;
  stage: string;
  company: string;
  assigned: string;
  createdDate: string;
  lastModified: string;
  statusId?: string | null;
  priorityId?: string | null;
  assignedId?: string | null;
}

type Tab = "projects" | "tasks" | "resources" | "delivery-time" | "time" | "mgr-review" | "consultant" | "cases" | "calendar" | "wiki" | "service-requests" | "employee" | "customers" | "utilization" | "projectMgmt" | "mgr-pto" | "meetings" | "fireflies" | "cs" | "crm" | "intake-ideas";

const TABS: Array<{ id: Tab; label: string; icon: string }> = [
  { id: "projects",   label: "Projects",    icon: "📊" },
  { id: "projectMgmt", label: "Project Status Reports", icon: "📋" },
  { id: "tasks",      label: "Tasks",       icon: "🗂️" },
  { id: "resources",      label: "Resource Allocation", icon: "👥" },
  { id: "delivery-time", label: "Delivery Time",       icon: "🚚" },
  { id: "time",          label: "Time Analysis",       icon: "⏱️" },
  { id: "mgr-review",  label: "Manager Review", icon: "📋" },
  // "consultant" (My Work) is hidden from the nav, not removed — its Tab id and
  // render branch stay, so restoring it is putting this line back:
  //   { id: "consultant",  label: "My Work",         icon: "👤" },
  { id: "cases",      label: "Support Cases", icon: "🎫" },
  { id: "intake-ideas", label: "Intake Ideas", icon: "💡" },
  // "calendar" is hidden from the nav (Nov 2026), not removed — restore with:
  //   { id: "calendar",   label: "Calendar",    icon: "📅" },
  // "meetings" (Zoom) and "utilization" are intentionally absent from the nav.
  // Their Tab ids, routes and views are left in place so restoring either is a
  // one-line change here.
  { id: "fireflies",  label: "Fireflies Meetings", icon: "🪰" },
  { id: "wiki",             label: "Company Wiki",    icon: "📚" },
  // "service-requests" is hidden from the nav (Dec 2026), not removed — its Tab
  // id, render branch and views stay. Restore with:
  //   { id: "service-requests", label: "Service Requests", icon: "💼" },
  { id: "employee",         label: "My Leave",         icon: "🌴" },
  // ⚠ ONE CUSTOMERS TAB, NOT THREE. It used to sit beside "Customer Success"
  // and "CRM", each with its own account list reached from its own nav entry,
  // so "where do I look for this customer?" had three answers. CustomersArea
  // owns one bar over the same three views; the CS entries in it appear only
  // for a cs_layer holder, and only as a courtesy — every /api/cs/* route
  // enforces the boundary itself.
  //
  // Hidden from the nav (Nov 2026), not removed: links that navigate to a
  // customer still open it. Restore with:
  //   { id: "customers",        label: "Customers",        icon: "🏢" },
  { id: "mgr-pto",          label: "Manager PTO",      icon: "🗓️" },
  // "cs" and "crm" are gone from the nav — they are entries in the Customers
  // bar now, and their render branches were removed with them. Unlike
  // "meetings" and "utilization", which keep their ids so restoring them is a
  // one-line change, there is nothing to restore here: the views are still
  // mounted, just from CustomersArea. The ids stay on the Tab union only
  // because `tab` is plain component state and narrowing the union buys
  // nothing.
];

interface DataState {
  projects: Project[];
  phases: ProjectPhase[];
  cases: NSCase[];
  allocations: NSAllocation[];
  consultantRoster: ConsultantRosterEntry[];
  updatedAt: string | null;
}

type SRSubTab   = "pipeline" | "dashboard";
type SRPipelineTab = "active" | "nurturing";

function SubTabBar<T extends string>({ tabs, active, onChange }: {
  tabs: Array<{ id: T; label: string }>;
  active: T;
  onChange: (id: T) => void;
  }) {
  return (
    <div style={{ display: "flex", gap: 0, borderBottom: `1px solid ${C.border}`, padding: "0 24px" }}>
      {tabs.map(t => (
        <button key={t.id} onClick={() => onChange(t.id)} style={{
          padding: "12px 20px", fontSize: 13,
          fontWeight: active === t.id ? 700 : 500,
          color: active === t.id ? C.blue : C.textSub,
          background: "transparent", border: "none",
          borderBottom: active === t.id ? `2px solid ${C.blue}` : "2px solid transparent",
          cursor: "pointer", fontFamily: C.font, marginBottom: -1,
        }}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

function ServiceRequestsShell() {
  const [srTab,       setSrTab]       = useState<SRSubTab>("pipeline");
  const [pipelineTab, setPipelineTab] = useState<SRPipelineTab>("active");

  const SR_TABS: Array<{ id: SRSubTab; label: string }> = [
    { id: "pipeline",  label: "SR Pipeline"  },
    { id: "dashboard", label: "SR Dashboard" },
  ];
  const PIPELINE_TABS: Array<{ id: SRPipelineTab; label: string }> = [
    { id: "active",    label: "Active"    },
    { id: "nurturing", label: "Nurturing" },
  ];

  return (
    <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)" }}>
      {/* Top sub-tab bar: SR Pipeline / SR Dashboard */}
      <SubTabBar tabs={SR_TABS} active={srTab} onChange={setSrTab} />

      {srTab === "pipeline" && (
        <>
          {/* Second-level tab bar: Active / Nurturing */}
          <div style={{ background: C.alt, borderBottom: `1px solid ${C.border}`, padding: "0 28px" }}>
            <SubTabBar tabs={PIPELINE_TABS} active={pipelineTab} onChange={setPipelineTab} />
          </div>
          <div style={{ padding: "24px 28px" }}>
            <ServiceRequestsView filter={pipelineTab === "active" ? "Active" : "Nurturing"} />
          </div>
        </>
      )}
      {srTab === "dashboard" && (
        <div style={{ padding: "24px 28px" }}>
          <SRDashboardView />
        </div>
      )}
    </div>
  );
}

export default function DashboardPage() {
  const { data: session } = useSession();
  // Shareable: ?tab=customers survives a refresh and pastes into Slack.
  const [tabRaw, setTabRaw] = useUrlState("tab", "projects");
  const tab = tabRaw as Tab;
  const setTab = (t: Tab) => setTabRaw(t);
  // Set when another screen asks to jump here with a row in mind — see
  // lib/app-nav.ts. Carrying it in state rather than the URL because `tab` is
  // not in the URL either.
  const [navFocus, setNavFocus] = useState<NavRequest["focus"]>(undefined);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // cs_layer cannot be checked in the browser: the allow-list lives in
  // lib/cs-permissions.ts, which is server-only precisely so it does not ship in
  // a bundle the way PTO_APPROVER_EMAILS does. Ask the server instead. Defaults
  // to false, so the tab never flashes visible before the answer arrives.
  useEffect(() => onNavigate(req => {
    // Leaving for another tab: clear the customer from the URL so a copied
    // link does not reopen an account the reader never saw.
    writeUrl({ customer: null });
    setNavFocus(req.focus);
    setTab(req.tab === "cs" || req.tab === "customers" ? "customers" : "fireflies");
  }), []);

  const [csLayer, setCsLayer] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/cs/access")
      .then(r => r.ok ? r.json() : { csLayer: false })
      .then(j => { if (!cancelled) setCsLayer(Boolean(j?.csLayer)); })
      .catch(() => { /* no CS tab — the routes enforce it regardless */ });
    return () => { cancelled = true; };
  }, []);
  const [taskSubTab, setTaskSubTab] = useState<"overdue" | "blocked">("overdue");
  const [splitPct, setSplitPct] = useState(42); // % width for ConsultantView panel
  const [showCalendar, setShowCalendar] = useState(false);
  // Active Projects section filters ("" = all).
  const [apPm, setApPm]           = useState("");
  const [apType, setApType]       = useState("");
  const [apProject, setApProject] = useState<number | null>(null);
  // Active Projects tabs. Support projects (MSA, General Consulting,
  // Standard/Premium/Platinum Support) come from /api/projects?scope=support,
  // loaded the first time the tab is opened — the route fans out to ClickUp per
  // project, too heavy to add to every Refresh Data. A refresh clears them, so
  // they reload next time the tab is shown.
  // "metrics" is the Metrics/KPIs subtab — same Implementation/Service list as "delivery".
  const [apScope, setApScope] = useState<"delivery" | "support" | "metrics">("delivery");
  const [support, setSupport] = useState<{
    projects: Project[]; loading: boolean; error: string | null; loaded: boolean;
  }>({ projects: [], loading: false, error: null, loaded: false });
  // MSA projects flagged custentity_loop_msa_show_in_pm_dash_task. Shown in the
  // Tasks tab only — kept out of data.projects so the Projects tab, KPIs and
  // everything else reading that list are unchanged. Loaded on first visit to
  // Tasks (it fans out to ClickUp); a refresh clears it.
  const [msaTasks, setMsaTasks] = useState<{ projects: Project[]; loading: boolean; loaded: boolean }>(
    { projects: [], loading: false, loaded: false });
  const splitDragging = useRef(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<DataState>({ projects: [], phases: [], cases: [], allocations: [], consultantRoster: [], updatedAt: null });
  const [loading, setLoading]     = useState(false);
  const [error, setError]         = useState<string | null>(null);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [casesError, setCasesError] = useState<string | null>(null);

  const loadSupport = useCallback(async () => {
    setSupport(s => ({ ...s, loading: true, error: null }));
    try {
      const res  = await fetch("/api/projects?scope=support");
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to load support projects");
      setSupport({ projects: json.projects ?? [], loading: false, error: null, loaded: true });
    } catch (e) {
      setSupport(s => ({ ...s, loading: false, error: e instanceof Error ? e.message : "Unknown error", loaded: true }));
    }
  }, []);

  const loadMsaTasks = useCallback(async () => {
    setMsaTasks(s => ({ ...s, loading: true }));
    try {
      const res  = await fetch("/api/projects?scope=msaTasks");
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to load MSA projects");
      setMsaTasks({ projects: json.projects ?? [], loading: false, loaded: true });
    } catch (e) {
      // Not worth blocking the tab: the delivery projects still show.
      console.error("[tasks] MSA projects:", e);
      setMsaTasks({ projects: [], loading: false, loaded: true });
    }
  }, []);

  useEffect(() => {
    if (tab === "tasks" && !msaTasks.loaded && !msaTasks.loading) loadMsaTasks();
  }, [tab, msaTasks.loaded, msaTasks.loading, loadMsaTasks]);

  // First visit to the Support tab (or the first after a refresh) loads it.
  useEffect(() => {
    if (tab === "projects" && apScope === "support" && !support.loaded && !support.loading) loadSupport();
  }, [tab, apScope, support.loaded, support.loading, loadSupport]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    setCasesError(null);
    // Stale after a refresh; reloads when the Support tab is next shown.
    setSupport({ projects: [], loading: false, error: null, loaded: false });
    setMsaTasks({ projects: [], loading: false, loaded: false });
    try {
      const [projRes, phaseRes, casesRes, resRes] = await Promise.all([
        fetch("/api/projects"),
        fetch("/api/reports/phase-rag"),
        fetch("/api/cases"),
        fetch("/api/resources"),
        fetch("/api/employee/sync", { method: "POST" }), // sync hire dates from NS → Supabase
      ]);
      const [projData, phaseData, casesData, resData] = await Promise.all([
        projRes.json(),
        phaseRes.json(),
        casesRes.json(),
        resRes.json(),
      ]);
      if (!projRes.ok)  throw new Error(projData.error  ?? "Failed to load projects");
      if (!phaseRes.ok) throw new Error(phaseData.error ?? "Failed to load phases");
      if (casesData.error) setCasesError(casesData.error);
      setData({
        projects:    projData.projects     ?? [],
        phases:      phaseData.phases      ?? [],
        cases:       casesData.cases       ?? [],
        allocations:      resData.allocations      ?? [],
        consultantRoster: resData.consultantRoster ?? [],
        updatedAt:        projData.updatedAt       ?? new Date().toISOString(),
      });
      setHasLoaded(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }, []);

  const { projects, phases, cases, allocations, consultantRoster, updatedAt } = data;
  // Sidebar badge: open cases only. cases holds closed ones too (the Cases tab lists both).
  const openCaseCount = cases.filter(c => !isClosedCase(c)).length;
  // A case edited on the Support Cases tab, as NetSuite holds it after the write.
  const applyCaseUpdate = useCallback((u: CaseUpdate) => {
    setData(d => ({ ...d, cases: d.cases.map(c => (c.id === u.id ? { ...c, ...u } : c)) }));
  }, []);

  const totalOverdue = projects.reduce((s, p) => s + p.tasks.filter(t => {
    // Counts "supplied" as finished as well, which isOverdueTask deliberately
    // does not — hence the local rule rather than the shared helper. The date
    // test still has to be startOfToday(), not Date.now(): see startOfToday.
    const st = t.status.status.toLowerCase();
    const done = st === "done" || st === "complete" || st === "supplied";
    return !done && !!t.due_date && parseInt(t.due_date) < startOfToday();
  }).length, 0);
  const totalBlocked = projects.reduce((s, p) => s + p.blocked.length, 0);

  return (
    <div style={{ background: "#F0F4F8", minHeight: "100vh", fontFamily: C.font }}>

      {/* ── Header ────────────────────────────────────────────────────────── */}
      <header style={{
        background: "linear-gradient(135deg, #1B2F52 0%, #1E3D6E 50%, #1A3460 100%)",
        borderBottom: "1px solid rgba(255,255,255,0.08)",
        position: "sticky",
        top: 0,
        zIndex: 100,
        boxShadow: "0 4px 24px rgba(0,0,0,0.4)",
      }}>
        <div style={{ maxWidth: 1440, margin: "0 auto", padding: "0 28px", display: "flex", alignItems: "center", gap: 16, height: 60 }}>

          {/* Loop Services Logo */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
            <div style={{ background: "#fff", borderRadius: 6, padding: "5px 10px", display: "flex", alignItems: "center", flexShrink: 0 }}>
              <img
                src="/loop-services-logo.png"
                alt="Loop Services"
                style={{ height: 26, width: "auto", objectFit: "contain", flexShrink: 0 }}
              />
            </div>
            <div style={{ color: "#64748B", fontSize: 10, fontWeight: 500, letterSpacing: "0.04em" }}>
              PROJECT MANAGEMENT
            </div>
          </div>

          {/* Divider */}
          <div style={{ width: 1, height: 30, background: "rgba(255,255,255,0.1)", flexShrink: 0 }} />

          {/* Alert badges */}
          <div style={{ display: "flex", gap: 8, flex: 1, alignItems: "center" }}>
            {hasLoaded && totalOverdue > 0 && (
              <button onClick={() => { setTaskSubTab("overdue"); setTab("tasks"); }} style={{ fontSize: 11, fontWeight: 700, background: "rgba(192,57,43,0.15)", color: "#F87171", border: "1px solid rgba(192,57,43,0.3)", borderRadius: 6, padding: "3px 10px", whiteSpace: "nowrap", cursor: "pointer", fontFamily: C.font }}>
                ⚠ {totalOverdue} overdue
              </button>
            )}
            {hasLoaded && totalBlocked > 0 && (
              <button onClick={() => { setTaskSubTab("blocked"); setTab("tasks"); }} style={{ fontSize: 11, fontWeight: 700, background: "rgba(180,83,9,0.15)", color: "#FB923C", border: "1px solid rgba(180,83,9,0.3)", borderRadius: 6, padding: "3px 10px", whiteSpace: "nowrap", cursor: "pointer", fontFamily: C.font }}>
                🚫 {totalBlocked} blocked
              </button>
            )}
            {hasLoaded && (
              <span style={{ fontSize: 11, fontWeight: 600, color: "#475569", marginLeft: 4, whiteSpace: "nowrap" }}>
                {projects.length} active projects
              </span>
            )}
          </div>

          {updatedAt && (
            <span style={{ fontSize: 10, color: "#475569", whiteSpace: "nowrap" }}>
              Updated {new Date(updatedAt).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit" })}
            </span>
          )}

          {/* Signed-in user */}
          {session?.user && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
              {session.user.image
                ? <img src={session.user.image} alt="" style={{ width: 28, height: 28, borderRadius: "50%", border: "2px solid rgba(255,255,255,0.15)" }} />
                : <div style={{ width: 28, height: 28, borderRadius: "50%", background: "#1A56DB", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, color: "#fff" }}>
                    {(session.user.name ?? session.user.email ?? "?")[0].toUpperCase()}
                  </div>
              }
              {/* Hover shows the email the SESSION carries, which is what every
                  email-based gate (e.g. PTO_APPROVER_EMAILS) compares against.
                  Google's OIDC `email` claim is the account's PRIMARY address — signing
                  in via a Workspace alias yields a different value than the user typed,
                  so "my access is missing" is otherwise undiagnosable from the browser. */}
              <span
                title={session.user.email ?? undefined}
                style={{ fontSize: 11, color: "#94A3B8", maxWidth: 120, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
              >
                {session.user.name ?? session.user.email}
              </span>
              <button
                onClick={() => signOut({ callbackUrl: "/login" })}
                style={{ background: "none", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 6, padding: "3px 9px", fontSize: 11, color: "#64748B", cursor: "pointer", fontFamily: C.font }}
              >
                Sign out
              </button>
            </div>
          )}

          <button
            onClick={refresh}
            disabled={loading}
            style={{
              background: loading ? "rgba(255,255,255,0.05)" : "linear-gradient(135deg, #1A56DB, #2563EB)",
              color: "#fff", border: loading ? "1px solid rgba(255,255,255,0.1)" : "none",
              borderRadius: 8, padding: "7px 16px", fontSize: 12, fontWeight: 700,
              cursor: loading ? "not-allowed" : "pointer", fontFamily: C.font,
              display: "flex", alignItems: "center", gap: 6, flexShrink: 0,
              boxShadow: loading ? "none" : "0 2px 8px rgba(26,86,219,0.4)",
              transition: "opacity 0.15s",
            }}
          >
            {loading ? (
              <>
                <span style={{ display: "inline-block", width: 10, height: 10, border: "2px solid rgba(255,255,255,0.4)", borderTopColor: "#fff", borderRadius: "50%", animation: "spin 0.8s linear infinite" }} />
                Loading…
              </>
            ) : "↻ Refresh Data"}
          </button>
          <a
            href="https://3550424.app.netsuite.com/app/accounting/transactions/time/weeklytimebill.nl"
            target="_blank"
            rel="noopener noreferrer"
            style={{
              padding: "8px 18px", borderRadius: 8, fontSize: 13, fontWeight: 700,
              background: "rgba(255,255,255,0.08)", color: "#F1F5F9",
              border: "1px solid rgba(255,255,255,0.15)",
              textDecoration: "none", whiteSpace: "nowrap",
              display: "flex", alignItems: "center", gap: 6,
              transition: "background 0.15s",
            }}
            onMouseEnter={e => (e.currentTarget.style.background = "rgba(255,255,255,0.14)")}
            onMouseLeave={e => (e.currentTarget.style.background = "rgba(255,255,255,0.08)")}
          >
            ⏱ Enter Time
          </a>
        </div>

      </header>

      {/* ── Sidebar ───────────────────────────────────────────────────────── */}
      <nav style={{
        position: "fixed", top: 60, left: 0, bottom: 0,
        width: sidebarOpen ? 220 : 52,
        background: "linear-gradient(180deg, #1E3D6E 0%, #1A3460 100%)",
        borderRight: "1px solid rgba(255,255,255,0.08)",
        zIndex: 90,
        transition: "width 0.22s ease",
        overflow: "hidden",
        display: "flex", flexDirection: "column",
      }}>
        {/* Toggle button */}
        <button
          onClick={() => setSidebarOpen(o => !o)}
          style={{
            display: "flex", alignItems: "center", justifyContent: sidebarOpen ? "flex-end" : "center",
            padding: sidebarOpen ? "12px 14px" : "12px 0",
            background: "none", border: "none", cursor: "pointer",
            borderBottom: "1px solid rgba(255,255,255,0.06)",
            color: "#ffffff", fontSize: 16, flexShrink: 0,
            transition: "color 0.15s",
          }}
          onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.color = "#93C5FD"; }}
          onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.color = "#ffffff"; }}
          aria-label={sidebarOpen ? "Collapse menu" : "Expand menu"}
        >
          {sidebarOpen ? "←" : "☰"}
        </button>

        {/* Nav items */}
        <div style={{ overflowY: "auto", overflowX: "hidden", flex: 1, padding: "6px 0" }}>
          {TABS.filter(t => {
            const email = session?.user?.email?.toLowerCase() ?? "";
            // Gate the tab on the SAME list the PTO APIs authorise against. A second
            // hardcoded copy here meant adding an approver to PTO_APPROVER_EMAILS granted
            // them the API but not the tab — access that looks broken rather than absent.
            if (t.id === "mgr-pto") return PTO_APPROVER_EMAILS.includes(email);
            // Cosmetic only — /api/cs/* enforces requireCsLayer() server-side, so
            // hiding the tab keeps risk data out of sight, not out of reach.
            if (t.id === "cs") return csLayer;
            return true;
          }).map(t => {
            const isActive = tab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                title={!sidebarOpen ? t.label : undefined}
                style={{
                  display: "flex", alignItems: "center",
                  gap: 10,
                  width: "100%",
                  padding: sidebarOpen ? "9px 14px" : "9px 0",
                  justifyContent: sidebarOpen ? "flex-start" : "center",
                  background: isActive ? "rgba(59,130,246,0.15)" : "none",
                  borderLeft: isActive ? "3px solid #3B82F6" : "3px solid transparent",
                  border: "none",
                  borderRight: "none",
                  color: isActive ? "#93C5FD" : "#ffffff",
                  fontSize: 12.5, fontWeight: isActive ? 700 : 500,
                  fontFamily: C.font, cursor: "pointer",
                  whiteSpace: "nowrap", textAlign: "left",
                  transition: "background 0.12s, color 0.12s",
                  flexShrink: 0,
                }}
                onMouseEnter={e => { if (!isActive) (e.currentTarget as HTMLButtonElement).style.background = "rgba(255,255,255,0.08)"; }}
                onMouseLeave={e => { if (!isActive) (e.currentTarget as HTMLButtonElement).style.background = "none"; }}
              >
                <span style={{ fontSize: 15, flexShrink: 0, width: sidebarOpen ? "auto" : 52, textAlign: "center" }}>{t.icon}</span>
                {sidebarOpen && <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{t.label}</span>}
                {sidebarOpen && t.id === "cases" && openCaseCount > 0 && (
                  <span title="Open cases" style={{ fontSize: 10, background: "rgba(59,130,246,0.2)", color: "#60A5FA", borderRadius: 10, padding: "1px 6px", fontWeight: 700, marginLeft: "auto" }}>
                    {openCaseCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* ── Main content ──────────────────────────────────────────────────── */}
      <div style={{ paddingLeft: sidebarOpen ? 220 : 52, transition: "padding-left 0.22s ease" }}>
      <main style={{ padding: "24px 28px" }}>

        {error && (
          <div style={{ background: C.redBg, border: `1px solid ${C.redBd}`, borderRadius: 10, padding: "12px 18px", marginBottom: 20, color: C.red, fontSize: 13, fontWeight: 500 }}>
            ⚠ {error}
          </div>
        )}

        {!hasLoaded && !loading && !error && tab !== "wiki" && tab !== "intake-ideas" && tab !== "service-requests" && tab !== "employee" && tab !== "mgr-pto" && (
          <div style={{ background: "#fff", borderRadius: 16, padding: "64px 24px", textAlign: "center", border: `1px solid ${C.border}`, boxShadow: "0 4px 24px rgba(0,0,0,0.06)" }}>
            <div style={{
              width: 64, height: 64, borderRadius: 16, margin: "0 auto 20px",
              background: "linear-gradient(135deg, #EBF5FF, #DBEAFE)",
              display: "flex", alignItems: "center", justifyContent: "center", fontSize: 28,
            }}>📊</div>
            <div style={{ fontWeight: 800, fontSize: 20, color: C.text, marginBottom: 8 }}>
              Loop Services — Project Dashboard
            </div>
            <div style={{ color: C.textSub, fontSize: 14, marginBottom: 28, maxWidth: 420, margin: "0 auto 28px" }}>
              Real-time project health, task tracking, and resource allocation across all active NetSuite implementations.
            </div>
            <button onClick={refresh} style={{ background: "linear-gradient(135deg, #1A56DB, #2563EB)", color: "#fff", border: "none", borderRadius: 10, padding: "12px 32px", fontSize: 14, fontWeight: 700, cursor: "pointer", fontFamily: C.font, boxShadow: "0 4px 14px rgba(26,86,219,0.35)" }}>
              ↻ Load Live Data
            </button>
          </div>
        )}

        {/* Projects */}
        {hasLoaded && tab === "projects" && (() => {
          const external = projects.filter(p => !p.isInternal);
          // The list the Active Projects table and its filters work on.
          const listed   = apScope === "support" ? support.projects : external;
          const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));
          const pmOptions   = uniq(listed.map(p => p.pm).filter(pm => pm !== "—"));
          const typeOptions = uniq(listed.map(p => p.projectType));
          // The Project list follows the PM and Type picks.
          const byPmType = listed.filter(p => (!apPm || p.pm === apPm) && (!apType || p.projectType === apType));
          const shown    = apProject ? byPmType.filter(p => p.id === apProject) : byPmType;
          const filtered = !!(apPm || apType || apProject);
          const tabBtn = (scope: "delivery" | "support" | "metrics", label: string) => (
            <button
              key={scope}
              onClick={() => {
                if (scope === apScope) return;
                setApScope(scope);
                // Filter values belong to one list; carrying them over would
                // leave a PM or project picked that the other list doesn't have.
                // Projects and Metrics share the Implementation/Service list.
                if (scope === "support" || apScope === "support") { setApPm(""); setApType(""); setApProject(null); }
              }}
              style={{
                fontSize: 14, fontWeight: 700, padding: "6px 2px", background: "none", border: "none",
                borderBottom: `2px solid ${apScope === scope ? C.blue : "transparent"}`,
                color: apScope === scope ? C.blue : C.textSub, cursor: "pointer", fontFamily: C.font,
              }}
            >
              {label}
            </button>
          );
          const selStyle: React.CSSProperties = {
            fontSize: 12, padding: "4px 8px", borderRadius: 5, border: `1px solid ${C.border}`,
            background: C.surface, color: C.text, fontFamily: C.font, maxWidth: 260,
          };
          const lblStyle: React.CSSProperties = {
            fontSize: 11, fontWeight: 700, color: C.textSub, textTransform: "uppercase", marginRight: 6,
          };
          // A PM/Type change that rules out the picked project clears it.
          const keepsProject = (pm: string, type: string) =>
            !apProject || listed.some(p => p.id === apProject && (!pm || p.pm === pm) && (!type || p.projectType === type));
          return (
          <>
            <KpiCards projects={external} />
            <AiInsights projects={external} />
            <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", marginBottom: 24, overflow: "hidden" }}>
              <div style={{ padding: "16px 22px", borderBottom: `1px solid ${C.border}`, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
                  {tabBtn("delivery", "Implementation/Service projects")}
                  {tabBtn("support", "Support projects")}
                  {tabBtn("metrics", "Metrics/KPIs")}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                  {/* No PM filter on Support — that list has no PM column. */}
                  {apScope !== "support" && (
                    <div style={{ display: "flex", alignItems: "center" }}>
                      <label style={lblStyle}>PM</label>
                      <select value={apPm} style={selStyle} onChange={e => {
                        setApPm(e.target.value);
                        if (!keepsProject(e.target.value, apType)) setApProject(null);
                      }}>
                        <option value="">All</option>
                        {pmOptions.map(pm => <option key={pm} value={pm}>{pm}</option>)}
                      </select>
                    </div>
                  )}
                  <div style={{ display: "flex", alignItems: "center" }}>
                    <label style={lblStyle}>Type</label>
                    <select value={apType} style={selStyle} onChange={e => {
                      setApType(e.target.value);
                      if (!keepsProject(apPm, e.target.value)) setApProject(null);
                    }}>
                      <option value="">All</option>
                      {typeOptions.map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                  <div style={{ display: "flex", alignItems: "center" }}>
                    <label style={lblStyle}>Project</label>
                    <select value={apProject ?? ""} style={selStyle}
                      onChange={e => setApProject(e.target.value ? parseInt(e.target.value) : null)}>
                      <option value="">All</option>
                      {[...byPmType].sort((a, b) => a.label.localeCompare(b.label)).map(p => (
                        <option key={p.id} value={p.id}>{p.label}</option>
                      ))}
                    </select>
                  </div>
                  {filtered && (
                    <button
                      onClick={() => { setApPm(""); setApType(""); setApProject(null); }}
                      style={{ fontSize: 11, background: "none", border: "none", color: C.blue, cursor: "pointer", fontFamily: C.font, padding: 0 }}
                    >
                      Clear
                    </button>
                  )}
                  <div style={{ fontSize: 12, color: C.textSub }}>
                    {filtered ? `${shown.length} of ${listed.length} projects` : `${listed.length} projects`}
                  </div>
                </div>
              </div>
              {apScope === "metrics" ? (
                <ProjectMetrics projects={shown} phases={phases} />
              ) : apScope === "support" && support.loading ? (
                <div style={{ padding: "28px 22px", fontSize: 13, color: C.textSub }}>Loading support projects…</div>
              ) : apScope === "support" && support.error ? (
                <div style={{ padding: "16px 22px", fontSize: 13, color: C.red, display: "flex", alignItems: "center", gap: 12 }}>
                  {support.error}
                  <button onClick={loadSupport} style={{ fontSize: 12, background: "none", border: "none", color: C.blue, cursor: "pointer", fontFamily: C.font, padding: 0 }}>
                    Retry
                  </button>
                </div>
              ) : (
                <ProjectTable
                  // Keyed so switching tabs remounts it with that variant's default sort.
                  key={apScope}
                  variant={apScope}
                  // Already loaded by Refresh Data for the Cases/Tasks tabs; the
                  // Support list counts each project's open ones from it.
                  cases={cases}
                  projects={shown}
                  phases={phases}
                  // The table hands back the (filtered) list it was given, so merge it
                  // into the full list by id — replacing it would drop every project
                  // the filters (and the internal exclusion) are hiding.
                  onProjectsChange={updated => {
                    const byId  = new Map(updated.map(u => [u.id, u]));
                    const merge = (ps: Project[]) => ps.map(p => byId.get(p.id) ?? p);
                    if (apScope === "support") setSupport(s => ({ ...s, projects: merge(s.projects) }));
                    else setData(d => ({ ...d, projects: merge(d.projects) }));
                  }}
                />
              )}
            </div>
            <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", marginBottom: 24, overflow: "hidden" }}>
              <div style={{ padding: "16px 22px", borderBottom: `1px solid ${C.border}` }}>
                <div style={{ fontWeight: 700, fontSize: 15, color: C.text }}>Time Entries</div>
              </div>
              <TimeEntries projects={external} />
            </div>
          </>
          );
        })()}

        {/* Tasks */}
        {hasLoaded && tab === "tasks" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", padding: "20px 22px" }}>
            <TaskCommandCenter
              projects={msaTasks.projects.length ? [...projects, ...msaTasks.projects] : projects}
              // Accepts the updater form as well as a plain array: the inline
              // ClickUp status dropdown writes twice per edit (optimistic, then
              // whatever ClickUp reports back), and resolving both against the
              // render-time array would make the second discard the first.
              // Applied to each list separately, so an edit to an MSA project's
              // task lands in msaTasks and never leaks into data.projects.
              onProjectsChange={updated => {
                if (typeof updated === "function") {
                  setData(d => ({ ...d, projects: updated(d.projects) }));
                  setMsaTasks(s => ({ ...s, projects: updated(s.projects) }));
                } else {
                  const msaIds = new Set(msaTasks.projects.map(p => p.id));
                  setData(d => ({ ...d, projects: updated.filter(p => !msaIds.has(p.id)) }));
                  setMsaTasks(s => ({ ...s, projects: updated.filter(p => msaIds.has(p.id)) }));
                }
              }}
              initialTab={taskSubTab}
              cases={cases}
              casesError={casesError}
            />
          </div>
        )}

        {/* Resources */}
        {hasLoaded && tab === "resources" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", padding: "20px 22px" }}>
            <ResourceAllocation allocations={allocations} consultantRoster={consultantRoster} />
          </div>
        )}

        {/* Delivery Time */}
        {tab === "delivery-time" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", padding: "20px 22px" }}>
            <DeliveryTimeArea />
          </div>
        )}

        {/* Time Analysis */}
        {tab === "time" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", padding: "20px 22px" }}>
            <TimeAnalysis />
          </div>
        )}

        {/* Manager Review */}
        {tab === "mgr-review" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", padding: "20px 22px" }}>
            <ManagerReview />
          </div>
        )}


        {/* My Work — task list with optional calendar split */}
        {hasLoaded && tab === "consultant" && (
          <div
            ref={splitContainerRef}
            style={{ display: "flex", flexDirection: "column", gap: 0, height: "calc(100vh - 148px)", minHeight: 500 }}
          >
            {/* Toggle bar */}
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 8, flexShrink: 0 }}>
              <button
                onClick={() => setShowCalendar(v => !v)}
                style={{
                  display: "flex", alignItems: "center", gap: 6,
                  background: showCalendar ? C.blue : C.surface,
                  color: showCalendar ? "#fff" : C.textMid,
                  border: `1px solid ${showCalendar ? C.blue : C.border}`,
                  borderRadius: 8, padding: "6px 14px", fontSize: 12, fontWeight: 600,
                  cursor: "pointer", fontFamily: C.font, transition: "all 0.15s",
                }}
              >
                📅 {showCalendar ? "Hide Calendar" : "Show Calendar"}
              </button>
            </div>

            {/* Content row */}
            <div
              style={{ display: "flex", flex: 1, overflow: "hidden", userSelect: splitDragging.current ? "none" : undefined }}
              onMouseMove={e => {
                if (!splitDragging.current || !splitContainerRef.current) return;
                const rect = splitContainerRef.current.getBoundingClientRect();
                const pct = Math.min(70, Math.max(25, ((e.clientX - rect.left) / rect.width) * 100));
                setSplitPct(pct);
              }}
              onMouseUp={() => { splitDragging.current = false; }}
              onMouseLeave={() => { splitDragging.current = false; }}
            >
              {/* Left: My Work */}
              <div style={{ width: showCalendar ? `${splitPct}%` : "100%", overflowY: "auto", background: C.bg, paddingRight: showCalendar ? 2 : 0, transition: "width 0.2s" }}>
                <ConsultantView projects={projects} cases={cases} />
              </div>

              {showCalendar && (
                <>
                  {/* Resize divider */}
                  <div
                    onMouseDown={() => { splitDragging.current = true; }}
                    style={{
                      width: 6, flexShrink: 0, cursor: "col-resize",
                      background: C.border, transition: "background 0.15s",
                      display: "flex", alignItems: "center", justifyContent: "center",
                    }}
                    onMouseEnter={e => { (e.currentTarget as HTMLDivElement).style.background = C.blue; }}
                    onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background = C.border; }}
                    title="Drag to resize"
                  >
                    <div style={{ width: 2, height: 32, borderRadius: 2, background: "currentColor", opacity: 0.4 }} />
                  </div>

                  {/* Right: Calendar */}
                  <div style={{ flex: 1, overflow: "hidden", background: "#fff", borderRadius: "0 12px 12px 0", border: `1px solid ${C.border}`, borderLeft: "none" }}>
                    <div style={{ padding: "10px 18px", borderBottom: `1px solid ${C.border}`, fontSize: 12, color: C.textSub }}>
                      📅 <strong style={{ color: C.text }}>Calendar</strong> — drag tasks from the left panel onto a time slot to schedule them
                    </div>
                    <CalendarView projects={projects} cases={cases} hideSidebar />
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Cases */}
        {hasLoaded && tab === "cases" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", padding: "20px 22px" }}>
            <div style={{ fontWeight: 700, fontSize: 15, color: C.text, marginBottom: 4 }}>Support Cases</div>
            <div style={{ fontSize: 12, color: C.textSub, marginBottom: 18 }}>Open cases from NetSuite — support desk manager view.</div>
            <CasesView cases={cases} error={casesError} onCaseUpdated={applyCaseUpdate} />
          </div>
        )}

        {/* Service Requests */}
        {tab === "service-requests" && (
          <ServiceRequestsShell />
        )}

        {/* Employee Leave */}
        {tab === "employee" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", padding: "24px 28px" }}>
            <EmployeeView />
          </div>
        )}

        {/* Cmd+K from anywhere. Renders nothing until opened. */}
        <GlobalSearch />

        {/* Customers — the CRM, the CS layer and the health-check grid, under
            one bar. Self-loading; independent of the header's Refresh Data
            button, like the Meetings tabs. `csLayer` decides which entries are
            OFFERED, never what any route will actually serve. */}
        {tab === "customers" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", padding: "24px 28px" }}>
            <CustomersArea csLayer={csLayer} />
          </div>
        )}

        {/* Project Management */}
        {hasLoaded && tab === "projectMgmt" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", padding: "20px 22px" }}>
            <PMView projects={projects} />
          </div>
        )}

        {/* Manager PTO (Zabe only) */}
        {tab === "mgr-pto" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", padding: "24px 28px" }}>
            <ManagerPTOView />
          </div>
        )}

        {/* Utilization (admin only) */}
        {hasLoaded && tab === "utilization" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", padding: "20px 22px" }}>
            <AdminUtilizationView />
          </div>
        )}

        {/* Intake Ideas — self-loading from NetSuite, independent of the refresh */}
        {tab === "intake-ideas" && <IntakeIdeasView />}

        {/* Wiki */}
        {tab === "wiki" && (
          <WikiView userEmail={session?.user?.email} />
        )}

        {/* Meetings — self-loading from Zoom, independent of the NetSuite refresh */}
        {tab === "meetings" && <MeetingsView />}

        {/* Fireflies Meetings — self-loading, independent of the NetSuite refresh */}
        {tab === "fireflies" && (
          <FirefliesMeetingsView
            // Remounted on a new target so the seeded search takes effect; the
            // key is stable otherwise, so ordinary tab switches do not refetch.
            key={navFocus?.kind === "meeting" ? navFocus.id : "fireflies"}
            initialSearch={navFocus?.kind === "meeting" ? navFocus.label : undefined}
          />
        )}

        {/* Calendar */}
        {tab === "calendar" && (
          <div style={{ background: "#fff", borderRadius: 12, border: `1px solid ${C.border}`, boxShadow: "0 2px 12px rgba(0,0,0,0.05)", overflow: "hidden" }}>
            <div style={{ padding: "14px 22px", borderBottom: `1px solid ${C.border}`, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: 15, color: C.text }}>Calendar</div>
                <div style={{ fontSize: 12, color: C.textSub, marginTop: 2 }}>Drag tasks and cases onto the calendar to schedule them as Google Calendar events.</div>
              </div>
              {!hasLoaded && (
                <button
                  onClick={refresh}
                  style={{ background: C.blueBg, color: C.blue, border: `1px solid ${C.blueBd}`, borderRadius: 7, padding: "5px 14px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: C.font }}
                >
                  Load Tasks First
                </button>
              )}
            </div>
            <CalendarView projects={projects} cases={cases} />
          </div>
        )}

      </main>
      </div>

      <style>{`
        @keyframes spin { to { transform: rotate(360deg); } }
        * { box-sizing: border-box; }
        ::-webkit-scrollbar { width: 6px; height: 6px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: #CBD5E1; border-radius: 3px; }
        ::-webkit-scrollbar-thumb:hover { background: #94A3B8; }
      `}</style>
    </div>
  );
}
