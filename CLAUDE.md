# Project: Loop Services – Project Health Dashboard

## Project Overview

This is an internal project management dashboard for **Loop Services** (a NetSuite Solution Partner). It is used by project managers to monitor the overall health of active client implementation projects in real time.

Data is pulled from two sources:
- **NetSuite** – project financials, budgets, actuals, resource allocation, billing milestones
- **ClickUp** – task progress, milestone status, open issues, team workload

The goal is to give PMs a single-pane-of-glass view of project health without needing to toggle between systems.

---

## Tech Stack

- **Framework**: Next.js 16 (App Router)
- **Language**: TypeScript
- **Styling**: Tailwind CSS + inline styles (design system via `C` constants)
- **Data Fetching**: SuiteQL (NetSuite REST API) + ClickUp REST API
- **State Management**: React hooks (`"use client"` pages, manual refresh pattern)
- **Charts**: Recharts (preferred) or Tremor
- **AI Insights**: Anthropic SDK (`claude-sonnet-4-6`)
- **Deployment**: Vercel
- **Fonts**: DM Sans (UI) + DM Mono (metrics/numbers) via Google Fonts

---

## Deployment

- **GitHub repo**: `https://github.com/zrs1980/DeliveryDashboard`
- **App directory**: `C:\Claude Projects\delivery-dashboard`
- **Deployed on**: Vercel (auto-deploys from `main` branch)
- **Data refresh**: Manual — "Refresh Data" button in the header triggers `/api/projects` and `/api/reports/phase-rag` in parallel

### Environment Variables (set in Vercel dashboard + local `.env.local`)

| Variable | Description |
|---|---|
| `NETSUITE_ACCOUNT_ID` | `3550424` |
| `NETSUITE_CONSUMER_KEY` | From NS integration record |
| `NETSUITE_CONSUMER_SECRET` | From NS integration record |
| `NETSUITE_TOKEN_ID` | From NS access token |
| `NETSUITE_TOKEN_SECRET` | From NS access token |
| `CLICKUP_API_TOKEN` | From ClickUp Settings → Apps |
| `CLICKUP_TEAM_ID` | ClickUp workspace team ID |
| `ANTHROPIC_API_KEY` | From console.anthropic.com |
| `SLACK_BOT_TOKEN` | Bot token. Needs `chat:write` (+ optional `chat:write.public`) and `canvases:write` |
| `SLACK_DEFAULT_CHANNEL` | Fallback channel for `chat.postMessage` (default `#service-request`) |
| `SLACK_WEEKLY_CANVAS_ID` | Fallback canvas, used **only** when a project has no `custentity_slack_canvas_id` |
| `FIREFLIES_API_KEY` | Fireflies → Settings → Developer Settings (Fireflies Meetings tab) |
| `GOOGLE_SA_KEY_JSON` | Whole service-account JSON key (or base64 of it) — Drive access via domain-wide delegation |
| `GOOGLE_SA_IMPERSONATE_USER` | Fallback Workspace address to impersonate when no signed-in user |
| `GOOGLE_CUSTOMER_ROOT_FOLDER_ID` | Optional override for the Drive customer root |
| `ZOOM_ACCOUNT_ID` | From the Server-to-Server OAuth app (Meetings tab) |
| `ZOOM_CLIENT_ID` | From the Server-to-Server OAuth app |
| `ZOOM_CLIENT_SECRET` | From the Server-to-Server OAuth app |
| `SUPABASE_URL` | Supabase project URL — wiki, PM tasks, portal, status reports |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side Supabase key. All internal `pm_*` tables are service-role only (no RLS); only `portal-schema.sql` uses RLS, since the portal is reached with the anon key |

> ⚠️ After adding/changing env vars in Vercel you **must redeploy** — Vercel does not pick up new variables on existing deployments automatically.

---

## Key Data Sources

### NetSuite
- **Auth**: OAuth 1.0a (Token-Based Authentication)
- **Endpoint**: SuiteQL via `/services/rest/query/v1/suiteql`
- **Account ID**: `3550424`
- **Base URL**: `https://3550424.suitetalk.api.netsuite.com`
- Key entities: `job` (projects), `jobtype`, `transaction` (actuals), `projectbudget`, `projecttask`, `timebill`, `employee`, `vendorbill`

### ClickUp
- **Auth**: Bearer token via `Authorization` header
- **Base URL**: `https://api.clickup.com/api/v2`
- Key endpoints: `/team/{team_id}/task`, `/list/{list_id}/task`, `/task/{task_id}`, `/space/{space_id}`

---

## Dashboard Sections & Metrics

### 1. Portfolio Overview (Landing Page)
- List of all active projects with health status indicators (Green / Amber / Red)
- Project status (On Track / At Risk / Critical) set by hand by the PM — see "Project Status"
- Quick filters: by PM, by client, by status, by project type

### 2. Project Detail Page
Each project card/page should show:

**Financial Health**
- Budget vs Actual spend (from NetSuite `projectbudget` + `timebill`/`vendorbill`)
- Burn rate trend (weekly/monthly)
- Remaining budget %
- Forecasted completion cost

**Schedule Health**
- % tasks complete (from ClickUp)
- Milestones: upcoming, overdue, completed
- Days ahead / behind schedule
- Open blockers / overdue tasks count

**Resource Health**
- Assigned consultants and their billable hours this period (from NetSuite `timebill`)
- Utilization rate per resource

**Client Sentiment** *(manual field, optional)*
- Last updated rating (Good / Neutral / At Risk)
- Notes field

---

## Project Types (Loop Services Context)

NetSuite `jobtype` field:
- `1` → **Implementation** — full or phased NetSuite ERP rollout
- `2` → **Service** — scoped service engagements, optimization, or MRP work

Implementation projects typically run through the standard 5-phase structure (Planning & Design → Config & Testing → Training & UAT → Readiness → Go Live). Service projects may have a different or abbreviated phase structure.

Some implementations are delivered as:
- **Bolt-On** — Loop ERP customization layered onto existing NetSuite (e.g. Sortera)
- **Partner** — delivered through a global partner (e.g. Australia/Team Blue Sky)
- **Full Implementation** — end-to-end NetSuite ERP

Tag projects accordingly in the UI if this distinction is available (e.g. via a custom field or naming convention). The `jobtype` enum alone does not distinguish between these sub-types.

---

## NetSuite SuiteQL Patterns

Always use parameterized queries. Common query patterns:

```sql
-- Active projects (In Progress only)
-- NOTE: Use custentity_project_golive_date (not enddate) as the project deadline.
--       Use custentity_ceba_project_budget_hours (not projectbudget) for budget hours.
SELECT
  id,
  entityid,
  companyname,
  startdate,
  custentity_project_golive_date       AS golive_date,   -- project end / deadline date
  entitystatus,
  jobtype,
  custentity20                         AS clickup_url,
  custentity_ceba_project_budget_hours AS budget_hours,
  custentity_project_remaining_hours   AS remaining_hours
FROM job
WHERE entitystatus = 2   -- 2 = "In Progress"
ORDER BY custentity_project_golive_date ASC

-- Filter by job type when needed:
--   jobtype = 1 → "Implementation"
--   jobtype = 2 → "Service"

-- Active Implementation projects only
SELECT id, entityid, companyname,
       custentity_project_golive_date       AS golive_date,
       custentity20                         AS clickup_url,
       custentity_ceba_project_budget_hours AS budget_hours,
       custentity_project_remaining_hours   AS remaining_hours
FROM job
WHERE entitystatus = 2 AND jobtype = 1

-- Hours summary per project (primary budget data source)
SELECT
  id,
  entityid,
  custentity_ceba_project_budget_hours                                           AS budget_hours,
  custentity_project_remaining_hours                                             AS remaining_hours,
  custentity_ceba_project_budget_hours - custentity_project_remaining_hours      AS hours_consumed
FROM job
WHERE id = ?

-- ✅ VERIFIED WORKING (March 2026): Timebill hours by employee per project
-- IMPORTANT: Use tb.customer (NOT tb.job) to reference the project.
--            Do NOT JOIN to the employee table — it is not accessible via SuiteQL.
--            Instead, return tb.employee as a raw ID and map to names using the EMPLOYEES constant.
SELECT tb.employee, tb.customer AS project_id, SUM(tb.hours) AS total_hours
FROM timebill tb
WHERE tb.customer IN (?, ?, ?)   -- pass project internal IDs
GROUP BY tb.customer, tb.employee
ORDER BY tb.customer, total_hours DESC

-- ✅ VERIFIED WORKING (July 2026): Phase-level budget and actuals from projecttask
-- WARNING: tasktype, startdate, enddate, and percentcomplete are NOT exposed in SuiteQL.
--          Only use the fields below — anything else will return a "NOT_EXPOSED" error.
-- IMPORTANT: Use pt.custeventceba_budget_hours for budgeted hours — NOT pt.estimatedwork.
--            estimatedwork is NetSuite's own scheduling-engine duration estimate and gets
--            silently recalculated whenever a task's start/end dates change (or NetSuite's
--            date-driven scheduling logic runs), drifting away from the PM-maintained budget.
--            custeventceba_budget_hours is the field that matches the "Budgeted Hours" column
--            shown in the NetSuite Project Tasks/Milestones UI and is not date-driven.
SELECT
  pt.id                          AS phase_id,
  pt.project                     AS project_id,
  pt.title                       AS phase_name,
  pt.custeventceba_budget_hours  AS budgeted_hours,
  pt.actualwork                  AS actual_hours,
  pt.status                      AS phase_status
FROM projecttask pt
WHERE pt.project = ?
ORDER BY pt.id ASC
-- Note: Without tasktype filtering, results include both phase rows and individual task rows.
-- Distinguish phases by title pattern (e.g. titles containing "Phase", "PHASE", or known phase names).
```

### AI Insights Panel — Prompt Templates

The dashboard uses `claude-sonnet-4-6` via the Anthropic API. Use these prompt structures:

**Single project mode:**
```
You are a senior NetSuite implementation PM advisor. Review this project status and provide:
(1) a 2-sentence risk summary calling out the most critical issues by name, then
(2) 'Recommended Next Steps:' as 4 bullet points, each starting with an action verb. Be specific.

Project: {label}
Health: {health.toUpperCase()} (score {score}/100), SPI: {spi}
Progress: {pct}% | Burn: {burnRate}% | Budget gap: {budgetGap}%
Hours: {actual}h logged / {totalH}h budget | {rem}h remaining
End date: {end} ({daysLeft})
Blocked tasks: {blocked task names or "None"}
Awaiting client: {clientPending task names or "None"}
Open milestones: {open milestone names or "None"}
```

**Portfolio mode (all projects):**
```
You are a senior NetSuite PM advisor. Review this portfolio of active projects and provide:
(1) a 2-3 sentence cross-portfolio risk assessment naming the top 2 risks, then
(2) 'Priority Next Steps:' as 4-5 bullet points prioritized by urgency, naming specific projects and people. Be direct.

{for each project: "{label}: {health} health, SPI {spi}, {pct}% done, {daysLeft}, {N} blocked, {N} client-pending"}
```

Render the response by splitting on newlines: bullet lines (starting with `-`, `•`, `*`, or digits) get a `→` prefix in blue (`#60A5FA`). Lines ending with `:` or wrapped in `**` are rendered as section headers.

---

## NetSuite Custom Field Reference

| Field ID | Label | Type | Notes |
|---|---|---|---|
| `custentity10` | CEBA Employee Category | List | On the `employee` record. **The field that decides who counts as a consultant**: `1` Consulting · `2` PMO · `3` Managed Services · `4` Sales and Marketing · `5` Back Office · `6` Management · `7` Product · `8` Support · `9` Consulting Manager. `1`, `2`, `8` and `9` (`CONSULTANT_CATEGORY_IDS` in `lib/roster.ts`) drive Delivery Time, Resource Allocation → Forecast, Manager PTO, the SR quota scorecard and every assignee picker. Blank or wrong is the single most common reason a new hire is invisible — see `docs/onboarding-consultant.md`. |
| `custentity20` | ClickUp URL | Text | Full URL of the linked ClickUp space/list. Parse to extract the List or Space ID for API calls. |
| `custentity_ceba_project_budget_hours` | Budget Hours | Number | **Primary source for total budgeted hours.** Always use this field — do NOT derive budget hours from `projectbudget` or the standard `enddate` field. |
| `custentity_project_remaining_hours` | Remaining Hours | Number | Hours remaining on the project (manually maintained by PM). **Can be severely out of date** — always cross-check against timebill actuals and flag discrepancies in the UI. |
| `custentity_project_golive_date` | Go-Live Date | Date | **Primary source for the project end/deadline date.** Use this instead of the standard `enddate` field everywhere in the dashboard — for overdue calculations, days-remaining display, and phase RAG timeline logic. |
| `custentity_ceba_is_billable` | Billable (project-level) | Checkbox | **Primary source for whether a project's allocated time counts as billable.** ✅ Available in SuiteQL on `job` (verified July 2026). Never infer billability from `jobtype` — several Implementation/Service projects are flagged non-billable, and non-standard types (e.g. Managed Services Agreement) are billable. |
| `isutilizedtime` / `isproductivetime` | Classify time as Utilized / Productive | Checkbox | **Primary source for the Utilized and Productive classifications** (standard `job` fields, Preferences tab). ✅ Available in SuiteQL on `job` (verified July 2026) — no REST Record call needed. Never derive these from `jobtype`: internal projects like `159 Training/Certification` are Productive but not Utilized, and `268 Managed Services Agreement` is both despite its non-standard type. |
| `custeventceba_budget_hours` | Budget Hours (task/phase-level) | Number | **Primary source for phase/task budgeted hours** on the `projecttask` record — matches the "Budgeted Hours" column in the NetSuite Project Tasks/Milestones UI. Do NOT use `projecttask.estimatedwork` for this — that field is NetSuite's own scheduling-engine duration estimate and gets silently recalculated whenever a task's start/end dates change, drifting away from the real budget. |
| `custbody5` | Opportunity Type | List | On the `transaction` (Opportunity) record. Read via `BUILTIN.DF(t.custbody5)` for the label, e.g. `"NetSuite Licenses"`. Drives the Nurturing-pipeline exclusion — see `NURTURING_EXCLUDED_TYPES` in `/api/service-requests`. |
| `defaultbillingaddress` / `defaultshippingaddress` | Address (customer) | Reference | **An ID, not text** — reads as e.g. `11363`. Wrap in `BUILTIN.DF(...)` for the formatted multi-line block (`"Acme\n1061 Serpentine Ln\nPleasanton CA 94566"`). **There is no address table to join**: `customeraddressbook`, `entityaddress` and `entityaddressbook` all exist and are all EMPTY account-wide. Billing 90/180, shipping 86/180, identical on 80 of those. |
| `custentity_loop_escalation_log` | Escalation Log | Long Text | On `job`. JSON array of `{num, date, issue, raisedBy, wentTo, outcome}`, one entry per time the project took its escalation path — the Projects tab's **Escalation log** column shows the count and opens `EscalationLogModal`. Same storage pattern as `custentity_loop_risk_log` (`lib/escalations.ts` mirrors `lib/risks.ts`); saves re-read the log server-side so concurrent edits don't overwrite each other. Created by hand in NetSuite — if missing, the pop-up shows the NetSuite error. |
| `custentity_loop_opportunity_log` | Opportunities Log | Long Text | On `job`. JSON array of `{num, date, submittedBy, opportunity, value, solution, status, noodleSr}` behind the Projects tab's **Opportunities Log** column (`OpportunityLogModal`), on **both** the Implementation/Service and Support lists. Same storage pattern as the escalation log (`lib/opportunities.ts`). Statuses come from `OPPORTUNITY_STATUSES` (To review · Approved (SR pending) · Rejected · SR created in Noodle); new entries are forced to To review, and `noodleSr` is kept only on SR created in Noodle; a stored status not in that list reads back as the first one. Unrelated to CRM deals and NetSuite Opportunity transactions. Created by hand in NetSuite — if missing, the pop-up shows the NetSuite error. |
| `custevent_authorized_contact` | Authorized contact | Checkbox | On `supportcase`. Ticked = the case was submitted by an authorized contact. The Support projects list's **Non-authorized cases** column counts each project's OPEN cases where it is not ticked (never-ticked included, so test `=== 'T'`). Read by `/api/cases` in its own query: if it fails, cases still load with `authorizedContact: null` and the column shows `?` rather than counting everything as non-authorized. |
| `customrecord_loop_intake_idea` | Intake Idea | Custom record type | One record per idea on the **💡 Intake Ideas** tab (`IntakeIdeasView`, `/api/intake-ideas`, `lib/intake-ideas.ts`). Name = idea name; fields `custrecord_loop_idea_date` (Date), `custrecord_loop_idea_customer` (List/Record → Customer; empty = raised by the delivery team), `custrecord_loop_idea_submitted_by` (Free-Form Text), `custrecord_loop_idea_user_story` (Long Text, shown as **Business case** — the idea described regardless of role; the field id still says user_story, do not rename it) / `custrecord_loop_idea_dod` (Long Text), `custrecord_loop_idea_priority` (Free-Form Text, `IDEA_PRIORITIES` High · Medium · Low; unknown values read as Medium), `custrecord_loop_idea_status` (Free-Form Text, `IDEA_STATUSES` To Review · In Review · Approved to include in Jira board · Added in Jira Board · Rejected; new ideas forced to To Review server-side, unknown values read as To Review), `custrecord_loop_idea_jira_link` (Free-Form Text, kept only on Added in Jira Board) and `custrecord_loop_idea_rejection` (Long Text, kept only on — and required by — Rejected). A custom record rather than a JSON log because ideas are not tied to a project. Created by hand in NetSuite — if missing, the tab shows the NetSuite error. **Every NEW idea (not edits) emails `NEW_IDEA_RECIPIENTS` in `app/api/intake-ideas/route.ts`** (rodrigo@loopservices.co, andrea@looperp.ai), sent from the submitter's own Gmail via `sendAsUser`; a failed send never fails the save, it comes back as `warning` and shows as an amber bar on the tab. |
| `custentity_slack_canvas_id` | Slack Canvas ID | Text | **Per-project Slack canvas** that "Post to Slack" writes to. Queried in `fetchActiveProjects`, surfaced as `Project.slackCanvasId`, passed `TaskCommandCenter` → `PostToSlackModal` → `/api/slack/canvas`. When empty the post silently falls back to the `SLACK_WEEKLY_CANVAS_ID` env var — so a PM can end up writing to the workspace default without realising. |

### Enum Lookups

**`entitystatus`** — project status:
| Value | Label |
|---|---|
| `2` | In Progress ← **filter active projects with this value** |

> Always filter by `entitystatus = 2` for active projects. Do not filter by a text `status` field.
> The `job` record does NOT have a `status` field in SuiteQL — only `entitystatus`. Querying `status` will return a "Field not found" error.

**`jobtype`** — project type:
| Value | Label |
|---|---|
| `1` | Implementation |
| `2` | Service |

### Deriving ClickUp IDs from `custentity20`

The `custentity20` field contains a full ClickUp URL, e.g.:
`https://app.clickup.com/9012345678/v/l/abc123def`

Parse the URL to extract the List ID (last path segment). Example helper:

```typescript
function extractClickUpListId(url: string): string | null {
  if (!url) return null;
  const match = url.match(/\/l\/([a-z0-9]+)/i);
  return match ? match[1] : null;
}
```

Always handle `custentity20` being null or empty — not all projects will have a ClickUp link.

---

## ClickUp API Patterns

```javascript
// Fetch tasks for a list
GET /api/v2/list/{list_id}/task?include_closed=true&subtasks=true

// Key fields to extract
task.status.status        // e.g., "in progress", "blocked", "complete"
task.due_date             // Unix ms timestamp
task.assignees            // array of user objects
task.tags                 // use for milestone tagging
task.time_estimate        // estimated effort in ms
task.time_spent           // logged time in ms
```

Map ClickUp statuses to health signals:
- `blocked` → Red flag
- `overdue` (due_date < now && status != complete) → Amber/Red
- `in review` / `in progress` → Normal
- `complete` → Green

---

## Project Status — set by hand

The On Track / At Risk / Critical status on the Projects tab is **chosen by the PM**, not computed. It is a dropdown on each row (`HealthSelect` in `components/health/HealthBadge.tsx`) that PATCHes `/api/projects/[id]/status`, which writes the NetSuite project field **`custentity_loop_internal_status`** — a List/Record field on `customlist_project_internal_statuses` with values **On Track · At Risk · Critical · On Hold · Not set**. On Hold (`"hold"`) is grey, not RAG — paused is not a health judgement — sorts after On Track, and the weekly report treats it like unset (carries last week forward, asks the PM to confirm).

- `Project.health` is `"green" | "yellow" | "red" | "hold" | "unset"`. **An empty field or "Not set" = `"unset"`, shown as a grey "Not set"** — never defaulted to green, so nothing looks healthy by accident.
- **List values are matched by NAME, not internal id** (`PROJECT_STATUS_NAMES` in `lib/netsuite.ts`). Renaming a value in NetSuite breaks the mapping; reordering or re-creating it does not.
- The status is read in its own query (`fetchProjectStatuses`), not in `fetchActiveProjects`, so if the field is missing every project reads "Not set" rather than the Projects tab failing.
- Not stored in Supabase: the Supabase project is not accessible to the current team.
- The weekly status report takes its overall status from this; when unset it carries last week's report forward (else On Track) and the status reason says to confirm it.

> Replaced November 2026. The old `calcHealthScore` (score 0–100 from overdue go-live, budget gap, SPI and low runway) ran on the hand-maintained `custentity_project_remaining_hours` and equal-weighted ClickUp task counts, and is gone along with `Project.score`. Do not reintroduce a computed status.

**Key derived metrics** (still computed and shown, but no longer feed the status):
- `burnRate` = `actual / (actual + rem)` — what fraction of total hours have been consumed
- `spi` = `pct / burnRate` — SPI < 1.0 means burning hours faster than making progress
- `budgetGap` = `burnRate - pct` — positive = over-burning; > 20% is critical

---

## Design System & Color Tokens

Use the following exact color palette consistently. Define these as CSS variables or a constants object (`C`) at the top of the app:

```typescript
const C = {
  // Layout
  bg:        "#EEF1F5",   // page background
  surface:   "#FFFFFF",   // cards / panels
  alt:       "#F7F9FC",   // alternate row / subtle bg

  // Borders
  border:    "#E2E5EA",
  mid:       "#C9CDD4",

  // Text
  text:      "#0D1117",   // primary
  textMid:   "#4A5568",   // secondary
  textSub:   "#8A95A3",   // tertiary / labels

  // RAG — Green
  green:     "#0C6E44",
  greenBg:   "#E6F7F0",
  greenBd:   "#A7E3C4",

  // RAG — Amber
  yellow:    "#92600A",
  yellowBg:  "#FFF8E6",
  yellowBd:  "#F5D990",

  // RAG — Red
  red:       "#C0392B",
  redBg:     "#FEF0EF",
  redBd:     "#F5B8B5",

  // Accent — Blue (links, active nav, ClickUp buttons)
  blue:      "#1A56DB",
  blueBg:    "#EBF5FF",
  blueBd:    "#93C5FD",

  // Accent — Purple (milestones, NetSuite buttons)
  purple:    "#6B21A8",
  purpleBg:  "#F5F0FF",
  purpleBd:  "#C4B5FD",

  // Accent — Orange (client-pending tasks)
  orange:    "#B45309",
  orangeBg:  "#FFF7ED",
  orangeBd:  "#FCD38A",

  // Accent — Teal (supplied tasks)
  teal:      "#0D6E6E",
  tealBg:    "#E6F7F7",
  tealBd:    "#81D4D4",

  // Shadows
  sh:    "0 1px 3px rgba(0,0,0,0.05)",
  shMd:  "0 4px 14px rgba(0,0,0,0.07)",

  // Typography
  font:  "'DM Sans','Segoe UI',sans-serif",
  mono:  "'DM Mono','Fira Mono',monospace",   // use for numbers/metrics
};
```

**RAG helper functions** — use these consistently:
```typescript
const hColor = (h: string) => h === "green" ? C.green : h === "yellow" ? C.yellow : C.red;
const hBg    = (h: string) => h === "green" ? C.greenBg : h === "yellow" ? C.yellowBg : C.redBg;
const hBd    = (h: string) => h === "green" ? C.greenBd : h === "yellow" ? C.yellowBd : C.redBd;
```

---

## ClickUp Task Status Styles

Map ClickUp task statuses to these exact badge styles:

```typescript
const STATUS_STYLES = {
  "done":                  { bg:"#E6F7F0", color:"#0C6E44", bd:"#A7E3C4", label:"Done" },
  "in progress":           { bg:"#EBF5FF", color:"#1A56DB", bd:"#93C5FD", label:"In Progress" },
  "on hold":               { bg:"#FEF0EF", color:"#C0392B", bd:"#F5B8B5", label:"On Hold" },
  "new":                   { bg:"#F7F9FC", color:"#4A5568", bd:"#C9CDD4", label:"New" },
  "awaiting confirmation": { bg:"#FFF7ED", color:"#B45309", bd:"#FCD38A", label:"Awaiting" },
  "scheduled":             { bg:"#F5F0FF", color:"#6B21A8", bd:"#C4B5FD", label:"Scheduled" },
  "supplied":              { bg:"#E6F7F7", color:"#0D6E6E", bd:"#81D4D4", label:"Supplied" },
};
```

Tasks tagged as `blocked: true` or with status `"on hold"` → show a red **⚠ Blocked** badge.
Tasks tagged as `client: true` and not done/supplied → show an orange **👤 Client** badge.
Tasks tagged as `milestone: true` → show a purple **★ Milestone** badge.

---

## Navigation & Layout

**App header** (sticky, dark):
- Background: `#0D1117`, border-bottom: `#1E2A3A`
- Loop Services logo badge: blue (`#1A56DB`) pill, white bold text
- Title: "Project Management Dashboard", light (`#F1F5F9`)
- Version badge: dark muted pill

**Three top-level pages** (tab nav in header):
1. `📊 Portfolio Overview` — project health summary table + phase heatmap
2. `🗂️ Task Command Center` — task list with timeline/milestone/resource/blocked/client tabs
3. `👥 Resource Allocation` — weekly hours by consultant across projects

Active tab: blue background (`#1A56DB`), white text. Inactive: transparent, muted (`#64748B`).

**Page max-width**: 1400px, centered, 24px padding.

---

## Portfolio Overview Page

### Summary KPI Cards (top row)
Show these 5 cards before the project table:
| Card | Value | Color Logic |
|---|---|---|
| Active Projects | count of projects | blue accent |
| 🔴 Critical | count health = red | red if > 0 |
| 🟡 At Risk | count health = yellow | yellow if > 0 |
| ⚠ Blocked Tasks | total blocked across all projects | red if > 0 |
| 👤 Client Pending | total client-pending tasks | orange if > 0 |

### Project Summary Table
Columns: **Client — Project**, **PM**, **Type**, **Progress**, **Hours**, **SPI**, **Budget Gap**, **Go-Live Date**, **Links**

- **Progress**: progress bar (completion %) with a burn-rate marker line in red showing hours consumed %. Bar color = RAG color.
- **Hours**: `{actual}h / {total}h` in monospace, sub-text `{remaining}h left`
- **SPI** (Schedule Performance Index = `pct / burnRate`): monospace, green if ≥ 1.0, yellow if ≥ 0.85, red if < 0.85
- **Budget Gap** (`burnRate - pct`): monospace, red if > 15%, yellow if > 5%, green otherwise. Prefix `+` for over.
- **Go-Live Date**: sourced from `custentity_project_golive_date`. Bold date + sub-text days remaining (e.g. "2d left" or "3d overdue" in red). Never use the standard `enddate` field for this display.
- **Links**: stacked mini link buttons — purple "↗ NetSuite" and blue "↗ ClickUp"

NetSuite project link: `https://system.na1.netsuite.com/app/accounting/project/project.nl?id={projectId}`
ClickUp link: read from `custentity20` on the job record.

### Phase Completion Heatmap
A matrix of client/project rows × phase columns. Phases: `Phase 1`, `Phase 2`, `Phase 3`, `Phase 4`, `Phase 5`, `PM`.

Cell background based on average completion %:
- ≥ 90% → `#DCFCE7` (green)
- 50–89% → `#FEF9C3` (yellow)
- 1–49% active → `#FEE2E2` (red)
- 0% / not started → `#F3F4F6` (grey)
- No tasks for this phase → `—`

Legend: 🟢 ≥90% · 🟡 50–89% · 🔴 <50% active · ⬜ Not started

---

## Task Command Center Page

### AI Insights Panel
Dark gradient panel (`linear-gradient(135deg, #0F172A, #1A3052)`) at the top of the Task and Allocation views.
- Calls the Anthropic API (`claude-sonnet-4-6`) with structured project data
- Single-project mode (when a project is selected): 2-sentence risk summary + 4 bullet recommended next steps
- Portfolio mode (all projects): 2–3 sentence cross-portfolio risk assessment + 4–5 priority next steps
- Has a "↻ Refresh" button to regenerate
- Renders bullet points with `→` prefix in `#60A5FA`

### Filter Bar
Two dropdowns: **PROJECT** (all projects or a specific one) and **RESOURCE** (all or a specific consultant name). Show task count + done count on the right.

### Tab Bar (underline style)
- 📅 Timeline — tasks grouped into: Overdue / This Week / Next Week / Upcoming buckets
- ★ Milestones — milestone tasks only
- 👤 By Resource — tasks grouped by assigned Loop Services consultant
- ⚠ Blocked (N) — all blocked/on-hold tasks
- 🤝 Client (N) — tasks awaiting client action

Active tab: blue underline + blue text. Inactive: no underline, muted text.

### Task Card
- Status badge + optional Milestone / Blocked / Client badges
- Task name (bold, 13px)
- Project label sub-text
- Assignee chips (pill style, grey)
- Right side: "↗ ClickUp" (blue) and "↗ NetSuite" (purple) link buttons

---

## Resource Allocation View

Weekly allocation table showing hours per consultant per week, grouped by project.

- Columns: consultant name + one column per Mon-starting week
- Current week highlighted
- Hours shown in monospace; 0h cells are empty/grey
- Weeks pro-rate allocation hours across business days in the date range

### Week cells are editable in BOTH tables

The by-resource grid (Section 1) and the by-project table (Section 2) show the
same allocations from two directions, and only the second was editable — the
same allocation, the same week, two different answers to "can I change this".
Both now open an inline input on click.

- **One editor, not two.** The by-resource cells reuse `editingCell`,
  `editValue`, `handleSave` and the whole save path. A second mechanism would
  be a second set of rules about what a blank cell means and when a row is
  saving.
- **⚠ The edit identity includes `taskId`.** One employee can hold two rows on
  the same project under different tasks; without it both rows match the same
  `editingCell` and open an input simultaneously.
- **⚠ `CellEdit` must carry the three classification flags.** Inline creation
  builds an optimistic `NSAllocation` by hand, and omitting them leaves the new
  row `undefined` — excluded from every `=== true` filter, so a freshly added
  allocation reads as 0% Bill/Util/Prod until a refresh.
- A week with no allocation shows `+` rather than `—`: a dash you cannot act on
  is indistinguishable from one you can.
- **0h removes the week, it does not write a 0% record.** The allocation is
  trimmed, split around the week, or (if it covered only that week) deleted via
  `DELETE /api/resources/[id]`. Zeroing a row's only week drops the row off the
  grid, since the grid is built from allocation records. 0 on an empty cell is a no-op.
- **"+ Add project" under an expanded resource** lists every In Progress job
  (`GET /api/resources/projects`, any jobtype) the person has no untasked row on.
  Picking one adds an empty NEW row; nothing is written until hours go into a week,
  which creates the allocation through the normal `handleSave` create path. Once it
  saves, the real allocation renders and the NEW row drops away. NetSuite may refuse
  an allocation for someone who isn't a resource on that project — the error shows
  on the row.
- **Task-allocated projects (`TASK_ALLOCATION_PROJECT_IDS`, today only 18414 — the
  capacity placeholder)** take a second picker step: choose one of its tasks,
  "Project only", or type a name to create a task (`POST /api/resources/tasks`,
  which returns an existing task of the same name instead of duplicating). The
  allocation is then created with `projectTask`. Both the task GET and POST refuse
  any project outside that set. The task is created with REST field `project`
  (`company` is rejected: "Please enter a value for [project]").
- The first `NEAR_WEEKS` (4) week columns are tinted lavender (`nearWeekBg`) in
  both grids.

### Allocation bands — three, and only three

`allocationBand()` in `ResourceAllocation.tsx` is the **single** definition of what an allocation percentage means. It drives the KPI cards, the legend and every coloured cell.

| Band | Range | Colour |
|---|---|---|
| Over-allocated | > 80% | red |
| Optimal | 70–80% | green |
| Under-allocated | < 70% | amber |

- **It rounds before banding.** The grid prints whole percents, and 28h of a 40-hour week evaluates to `69.99999999999999` — banding the raw float would colour a cell reading "70%" as under-allocated. What is shown is what is coloured.
- **0% renders blank, not amber**, so the dense grid stays scannable — but the KPI cards still count it as under-allocated, because a consultant with no work is exactly that.
- **Never add a threshold at a call site.** This replaced a five-band cell scale (`>100 Over / 80–100 High / 70–79 Optimal / 50–69 Med / <50 Low`) whose KPI cards used a *third* set of cut-offs (`≥80 High / 20–79 Normal / <20 Light`). A consultant at 60% read "Normal" green on the card and "Med" amber in the grid directly beneath it. Cards and legend are now generated from `BAND_STYLE`/`BAND_ORDER`, so they cannot drift again.
- The Forecast tab's `ragFromGap` is a **different** scale (attainment against a utilization target, green/red only) and is deliberately not unified with this one — see "Forecast RAG".

### Week cell metrics

Every cell in the by-resource grid shows four rows, each as a % of a 40h week:

| Row | Meaning | Source |
|---|---|---|
| **Bill** | Billable | `custentity_ceba_is_billable` |
| **Util** | Utilized | `isutilizedtime` |
| **Prod** | Productive | `isproductivetime` |
| **Tot** | Total allocated | every allocation, regardless of flag |

All three classifications are read off the **NetSuite project (`job`) record** via `/api/resources`, which tests `=== "T"` (see the checkbox gotcha — SuiteQL omits never-set checkbox columns entirely). Bill is RAG-coloured against the allocation bands; Util/Prod are plain; Tot sits below a divider. All four render even at 0% so cells stay the same height and the grid scans cleanly column-to-column.

> The old cell showed **Bill / Int / Tot**, where "Int" was `projectType === "Internal"` — a jobtype-derived heuristic. Replaced July 2026.

### Project grouping — Customer Projects vs Internal, sub-grouped by type

Two top-level bands, each sub-grouped by the **raw NetSuite jobtype name**:

```
CUSTOMER PROJECTS          Implementation (4) · Service (2) · Managed Services Agreement (1)
  ● Implementation                 4 projects · 312.0h allocated
      Nautical — NetSuite Implementation      [B][U][P]   176h  74h  102h  +28h
  ● Service                        2 projects ·  88.0h allocated
  ● Managed Services Agreement     1 project  ·  40.0h allocated
INTERNAL
```

`NSAllocation.projectType` is the raw `BUILTIN.DF(job.jobtype)` string — **not** a collapsed enum. It used to be `"Implementation" | "Service" | "Internal"`, which silently bucketed Managed Services Agreement, Technical Services and Training into the internal band. Same convention as `/api/manager-review` and `TimeAnalysis`.

Helpers in `ResourceAllocation.tsx` own all of this:

| Helper | Purpose |
|---|---|
| `isCustomerProjectType(t)` | `t !== "" && t !== "internal"` — same rule as ManagerReview/TimeAnalysis |
| `projectGroupOf(t)` | → `"Customer Projects" \| "Internal"` |
| `projectTypeLabel(t)` | sub-group label; `""` → `"Unclassified"` |
| `compareProjectTypes(a,b)` | `TYPE_RANK` order first, then alphabetical, so a new NetSuite jobtype surfaces on its own rather than being hidden |
| `projectTypeTint(t)` / `projectTypeShort(t)` | chip colour and abbreviation (`Managed Services Agreement` → `MSA`) |
| `groupByProjectGroup` / `subGroupsByType` | the two grouping passes |
| `ClassChips` | shared B/U/P chips |

Sub-group headers only render when a band has more than one type; single-type bands show the type chip on the project row instead. Known NetSuite jobtype names live in `TYPE_TINT` / `TYPE_RANK` — a name not listed still renders, just with neutral styling and sorted last.

`CUSTOMER_WEEK_FLOOR` (30h) drives the "Need Xh" hint on the Customer Projects total row. It predates the merge, where it applied to Implementation alone; it now also counts Service and Managed Services Agreement hours, so it is easier to hit than it was.

### Forecast period filter

Periods: `week · next week · month · next month · quarter · WTD · MTD · QTD · custom`.

**Forward periods start today, not at the period start** (`FORWARD_PERIODS`: week,
next week, month, next month, quarter, custom). The tab answers "how much bench
does this person have left to allocate". It also has to: `/api/resources` only
returns allocations with `endDate >= SYSDATE`, so an allocation that ended earlier
in the period is missing and its days read as Bench — a fully booked consultant
showed 25.6h / 14% bench for December. The *TD periods are backward-looking, are
not clamped, and still have that gap. Selecting **Custom** reveals two date inputs plus a Reset (back to Monday-this-week → +4 weeks). `getPeriodBounds(period, today, customRange)` resolves all of them; `forecastData` depends on `customRange`.

Three guards, each surfaced in the UI rather than applied silently:

| Input | Behaviour |
|---|---|
| Either date empty | Falls back to the current week — "Pick both dates" hint |
| End before start | Clamps to a single day — red warning naming the day shown |
| Span > `MAX_CUSTOM_DAYS` (731) | Clamps the end — amber "Range capped" warning |

The span cap matters: `countWorkDays()` and `hoursInRange()` both walk the range a day at a time, so a mistyped year (`0202-01-01`) parses as a valid date and would mean ~600k iterations *per allocation* — enough to lock the browser.

**Parse date inputs with `parseISODate()`, never bare `new Date(iso)`.** `new Date("2026-08-03")` is parsed as UTC midnight and renders as Aug **2** for anyone behind Greenwich; `parseISODate` appends `T00:00:00` to force local. Verified: the naive form shifts every date back a day on a US-timezone machine.

### Remaining budget is calculated, not read

`Rem. Budget` in the by-project table is **`budgetHours − billableHours`**, where billable means `timetype = 'A' AND isbillable = 'T'`. It is deliberately **not** `custentity_project_remaining_hours`, which is hand-maintained and drifts — project 268 carried **−626h against a 0h budget**.

Verified August 2026 across every project with a live allocation: where the NetSuite field is kept current the two agree **exactly** (delta 0.0 on 9 of 12), so this mostly changes nothing and corrects the stale ones.

- **A null budget stays null.** "No budget set" and "nothing left" must not render the same, so the derivation is skipped rather than treated as `0 − billable`.
- **Fixed-fee projects count ALL actual time, not just billable.** On a fixed-fee engagement the client isn't billed per hour, so consultants log time as non-billable *by design* — billable-only would leave the project reading as fully unspent no matter how much work went in. Project **413** (Salt and Stone Phase 2) has 132.8h of actual time, none of it billable; counting it gives **117.3h remaining, matching NetSuite's own field exactly**. These rows carry an **FF** chip and a tooltip showing the arithmetic.
  - The list is `FIXED_FEE_PROJECT_IDS` in `lib/constants.ts`, **not** `jobbillingtype`. That field exists and is populated account-wide (FBI 99 · FBM 37 · TM 206) but every *active* project reads `TM`, including 413. Switching to it would also catch project **268**, which carries FBI and has 910.3h against a **0h** budget — swinging it from 0.0h to −910.3h. Set `jobbillingtype` correctly in NetSuite, check what it does to 268, then flip the helper and empty the list.
  - **A non-fixed-fee project whose time is all non-billable still shows its full budget as remaining.** That follows from measuring billable spend and is not a bug — but it means the column answers "how much billable budget is left", not "how much work is left". The greyed **B** chip in the Class column is the tell; if such a project is actually fixed fee, add its ID to the list.
- If the billable lookup fails the map is left empty, so remaining reads as the *full* budget — visibly wrong rather than subtly wrong, and not mistakable for real headroom.

### Forecast RAG — the target is a floor

At or above target is **green**, below it is **red**. There is no amber band: being under target is under target.

- **Compare HOURS against the hour target, never percentage against percentage.** The old rule (`pct >= tgt * 0.95`, amber to `* 0.8`) put people exactly on a band edge and let floating point pick a side: 24h of a 30h target evaluated `0.6 >= 0.6000000000000001` → false → red, while 19h of a 20h target evaluated `0.475 >= 0.4749999999999999` → true → green. Two consultants equally on a boundary, coloured oppositely by rounding dust.
- `RAG_EPSILON_H` (0.05h) is half the 0.1h display precision, so someone exactly at target reads green even when the arithmetic lands a hair under. Without it, a target derived as `0.5 * 0.87 * 40` misses an exact 17.4h by float noise.
- `ragFromGap` never returns `"yellow"`. The union keeps it so `ragColor`/`ragLabel` stay total, but "At Risk" is unreachable on this tab by design.
- The **Status** pill is billable-only, so a consultant above their billable target but below their utilized target reads "On Track" with a red Utilized cell. That is intended — the two measure different things.

### Class column (by-project table)

Column order is **Project / Resource · Class · Orig. Budget · Rem. Budget · Allocated · Gap · weeks** — 6 non-week columns. `Class` holds the `ClassChips` B/U/P indicators (filled = flag set on the NetSuite project).

> Adding or removing a column here means updating **six** places: the `<thead>`, the group-header `colSpan` (`weeks.length + 6`), the sub-group-header `colSpan`, the project row, the five empty cells on nested resource rows, and the group-total row. They will not fail to compile if they disagree — the table just renders misaligned.

### Resource Allocation Note (`NSAllocation.resourceNote`)

The PM's allocation commentary lives as a **User Note on the NetSuite project** — the job record's Communication → User Notes subtab — with the title **"Resource Allocation Note"**. `/api/resources` reads it from the SuiteQL `entitynote` table and `NoteChip` renders it beside the project name in both the by-employee and by-project tables.

It matters most on **419 Placeholder Project for Capacity Planning**, which holds ramp-up hours for deals that aren't sold yet. All 24 of its allocations share one meaningless project name, so the note (`"Yaffe/Phoenix/A-line"`) is the only thing saying which prospects the hours are being held for. Elsewhere it carries things like `"On hold"`.

- **Filter on the title — always.** `entitynote` is a general-purpose notes table: alongside the 4 "Resource Allocation Note" rows it holds client email threads, budget-approval requests and internal action items. Two of those on project 17311 are verbatim customer correspondence about budget overruns. An unfiltered read would publish them onto the resource tab.
- **The note is project-level, not per-allocation**, so every allocation row of a project carries the same value and `resourceNoteOf()` takes the first non-empty one. It is deliberately **not** rendered on the nested per-resource rows — repeating it there would imply it says something about that consultant.
- **Two renderings, and the consultant table needs `NoteLine`, not `NoteChip`.** In the by-project table the project row is unconstrained, so the inline `NoteChip` is fine. In the consultant (Section 1) table the project cell is `nowrap` + `textOverflow: ellipsis` at `maxWidth: 440`, and the type chip + B/U/P chips + "Placeholder Project for Capacity Planning" already fill it — an inline chip there is clipped away entirely and reads as "the note isn't showing". `NoteLine` puts it on its own line under the title, where it also wraps.
- **It is NOT `resourceallocation.notes`.** That column exists in SuiteQL and looks right (it's the "Comments" column in the Lists → Resource Allocations grid), but it is NULL on all 499 allocation records in the account and `systemnote` shows it was never written on any of 419's allocations. It cost a full round of investigation; don't repeat it.
- **`job` has no comments field either** — verified on 18414, where the REST record returns `comments: null` and SuiteQL exposes no such column.
- **Don't reach for `EVENT.SMESSAGE`.** Resource allocations are backed by the event/activity table (`recordtypeid -20`), so their `systemnote` history is full of `EVENT.*` fields and the account does hold `SMESSAGE` values — but every one belongs to a calendar meeting, not an allocation.

### Gotchas

- **Never derive Billable / Utilized / Productive from `projectType` or `jobtype` anywhere in this view.** The grouping uses `projectType`, but that is a *display* grouping only — never a classification. The old jobtype heuristic disagreed with NetSuite on 14 of 21 allocated projects.
- **Add new groupings via `projectGroupOf`, never by comparing `projectType` inline.** The old code had three independent `TYPE_ORDER`/`TYPE_STYLE` copies plus two `t === "Implementation"` special cases, which is how the billable target and the 30h floor drifted apart.
- **The per-group billable target is gated on `classifyAsBillable`, not on the group being "Implementation".** It sums `targetUtil × 0.87 × 40` over each unique employee allocated to a *billable-flagged* project that week, so it appears for any group containing billable work.
- **Compare billable hours to the billable target, not total allocated hours.** The group summary row shows total hours as its headline figure but RAGs on `grpWeekBillable / grpWeekTargets`; using the total would count non-billable work toward a billable target in any mixed group.
- **`CellEdit` must carry the three flags.** Inline cell creation builds an optimistic `NSAllocation` by hand, and omitting them leaves the new row `undefined` — excluded from every `=== true` filter, so a freshly added allocation reads as 0% Bill/Util/Prod until refresh. The edit/split paths spread `...orig` and are fine. The same hand-built row takes `resourceNote` from a sibling allocation on the project — nulling it would drop 419's note off the table until the next refresh.
- Project rows in the by-project view carry **B / U / P** chips (filled = flag set) so the classification is visible next to the hours; hover for the full NetSuite-sourced breakdown.

---

## Shared UI Components

### ProgressBar
```tsx
// val = completion (0–1), burn = hours burn rate (0–1), color = bar fill
<ProgressBar val={0.67} burn={0.55} color={C.green} h={6} />
```
- Grey track, colored fill, red vertical marker at `burn` position

### LinkBtn
```tsx
<LinkBtn href="https://..." color={C.purple} label="NetSuite" />
<LinkBtn href="https://..." color={C.blue}   label="ClickUp"  />
```
- Small pill button with `↗` prefix, colored border + background tint

### Number formatting helpers
```typescript
const fmtN   = (n: number) => n % 1 === 0 ? String(n) : n.toFixed(1);
const fmtH   = (n: number) => fmtN(n) + "h";
const fmtPct = (n: number) => Math.round(n * 100) + "%";
const fmtD   = (n: number) => n < 0 ? Math.abs(n) + "d overdue" : n === 0 ? "Today" : n + "d left";
```

---

## Design & UX Guidelines

- **Audience**: Internal PMs at Loop Services — not clients. Data-dense is fine.
- **Typography**: DM Sans for UI, DM Mono for all numeric metrics (hours, %, SPI, budget gap).
- **Colors**: Green/amber/red are ONLY used for RAG status. Never decorative.
- **Tables**: Sortable, zebra-stripe using `C.alt`. Each row clickable to project detail.
- **Loading states**: Skeleton loaders per panel — don't block the whole page.
- **Error states**: Per-panel error messages if NetSuite or ClickUp API fails independently.
- **Refresh**: Manual refresh button per panel; AI Insights panel has its own refresh.

---

## Phase RAG Status Report

This is a dedicated report view showing per-phase health across all active projects. It is distinct from the overall project health score — it gives PMs a drill-down into which specific phases are on track, at risk, or critical.

### Two RAG Dimensions Per Phase

Each phase is evaluated on **two independent axes**:

#### 1. Timeline RAG
Based on phase start/end dates sourced from `projecttask.startdate` and `projecttask.enddate` in NetSuite.

> ⚠️ **SuiteQL Limitation (confirmed March 2026):** `startdate`, `enddate`, `tasktype`, and `percentcomplete` are **NOT exposed** in SuiteQL for the `projecttask` record. Timeline RAG cannot be computed from SuiteQL alone. To get phase dates, use the NetSuite REST Record API (`/services/rest/record/v1/projecttask/{id}`) or the SOAP-based search. The Budget RAG dimension (from `custeventceba_budget_hours` vs `actualwork`) works fine in SuiteQL.

| Status | Condition |
|---|---|
| 🟢 Green | Phase end date is in the future and % complete is on track |
| 🟡 Amber | Phase end date is within 7 days OR phase is <50% complete with <25% of time remaining |
| 🔴 Red | Phase end date has passed and phase is not 100% complete |
| ⬜ Grey | Phase not yet started (start date in the future) |

```typescript
function phaseTimelineRAG(phase: Phase, today: Date): "green" | "yellow" | "red" | "grey" {
  const start = new Date(phase.startdate);
  const end   = new Date(phase.enddate);
  if (start > today) return "grey";                        // not started yet
  if (phase.pctComplete >= 1.0) return "green";           // fully complete
  if (end < today) return "red";                          // overdue
  const daysLeft  = (end.getTime() - today.getTime()) / 86400000;
  const totalDays = (end.getTime() - start.getTime()) / 86400000;
  const timeElapsedPct = 1 - daysLeft / totalDays;
  if (daysLeft <= 7) return "yellow";
  if (timeElapsedPct > 0.75 && phase.pctComplete < 0.5) return "yellow";
  return "green";
}
```

#### 2. Budget RAG
Based on budgeted vs. actual hours per phase from `projecttask.custeventceba_budget_hours` (budgeted) and `projecttask.actualwork` (actual). Do not use `projecttask.estimatedwork` for budgeted hours — see gotchas.

| Status | Condition |
|---|---|
| 🟢 Green | Actual hours ≤ 90% of budgeted hours |
| 🟡 Amber | Actual hours 90–110% of budgeted hours |
| 🔴 Red | Actual hours > 110% of budgeted hours (over budget) |
| ⬜ Grey | No budgeted hours set for this phase |

```typescript
function phaseBudgetRAG(phase: Phase): "green" | "yellow" | "red" | "grey" {
  if (!phase.budgetedHours || phase.budgetedHours === 0) return "grey";
  const ratio = phase.actualHours / phase.budgetedHours;
  if (ratio <= 0.9)  return "green";
  if (ratio <= 1.10) return "yellow";
  return "red";
}
```

### Phase RAG SuiteQL Query (Budget RAG only — verified working)

```sql
-- ✅ VERIFIED WORKING (July 2026)
-- Returns phase rows with budget/actual hours. Does NOT include dates or % complete (not exposed).
-- Filter phase rows by title pattern since tasktype is not available in SuiteQL.
-- Budgeted hours MUST come from custeventceba_budget_hours, not estimatedwork (see gotchas).
SELECT
  pt.id                          AS phase_id,
  pt.project                     AS project_id,
  j.entityid                     AS project_number,
  j.companyname                  AS client,
  pt.title                       AS phase_name,
  pt.custeventceba_budget_hours  AS budgeted_hours,
  pt.actualwork                  AS actual_hours,
  pt.status                      AS phase_status
FROM projecttask pt
JOIN job j ON j.id = pt.project
WHERE j.entitystatus = 2
ORDER BY j.id, pt.id ASC
```

### Phase RAG Display

Show the Phase RAG report as a matrix table (same layout as the existing Phase Completion Heatmap) but with **two stacked badges per cell** — one for Timeline and one for Budget:

```
┌──────────────────────┬──────────┬──────────┬──────────┬──────────┬──────────┐
│ Client — Project     │ Phase 1  │ Phase 2  │ Phase 3  │ Phase 4  │ Phase 5  │
├──────────────────────┼──────────┼──────────┼──────────┼──────────┼──────────┤
│ Nautical / NS Impl.  │ 🟢 / 🟡  │ 🟡 / 🔴  │ ⬜ / ⬜  │ ⬜ / ⬜  │ ⬜ / ⬜  │
│                      │ Time/Bud │ Time/Bud │          │          │          │
└──────────────────────┴──────────┴──────────┴──────────┴──────────┴──────────┘
```

Cell tooltip (on hover) should show:
- Phase name
- Start → End date range
- Budgeted hours / Actual hours / Remaining hours
- % complete

### Phase Data TypeScript Interface

```typescript
interface ProjectPhase {
  phaseId:       number;
  projectId:     number;
  projectNumber: string;
  client:        string;
  phaseName:     string;       // e.g. "PHASE 1 - Planning and Design"
  phaseStart:    string;       // ISO date string — fetch via REST API, not SuiteQL
  phaseEnd:      string;       // ISO date string — fetch via REST API, not SuiteQL
  budgetedHours: number;       // from projecttask.custeventceba_budget_hours ✅ available in SuiteQL — NOT estimatedwork (date-driven, drifts from real budget)
  actualHours:   number;       // from projecttask.actualwork ✅ available in SuiteQL
  remainingHours: number;      // budgetedHours - actualHours
  pctComplete:   number;       // 0–1 decimal — fetch via REST API, not SuiteQL
  phaseStatus:   string;       // NetSuite phase status value ✅ available in SuiteQL
  timelineRAG:   "green" | "yellow" | "red" | "grey";
  budgetRAG:     "green" | "yellow" | "red" | "grey";
}
```

---

## File & Folder Conventions

```
/app
  page.tsx                     → Main dashboard page (3-tab layout, Refresh Data button)
  layout.tsx                   → Root layout with DM Sans/DM Mono fonts
  globals.css                  → Base styles
  /api/projects/route.ts       → Fetches NS projects + ClickUp tasks, merges into Project[]
  /api/reports/phase-rag/      → Phase budget RAG from projecttask
  /api/insights/route.ts       → Anthropic AI insights endpoint (POST)
/components
  /ui/ProgressBar.tsx          → Progress bar with burn-rate marker
  /ui/LinkBtn.tsx              → Pill link button (NetSuite / ClickUp)
  /health/HealthBadge.tsx      → RAG status badge
  /dashboard/KpiCards.tsx      → 5 summary KPI cards (top of Portfolio view)
  /dashboard/ProjectTable.tsx  → Main project summary table
  /dashboard/PhaseHeatmap.tsx  → Phase completion heatmap matrix
  /dashboard/TaskCommandCenter.tsx → Task tabs (Timeline/Milestones/Resource/Blocked/Client)
  /dashboard/ResourceAllocation.tsx → Hours by consultant table
  /dashboard/AiInsights.tsx    → AI insights panel with Refresh button
/lib
  netsuite.ts                  → OAuth 1.0a signing + SuiteQL + REST Record API helpers
  clickup.ts                   → ClickUp task fetching and classification helpers
  health.ts                    → Phase RAG, formatting helpers (project status is manual — no score)
  types.ts                     → Shared TypeScript interfaces
  constants.ts                 → EMPLOYEES, PMS, color tokens (C), STATUS_STYLES
.env.local                     → Secrets (gitignored — never commit)
.env.example                   → Template with blank values (tracked in git)
vercel.json                    → Vercel deployment config (framework detection only)
```

---

## Important Business Context

- **Loop Services** (formerly CEBA Solutions, founded 2012) is the implementation/services arm. All active client projects live here.
- **Loop ERP** (founded 2024) is a separate NetSuite SDN product company targeting the circular economy. Some projects may be Loop-related; tag them accordingly.
- PMs should be able to filter to their own projects by default when auth is added.

### The staff roster is live — do not hardcode people

`lib/roster.ts` is the single source of who works here, read from NetSuite and cached 5 minutes:

- `getStaffRoster()` — **everyone, including departed staff.** Use it to RESOLVE a name on an
  existing record (a case assignee, a service request owner, a PM on last year's project).
- `getActiveStaff()` / `getConsultantRoster()` (`custentity10 IN CONSULTANT_CATEGORY_IDS` — 1, 2, 8, 9) / `getPmRoster()` —
  current staff. Use these for anything a user PICKS from.
- Client components use the `useStaff()` hook (`lib/use-staff.ts`) against `GET /api/staff`.

`FALLBACK_EMPLOYEES` / `FALLBACK_PMS` in `lib/constants.ts` are the outage net only. A response
carrying `rosterFallback: true` was built from them and its names are not trustworthy.

This replaced hardcoded `EMPLOYEES`/`PMS` maps that eleven features read. They drifted badly —
Rodrigo Gerona was never added, Alecia Gilmore stayed months after leaving, Kathy Bacero was in one
map and not the other — and every hire needed a code change and a deploy. **Adding a person to a
list in `lib/` is now a bug, not a task**: setting `custentity10` in NetSuite is the whole job.
Onboarding checklist: `docs/onboarding-consultant.md`.

### Active Projects (March 2026 — verified against live NS data)
| NS ID | NS # | Client | Project Name | Type | Go-Live Date | Budget Hrs | Remaining Hrs |
|---|---|---|---|---|---|---|---|
| 18386 | 408 | Pacific OneSource | NetSuite Optimization Strategy | Service | 2026-03-23 | 110h | 35h |
| 18380 | 406 | Nautical Fulfillment & Logistics | Netsuite Implementation | Implementation | 2026-05-01 | 176h | 74.25h |
| 18171 | 402 | FarmOp Capital (JGL Livestock) | JGL NS Implementation | Implementation | **null — needs to be set** | 200h | 65h |
| 18403 | 413 | Salt and Stone | NS Implementation | Service | null | 250h | **⚠ 244.75h (suspect — see gotchas)** |
| 17310 | 356 | Yield Engineering Systems | Service Request - MRP Dry BU | Service | null | 160h | **-16h (over budget)** |

These are populated dynamically from NetSuite — hardcoding is only for reference/fallback.

### Timebill Hours by Consultant (March 2026 — from NS timebill)
| Consultant | NS ID | JGL (18171) | Nautical (18380) | Pacific OS (18386) | Salt&Stone (18403) | Yield Eng (17310) | Total |
|---|---|---|---|---|---|---|---|
| Sam Balido | 15735 | 201.7h | — | 102.6h | 106.4h | 2.0h | 412.7h |
| Jason Tutanes | 15849 | — | 112.7h | — | 105.6h | 168.5h | 386.8h |
| Shai Aradais | 11944 | 92.2h | 39.6h | 38.75h | 37.5h | 49.5h | 257.6h |
| Carlos Roman | 18376 | 19.5h | 20.0h | 8.0h | — | — | 47.5h |
| Piero Loza Palma | 17191 | — | — | 12.8h | — | — | 12.8h |

---

## Out of Scope (for now)

- Client-facing portal
- Invoice generation
- Change order management
- Real-time push notifications (polling is fine)
- Multi-currency support

---

## NetSuite OAuth 1.0a Implementation Notes (confirmed working — March 2026)

The OAuth signing is implemented manually in `lib/netsuite.ts` using Node's built-in `crypto` module. **Do not use the `oauth-1.0a` npm package** — it causes `TypeError: fetch failed` in Vercel's serverless environment.

Key rules for the signature:
- **Query params must be included** in the normalized parameters block (e.g. `limit=1000` from the SuiteQL URL)
- **`realm` is NOT included** in the signature base string — only in the Authorization header
- **Sort params** by percent-encoded key, then percent-encoded value
- **Signing key**: `pct(CONSUMER_SECRET) + "&" + pct(TOKEN_SECRET)`
- **Base string**: `METHOD & pct(baseUrl_no_query) & pct(normalized_params)`
- **Signature** must be percent-encoded in the Authorization header (`=` → `%3D`, `+` → `%2B`)
- `encodeURIComponent` misses `!`, `'`, `(`, `)`, `*` — encode these manually
- Use `HMAC-SHA256` — SHA1 is dead as of NetSuite 2023.1

Authorization header format:
```
OAuth realm="3550424", oauth_consumer_key="...", oauth_nonce="...", oauth_signature="...", oauth_signature_method="HMAC-SHA256", oauth_timestamp="...", oauth_token="...", oauth_version="1.0"
```

> If you get `hostname: "undefined.suitetalk.api.netsuite.com"`, the `NETSUITE_ACCOUNT_ID` env var is missing from Vercel.
> If the Login Audit Trail shows nothing, check that all env vars are set and redeploy after adding them.

---

## Common Gotchas

- NetSuite SuiteQL returns all numbers as strings — always `parseFloat()` / `parseInt()` before calculations. This applies to `custentity_ceba_project_budget_hours` and `custentity_project_remaining_hours`.
- ClickUp `due_date` is in Unix milliseconds, not seconds.
- NetSuite project internal IDs (e.g., `18380`) differ from project numbers (e.g., `406`) — store both and use the internal ID for API calls.
- `custentity20` may be null, an empty string, or a full ClickUp URL — always validate before parsing.
- Some ClickUp URLs may point to a Space, Folder, or List — the ID extraction regex may need to handle multiple URL patterns.
- **In a `/v/l/{hash}-{viewId}` ClickUp URL the view id is the WHOLE segment**, hash included. `GET /view/182ddq-334693` resolves; `GET /view/334693` (the numeric tail alone, which the old regex captured) returns 404. That silently broke list resolution for Salt & Stone (18403) — `resolveClickUpListId` returned null, so the project fell through to `matchListByCompanyName`. Fixed July 2026; verified across all 9 active projects that carry a ClickUp URL.
- `custentity_project_remaining_hours` is manually maintained by PMs and can lag behind logged time. Show a data-integrity warning when `timebill total > budget_hours - remaining_hours` by more than 20h — but **that comparison MUST use actual time only (`tb.timetype = 'A'`)**.
  - **The "Salt & Stone has severe drift" note that used to live here was wrong.** It compared NetSuite's consumed figure against an unfiltered `timebill` sum, which includes `'B'` (allocated) rows — a forecast, not work done. Verified August 2026 across all 11 active projects: with the filter applied, logged actual hours equal NetSuite's consumed figure **exactly** on every one, and the warning fires on none. Unfiltered it fired on 7 of 11, e.g. Oxide 784h "logged" against 313h actually worked.
  - `timetype` values in this account: `'A'` actual (131k h), `'B'` allocated (5k h), `'P'` planned (1.9k h). Only `'A'` is worked time.
- **Never use the standard `enddate` field as the project deadline.** Always use `custentity_project_golive_date`. The `enddate` field may reflect contract dates or NetSuite defaults that don't match the actual go-live target.
- **Never use `projectbudget.budgetedcost` for hours budget.** Always use `custentity_ceba_project_budget_hours`. The `projectbudget` record tracks cost, not hours, and may be empty or misaligned.
- `custentity_project_golive_date` may be null on older or service-type projects — handle gracefully by falling back to `enddate` only as a last resort, and flag the project in the UI if the go-live date is missing. **JGL (18171) is a known example** — go-live date is currently null and needs to be set by the PM.
- **The `job` record does NOT have a `status` field in SuiteQL.** Using `status` returns "Field not found". Always use `entitystatus = 2` (integer) to filter active projects.
- **SuiteQL omits checkbox columns entirely when the field was never set.** A never-ticked checkbox comes back as an absent key (not `"F"`), while an explicitly-unticked one returns `"F"` — so always test `=== "T"` rather than `!== "F"`, or unset fields silently read as true. The REST Record API instead coerces both cases to `false`, so null and false are indistinguishable there. Confirmed July 2026 on `custentity_ceba_is_billable`.
- **`SELECT *` does NOT tell you what columns a record has.** SuiteQL omits any
  column that is NULL on the returned row, so the result varies by row and reads
  as a schema. On `customer` it returned 68 columns including neither `phone`
  nor `email`, both of which query fine — and no address field, which led
  straight to the wrong conclusion that this account holds no addresses. It
  holds 90. Same root cause as the checkbox gotcha below. **To find out whether
  a field exists, name it explicitly** — `SELECT COUNT(<field>) FROM ...` per
  candidate, which also gives you its coverage. `scripts/probe-customer-address.ts`
  is the worked example.
- **Never derive Billable / Utilized / Productive from `jobtype`.** Read `custentity_ceba_is_billable`, `isutilizedtime`, and `isproductivetime` off the `job` record (all available in SuiteQL). The old jobtype heuristic disagreed with NetSuite on 14 of 21 allocated projects. For *logged* time, the per-entry `timebill.isbillable` / `isutilized` / `isproductive` flags are the source instead.
- **`timebill` uses `customer` (not `job`) to reference the project.** The correct field to filter/group by project is `tb.customer`. Using `tb.job` returns "Field not found".
- **Cannot JOIN `employee` table in SuiteQL timebill queries.** The `employee` record is not joinable via SuiteQL. Return `tb.employee` as a raw integer ID and map to names using the `EMPLOYEES` constant in code.
- **`projecttask` has restricted fields in SuiteQL.** The following fields return "NOT_EXPOSED - Not available for channel SEARCH" errors: `tasktype`, `startdate`, `enddate`, `percentcomplete`. Only use: `id`, `project`, `title`, `custeventceba_budget_hours`, `actualwork`, `status`, `parent`. To get phase dates or % complete, use the NetSuite REST Record API instead.
- **Never use `projecttask.estimatedwork` as the budgeted-hours source.** It's NetSuite's own scheduling-engine duration field (used to auto-derive `endDate` from `startDate` + working days), not the PM-maintained budget. It gets silently recalculated whenever a task's start/end dates change via the REST API or NetSuite's own scheduling logic, drifting away from the true budget (confirmed July 2026 — a task showed `estimatedwork: 228.5` in NetSuite while its real budget field read `custeventceba_budget_hours: 174`, matching the NetSuite UI's "Budgeted Hours" column exactly). Always use `custeventceba_budget_hours` for task/phase-level budgeted hours, and never PATCH `estimatedWork` from the dashboard to "fix" an end date — just PATCH `endDate` directly and let NetSuite own any recalculation.
- For the Phase RAG report, since `tasktype` is not available in SuiteQL, distinguish phase rows from task rows by matching `title` against known phase name patterns (e.g. title contains "Phase", "PHASE", "Planning", "Config", "Training", "UAT", "Go Live", "Project Management").
- Filter active projects using `entitystatus = 2` (integer), not a string status value.
- Use `jobtype = 1` for Implementation and `jobtype = 2` for Service when filtering by project type.
- Time entries in NetSuite use `timebill` for employee time and `vendorbill` for contractor/vendor costs — both must be summed for total cost actuals.
- **Slack `canvases.edit` → `restricted_action` is a per-canvas access problem, not a scope problem.** The app must be added as a **collaborator** on that specific canvas (canvas → `•••` → Share / Manage access → add the app). A token holding `canvases:write` still fails on a canvas it hasn't been shared with. Confirmed July 2026 after a workspace migration, where every recreated canvas needed the app re-added by hand *and* its `custentity_slack_canvas_id` updated. `lib/slack.ts` maps this and the other common Slack codes to actionable messages via `CANVAS_ERROR_HELP` — extend that map rather than surfacing raw Slack codes. Check collaborator access first, then whether `SLACK_BOT_TOKEN` changed without a Vercel redeploy, then workspace-level canvas restrictions.

---

## Module: File meeting to Google Drive

Each row of the Fireflies grid carries a **Project** dropdown, a **Meeting Type** dropdown and a **Create** button; once filed the button becomes a **↗ Transcript** link. Nothing needs opening to file a meeting.

```
/lib/google-drive.ts    → folder id parsing, transcripts subfolder, Doc creation
/lib/customer-match.ts  → deterministic scorer (also used client-side to pre-select)
/lib/meeting-doc.ts     → HTML the Doc is built from
/app/api/projects/folders/route.ts  → slim active-project list with Drive folders
/app/api/meeting-docs/route.ts      → POST create (no GET — see meeting_processing)
```

### ⚠ Drive auth is a service account, NOT user OAuth

`https://www.googleapis.com/auth/drive` is one of Google's **restricted** scopes. Requesting it through the normal consent flow forces verification — demo video, privacy policy, sometimes a paid annual CASA assessment — and shows every user an unverified-app warning. We hit that wall in July 2026.

**So the Drive scope is deliberately absent from `auth.ts`.** Don't add it back. Drive goes through a service account with **domain-wide delegation** (`lib/google-service-account.ts`), where a Workspace admin authorises the scope once against the service account's client id and no verification is involved.

`driveFor()` prefers the service account and falls back to user OAuth only if none is configured, so an un-set-up deployment still degrades rather than breaking.

Setup:

1. Google Cloud → IAM & Admin → **Service Accounts** → create → **Keys** → add JSON key
2. Note the service account's **numeric Unique ID**
3. Workspace Admin → Security → Access and data control → **API controls → Domain-wide delegation** → Add new: that Client ID, scope `https://www.googleapis.com/auth/drive`
4. APIs & Services → **Library → Google Drive API → Enable** (separate from the scope)
5. Vercel: `GOOGLE_SA_KEY_JSON` (+ `GOOGLE_SA_IMPERSONATE_USER`), then **redeploy**

Gotchas:

- **Impersonate a real user, never the bare service account.** A service account has no Drive storage quota of its own, so creating files outside a shared drive fails. `getImpersonatedAuth()` impersonates the signed-in user, which also keeps document ownership and folder permissions correct.
- **Private keys in env vars arrive with literal `\n`** and must be converted to real newlines. Both a raw JSON paste and a base64 encoding of the JSON are accepted; unit-tested along with the split `GOOGLE_SA_CLIENT_EMAIL`/`GOOGLE_SA_PRIVATE_KEY` form and malformed input.
- **`unauthorized_client`** = the delegation entry is missing or lacks the scope (step 3). **`invalid_grant`** = the impersonated address isn't a real user in the domain. Both are mapped to those exact remedies.
- `/api/debug/google-scopes` reports the service-account status, whether delegation issues a token, and whether the impersonated user can actually read `DRIVE_CUSTOMER_ROOT_FOLDER_ID` — including whether it's in a shared drive.

### Destination comes from NetSuite, not Drive browsing

`custentity_project_folder` on the NetSuite job holds the project's Drive folder link. `extractDriveFolderId()` accepts a full URL (`/drive/u/2/folders/<id>`, `?usp=sharing`, `open?id=`) or a bare id. The doc is filed **one level deeper**, in a transcripts subfolder — matched against `DRIVE_TRANSCRIPT_FOLDER_NAMES` and **created if absent** rather than failing.

The dropdown label is `"<Client> — <Project name>"`, built in `/api/projects/folders`. That route exists rather than reusing `/api/projects` because the latter fans out to ClickUp per project, which is far too heavy for a dropdown.

Filename: **`<Meeting Type> - <Meeting name> - <YYYY-MM-DD>`**. `MEETING_TYPES` in `lib/constants.ts` is the source of the type list.

### Gotchas

- **`meetingDocName` uses LOCAL date components deliberately.** The grid shows local time, so a 17:00 meeting on 30 June (`00:00Z` on 1 July) must file as `2026-06-30` to match what the PM saw. Switching to UTC would push evening meetings onto the following day. Unit-tested both ways.
- **Filed docs are tracked in Supabase, not inferred from Drive.** Drive can't answer "has this meeting been filed?" without a per-row search, and the filename isn't a reliable key. `meeting_processing.fireflies_id` is unique, and a POST for an already-filed meeting returns **409 with the existing doc** — the grid adopts that link rather than erroring, so two people filing at once can't create duplicates. If the check itself can't run, the POST returns **503 and files nothing** rather than risking a duplicate.
- **If the Supabase insert fails after the Doc is created**, the response says so explicitly. The doc exists; the grid may just offer to file it again.
- **Per-row project pre-selection runs the deterministic scorer client-side, not the AI route.** An AI call per row would be hundreds of requests for one grid load. It only fills blanks, so a manual choice is never overwritten.
- **Older browse-based route group** (`/api/drive/{customers,projects,match,meeting-doc}` + `FileToDriveModal`) still exists for the drawer flow and the `<customer root>/<Customer>/<Projects>/` tree. The grid path above supersedes it for day-to-day use.

### Gotchas

- **Adding the Drive scope invalidates existing sessions.** Google tokens carry the scopes they were issued with, so every user must sign out and back in. Drive calls return a `needsReauth` flag and the UI says so explicitly — otherwise it reads as a permissions bug.
- **The scope is full `drive`.** `drive.file` only sees files the app created, so it can't browse the existing folder tree. Narrowing to `drive.metadata.readonly` + `drive.file` may work for browse-plus-create and would be worth verifying if the broad scope is a concern.
- **`supportsAllDrives: true` / `includeItemsFromAllDrives: true` on every call.** A team customer folder lives in a shared drive, and without these the listing silently comes back empty.
- **Docs are created by uploading `text/html` with `mimeType: application/vnd.google-apps.document`.** Drive converts it, giving real headings, lists and tables without composing Docs API `batchUpdate` calls.
- **`listProjectFolders` falls back to the customer folder's own subfolders** when no Projects container is found (names vary), and flags `fellBackToCustomerFolder` so the UI warns rather than silently offering the wrong tree level.
- **Matching never hard-depends on Claude.** `scoreFolders()` always produces a ranking — attendee email domain weighted hardest, then title overlap, with legal suffixes and public mailbox domains stripped. Claude re-ranks when reachable; the route falls back to fuzzy and says so. Unit-tested, including the real case where the title carries no customer name and only the domain identifies the client, and correctly declining to match internal-only meetings.
- **A model-returned folder id is only trusted if it's in the fetched folder list** — never file into an invented id.
- **The transcript is re-fetched server-side at filing time**, not taken from the client: it's large, and the Doc should reflect Fireflies as of filing. A transcript failure still files the notes, with a note saying so.

---

## Module: PM tab project drill-down

The "PM" tab is labelled **Project Status Reports** in the nav since December 2026 (Tab id `projectMgmt` unchanged). Drilling into a project in it shows a summary band and four tabs. The band and tabs render **only when a NetSuite-backed project is in focus** (`reportProject`) — ClickUp tasks, the NS task table and meeting history are all per-project and have nothing to show for "All Projects" or a native project with no `ns_project_id`. Those fall through to the phases view exactly as before.

```
/components/dashboard/ProjectSummaryHeader.tsx  → health, progress vs burn, hours, SPI, gap, go-live, links
/components/dashboard/ProjectClickUpTasks.tsx   → ClickUp tasks, grouped
/components/dashboard/ProjectMeetings.tsx       → meetings filed against the project
/app/api/pm/meetings/route.ts                   → GET ?projectNsId=
```

| Tab | Source |
|---|---|
| 🗂️ Phases & PM Tasks | `ProjectManagementView` — native `pm_phases` / `pm_tasks` (unchanged) |
| ✅ ClickUp Tasks | `project.tasks` — already on the `Project` object, **no new request** |
| ☰ Project Tasks | `ProjectTaskPanel`, the same component Portfolio Overview uses |
| 🪰 Meetings | `meeting_processing`, by `project_ns_id` |

### Gotchas

- **The ClickUp tab needs no API.** `/api/projects` already fans out to ClickUp per project, so `project.tasks` / `blocked` / `clientPending` / `milestones` are in memory. Adding a fetch here would duplicate that work on every tab switch.
- **`ProjectTaskPanel` is reused, not reimplemented.** It takes only `projectId` and owns its own fetching, so the same NetSuite phase/hours table renders in both places and can't drift between them.
- **The meetings list is deliberately "processed only".** It reads what the Process wizard recorded, not a live Fireflies match — matching unprocessed meetings to a project is a guess, and a wrong row here reads as fact. The empty state says so rather than implying the project had no calls.
- **`/api/pm/meetings` reads `meeting_processing` only.** It used to merge `meeting_docs` as well; that table is retired, so there is no second source to reconcile.
- **Summary thresholds are copied from the portfolio table** (SPI ≥ 1 / ≥ 0.85, gap > 15% / > 5%). If those change, change both — a project must not look healthier in one view than the other.
- The header surfaces `timebillWarning`, a missing go-live date and `clickupError` inline. These already existed on the `Project` object but were only visible on the portfolio table, so a PM working in this tab never saw them.

---

## Module: Process meeting (Fireflies → ClickUp → Slack → Drive)

The Fireflies grid's row button is **Process**, not Create. It opens a four-step wizard; every step can be skipped independently, and each writes to a different per-project destination read off the NetSuite job.

```
/app/api/meetings/analysis/route.ts      → one Claude call → action items + PM summary
/app/api/clickup/action-items/route.ts   → creates the tasks
/app/api/slack/meeting-summary/route.ts  → posts the summary
/app/api/meetings/processing/route.ts    → GET ?ids= → what's already been done
/lib/meeting-processing.ts               → best-effort upsert, one row per meeting
/supabase/meeting-processing-schema.sql
/components/dashboard/ProcessMeetingWizard.tsx
```

### Processing state is persisted — `meeting_processing` (the only table)

`meeting_docs` recorded only the **Google Doc**, which made every other step invisible after a refresh: a meeting whose ClickUp tasks were created and whose summary was posted, but where the PM skipped filing, came back looking completely unprocessed — so it was easy to run the whole thing again and create duplicate tasks. `meeting_processing` records all three steps against `fireflies_id`.

> **`meeting_docs` is retired (August 2026).** Once `meeting_processing` also stored `doc_id`/`doc_url`/`doc_name` the two overlapped, and there were two answers to "was this meeting filed?". Worse, `meeting_docs.fireflies_id` was the *only* thing preventing a re-run from creating a second Google Doc — and the duplicate check **ignored read errors**, so when the table turned out never to have been created, every check read as "not yet filed" and duplicate protection was silently off. `supabase/meeting-docs-schema.sql` is now a retired file carrying the backfill SQL; don't run it.
>
> - **The duplicate check now refuses rather than guesses.** A failed lookup returns **503** and files nothing. The cost of refusing is a retry; the cost of guessing is a stray document in a customer's Drive folder that nobody knows about.
> - **`GET /api/meeting-docs` is gone.** The grid reads `/api/meetings/processing`, which returns the Doc alongside the ClickUp and Slack state in one request, and derives its filed-doc map from those same rows.

- **Each route upserts its own columns server-side**, as the step completes — not from the browser. A closed tab must not lose the record of work that actually happened. Supabase issues `INSERT … ON CONFLICT DO UPDATE` over the supplied columns only, so steps patch independently.
- **Recording never throws.** The tasks, post and doc are already real by the time we record them; failing the request because a bookkeeping insert failed would tell the PM the step didn't happen when it did. Failures come back as a `warning` alongside the success.
- **The grid surfaces read failures instead of swallowing them.** The old `catch {}` around the filed-docs fetch meant a missing table read as "nothing is processed" *forever*, with nothing on screen to explain it — precisely the bug this table exists to prevent. A missing table now names the SQL file to run.
- Rows show chips for what's done (`✓ N tasks` · `✓ Slack` · `✓ Doc`) and the button becomes **Re-process**. Project and meeting-type stay editable once processed — hiding them left rows that could never be re-run — and both are seeded from what was actually used last time, in preference to the client-side scorer's guess.
- **Both SQL files must be run by hand** in the Supabase SQL editor. They are not applied by a migration step.

| Step | Destination | NetSuite field |
|---|---|---|
| 1. Action items | One task named after the meeting, action items as its subtasks; all `Phase (v4)` = `6. Meetings` | `custentity20` |
| 2. Key details | Slack `chat.postMessage` | `custentity_slack_channel` |
| 3. File to Drive | Google Doc in the Transcripts folder | `custentity_project_folder` |
| 4. Done | Links to everything created | — |

### Gotchas

- **`Phase (v4)` is a `labels` field, not `drop_down`** — the value must be an **array** of option ids (`value: [optionId]`). A bare string is rejected. `createTask()` branches on `isMulti` so a list that defines it as a dropdown still works.
- **Resolve the phase field by exact name at runtime, never by substring.** Salt & Stone's list carries *two* fields matching `/Phase/` — `Phase (v4)` and a separate `Task Phase;l` dropdown — so a loose match picks whichever came back first. The field/option ids are workspace-wide today (`78dc1f53…` / `9212d39e…`) but hardcoding them breaks the moment a list is rebuilt.
- **⚠ A ClickUp list automation overwrites the phase ~10s AFTER creation.** Setting `custom_fields` on `POST /list/{id}/task` works — reading the task back immediately returns the right option — and then a create-triggered automation silently replaces it. Confirmed July 2026 on the Oxide list: `8. Internal Action Points` became `3. Training & UAT` between t+0s and t+10s. The route therefore creates all tasks, waits `AUTOMATION_SETTLE_MS` (15s), then re-applies the phase via `POST /task/{id}/field/{fieldId}` and verifies. **Re-applying sticks** because the automation is create-triggered and does not re-fire on update — verified stable 30s+ after correction. Tasks whose phase can't be confirmed are named in the wizard's warning rather than passing silently. The clean fix is to exclude these tasks from the list automation in ClickUp; until then the code corrects it.
- **A labels field is additive — `rem` the automation's option, don't just `add` ours.** `{value: {add: [ours]}}` alone leaves the task carrying *both* phases.
- **A list with no phase field is not an error.** Verified July 2026: 8 of 9 projects with a ClickUp URL have it; one doesn't. Tasks are created anyway and the wizard warns.
- **`custentity_slack_channel` holds a bare channel name** (`"oxide"`), not a URL or ID. `/api/projects/folders` prefixes `#`. Coverage has moved: 2 of 11 active projects in July 2026, **12 of 15 in September 2026**, so it is now the common case rather than the rare one. Still handle the empty path, but stop treating it as the default. Distinct from `custentity_slack_canvas_id`, which is the *canvas* the weekly task post writes to.
- **The project dropdown lists ALL active projects, not just those with a Drive folder.** It used to filter on `hasFolder`, which would now hide 9 of 11 projects from the ClickUp and Slack steps too. Missing destinations are shown inline as `(no ClickUp/Slack/Drive)`.
- **Action items and the PM summary come from ONE model call.** The transcript is the expensive part; two endpoints would fetch and pay for it twice per meeting. Structured output is via **tool use with forced `tool_choice`**, not `output_config.format` — `claude-sonnet-4-6` (the model the rest of the app standardises on) does not support structured outputs.
- **Every AI field is re-validated server-side** before it reaches the wizard; a malformed item degrades to a row the PM can fix, not a crash.
- **ClickUp tasks are created sequentially, not in parallel.** The write endpoint is rate-limited, and a partial failure is only reportable if we know how far we got — the wizard keeps the PM on step 1 and names the failures.
- **`/api/clickup/*` is the first write path to ClickUp in this repo.** `cuGet` is GET-only; `cuPost` surfaces ClickUp's response body, since the bare status says nothing useful.

---

## Module: Time Entries (Projects tab)

Below Active Projects. Individual actual time entries (`timetype = 'A'`) on the
tab's non-internal projects, with an Excel export and an **Approve Time** button.

```
/app/api/time-entries/route.ts          → GET ?projectIds=&from=&to=
/app/api/time-entries/approve/route.ts  → POST { ids } → approve in NetSuite
/components/dashboard/TimeEntries.tsx
/lib/xlsx.ts                            → minimal one-sheet .xlsx writer over fflate
```

- **Description is `timebill.memo`** (the "Note" field). If the customer-facing
  text turns out to live in a `custcol` field, swap it in the GET route.
- **The period drives the fetch; Project / PM / Consultant filter in the browser.**
- **The "Approved" status id is looked up, never hardcoded.** No one has verified
  timebill's approval-status internal ids (manager-review's `=== "1"` is a guess),
  so the approve route reads the id off an entry NetSuite already labels Approved
  and PATCHes `approvalStatus` with that. Current status is re-read server-side:
  already-approved entries are skipped and **rejected entries are never approved**.
- **A 204 from the PATCH does not mean approved.** NetSuite accepts and silently
  ignores approvalStatus when an approval workflow/timesheet governs the entry. The
  route re-reads every entry after writing, falls back to `supervisorApproval: true`,
  and only reports an entry approved once NetSuite labels it so; the rest come back
  as failures naming the status NetSuite still shows.
- **Approve acts on the ticked entries, or with none ticked on every entry shown**
  that isn't approved or rejected, behind a confirm dialog. Ticks hidden by a
  filter are never approved. Anyone signed in can use it — there is no
  approver check yet. The route logs who approved what.
- **Export is exactly what is on screen** — the filtered rows, with B/U/P only when
  that checkbox is ticked. `lib/xlsx.ts` exists instead of exceljs, which pulled in
  173 packages; fflate was already in the tree via `@react-pdf`. Verified opening
  in Excel (bold frozen header, 0.00 durations, accents, line breaks).

---

## Module: My Time (Delivery Time → Time Entries subtab)

The signed-in user enters **their own** time for a week and it is created as
NetSuite `timebill` records. Google Calendar meetings sit beside the entries and
become draft rows in one click. Not the Projects-tab Time Entries module above
(that one reads everyone's time on a set of projects).

```
/lib/my-time-access.ts                 → pilot allow-list + requireMyTime() (server-only)
/lib/my-time.ts                        → read/create/update/delete timebill, verify, calendar links
/lib/my-time-types.ts                  → shapes shared with the client
/app/api/my-time/route.ts              → GET ?from&to · POST {entries} · PATCH {id,…} · DELETE ?id
/app/api/my-time/options/route.ts      → GET projects · GET ?projectId → leaf tasks
/app/api/my-time/meetings/route.ts     → GET ?from&to → calendar meetings + logged/suggestion
/app/api/my-time/access/route.ts       → GET { allowed } (display only)
/components/dashboard/DeliveryTimeArea.tsx → Analysis | Time Entries subtab bar
/components/dashboard/MyTimeEntries.tsx
/supabase/my-time-schema.sql           → my_time_event_links, my_time_series_defaults
```

- **Pilot: one user.** `MY_TIME_EMAILS` in `lib/my-time-access.ts`. Without access the
  Delivery Time tab shows no subtab bar at all. Every route re-checks — hiding is not the boundary.
- **Own time only, enforced server-side.** The employee is resolved from the session email
  against the NetSuite roster (domain-tolerant, `samePerson`); no request field names an
  employee. Reads filter on it; update/delete re-read the entry's employee first. A fallback
  roster (NetSuite down) refuses rather than guessing an id.
- **Project task is required** and must be a leaf task on the chosen project (checked before
  writing — NetSuite won't take time on a summary task).
- **Every write is read back.** Same reason as the approve route: NetSuite 204s writes it
  ignores. Create confirms the entry exists on this employee with these hours; update confirms
  the fields changed. Approved/rejected entries are locked.
- **Unverified against the account at build time (December 2026)** — no local NetSuite
  credentials. Settle on the first real save: (1) `hours` is sent as a number, retried once as
  `"H:MM"` if NetSuite rejects the hours value; (2) the service item is copied from the user's
  latest entry on the same task/project, else omitted; (3) the integration role needs
  permission to enter time for other employees; (4) weekly timesheets, if enabled, may refuse
  standalone timebills. Update this note once known.
- **Drafts are browser-only** (localStorage per week) until "Save to NetSuite" (Ctrl+Enter).
- **Calendar:** primary calendar via the user's stored Google token (calendar scope is already
  requested at sign-in). Skips all-day, declined, out-of-office and working-location events.
  Hours = meeting length rounded to 0.25h; memo = meeting title.
- **Suggestions:** a recurring meeting reuses the project/task last saved for its series
  (`my_time_series_defaults`); otherwise attendee domains → `buildDomainMap()` → customer →
  its active project, **only when unambiguous** (narrowed to projects the user logged in the
  last 90 days). A wrong pre-fill is worse than none.
- **No double logging:** `my_time_event_links` maps event → timebill id. A meeting shows
  "Logged" only while that entry still exists in NetSuite. The Supabase tables are optional:
  without them entries still save, with an amber warning on the meetings panel.

---

## Module: Fireflies Meetings

`🪰 Fireflies Meetings` tab — same layout as the Zoom Meetings tab, sourced from Fireflies.ai. Auth is a single `FIREFLIES_API_KEY`; no OAuth, no scopes.

```
/lib/fireflies.ts                      → GraphQL client, tiered field fallback, normalising
/app/api/fireflies/meetings/route.ts   → GET ?from=&to=&tzOffset=
/app/api/fireflies/transcript/route.ts → GET ?id=   (sentences, on demand)
/components/dashboard/FirefliesMeetingsView.tsx
```

**Why it exists alongside the Zoom tab.** Zoom's report API only returns meetings *hosted by* account users, so client-hosted calls are invisible to it — and Zoom Notes has no API at all. Fireflies' notetaker attends regardless of host, and one `transcripts` query returns meeting + attendees + AI summary together, so the external-attendee column populates immediately with no per-meeting fan-out.

### Gotchas

- **`duration` is MINUTES**, not seconds — pass it through, don't divide. This note previously claimed the opposite and `normalizeMeeting` divided by 60, so every meeting rendered as about a minute long (a 45-minute call showed as `1m`) and the tab's Total Hours ran ~60x under. Corrected August 2026. Note the Zoom tab is the reverse — Zoom's report API *does* return seconds — so don't carry an assumption between the two.
  - **Filed Google Docs carry the duration that was current when they were filed**, so anything filed before this fix has the wrong figure baked into its metadata table. Only a re-file corrects it; the transcript and notes are unaffected.
- **`date` may arrive as epoch millis, not an ISO string.** Fireflies types it as a Float, and the old `str()` mapping returned `""` for the numeric form — which reached `meetingDocName()` as an invalid Date and filed documents named `"… - undated"` (and blanked the grid's Started column). `duration` already had the number-aware treatment; `date` did not. `isoDate()` now accepts ISO strings, epoch millis, epoch seconds and numeric strings. Fixed July 2026 — this was the cause of "the filed document has no date on it".
- **Fireflies returns transcripts NEWEST-FIRST, and `skip` pages that order correctly.** Verified against the live API (August 2026): `transcripts(limit: 10)` came back strictly descending by date, and a full 100-meeting fetch produced **0 out-of-order pairs**. So the fetch pages from `skip: 0` and stops once it has `limit` — two requests for the default 100.
  - Returns **the most recent `limit`** (default 100, `DEFAULT_MEETING_LIMIT`); `truncated` means older meetings weren't loaded, never newer ones.
  - The sort-then-slice at the end is a guard, not decoration: if Fireflies ever changed this ordering we'd still return the newest of what was fetched. But we could then miss newer meetings entirely — **so if this tab ever shows stale meetings again, re-check the ordering first.**
  - A previous version walked backwards in adaptive date windows, on the theory that the order was oldest-first and the old 500-row cap was discarding the newest. That theory was wrong; the ordering had simply never been checked in either direction. Don't reintroduce windowing without evidence — it cost 4–6 requests to do what 2 do.
  - The default `from` is **today − 365 days**, computed per request (it was hardcoded `"2026-07-01"`, which quietly widened as time passed). It's a *search bound*, not a display window.
  - `MAX_PAGES` (10) is the ceiling per load. **Rate limits are per *day* on lower plans**: Free 50/day, Pro 500/day, Business/Enterprise 60/min. Don't add polling or auto-refresh — the tab loads once and relies on the Refresh button.
- **"No recent meetings" is usually Fireflies, not the dashboard.** On 5 Aug 2026 the newest transcript in the whole workspace was 31 July: the notetaker had recorded nothing for five days across 22 users. Before touching the fetch code, query the API directly and check what the newest transcript actually is.
- **One unknown GraphQL field fails the entire query.** The schema varies by plan/version, so `TIERS` tries richest-first and drops the least-essential block on a *field* error only (`isFieldError`), degrading rather than breaking. The tier that succeeded is returned as `tier` and surfaced in the UI when it isn't `full`.
- **`fromDate`/`toDate` are ISO 8601 instants**, so local dates are converted with the browser's `tzOffset` in the route — the Zoom GMT-vs-local range bug applied up front rather than after losing an afternoon of meetings.
- **`participants` may be email strings or objects**, and `action_items` / `bullet_gist` may arrive as a newline-delimited string instead of an array. `normalizeAttendees` / `normalizeSummary` handle both shapes.
- **Deprecated args**: `date`, `title`, `organizer_email`, `participant_email`, `host_email`. Use `fromDate`/`toDate`/`organizers`/`participants`.
- **Sentences are fetched per meeting, not in the list query** — including them would make a month's payload enormous.
- Internal/external split reuses `isInternalEmail()`, so `INTERNAL_EMAIL_DOMAINS` governs both tabs.

---

## Module: Meetings (Zoom)

`🎥 Meetings` tab — past Zoom meetings for the account, defaulting to **1 July 2026 → today**, with an adjustable date range, host filter, search, day grouping and sortable columns. Self-loading; independent of the NetSuite "Refresh Data" button.

```
/lib/zoom.ts              → S2S OAuth token (cached), users, past-meeting reports, error mapping
/app/api/meetings/route.ts → GET ?from=&to=  → { meetings, hosts, summary, warnings }
/components/dashboard/MeetingsView.tsx
```

### Auth — Server-to-Server OAuth

Zoom retired JWT apps in September 2023, and user-authorized OAuth would need every host to consent individually. S2S gives account-level access from three env vars.

Set up at **marketplace.zoom.us → Develop → Build App → Server-to-Server OAuth**, add scopes, then **activate** the app:

| Purpose | Classic scope | Granular scope |
|---|---|---|
| List account users | `user:read:admin` | `user:read:list_users:admin` |
| Past meeting reports | `report:read:admin` | `report:read:list_user_meetings:admin` |
| Transcripts / recordings | `recording:read:admin` | `cloud_recording:read:list_recording_files:admin` |
| Meeting notes (AI Companion) | `meeting_summary:read:admin` | `meeting_summary:read:summary:admin` |

Token requests hit `https://zoom.us/oauth/token?grant_type=account_credentials&account_id=…` with HTTP Basic `client_id:client_secret`. Tokens last an hour and are cached module-level, so a warm serverless instance reuses one.

**Don't hardcode scope names in error messages.** Classic and granular names differ per app, and Zoom names the scope it actually wanted in the error text (`does not contain scopes:[report:read:user:admin]`). `missingScopesFrom()` parses that and reports it verbatim — an earlier version guessed `report:read:admin` and told the reader to add a scope their app didn't use.

**If Report scopes aren't listed in the Marketplace UI at all**, the Zoom role of the person who created the app lacks the **Usage Reports** permission — Zoom hides scopes the creator's role doesn't grant. Fix under Admin → User Management → Roles → (role) → Usage Reports. Report scopes also require Pro or above.

**Scope changes take effect without a redeploy.** Scopes are baked into the token at issue time, so `zoomGet` drops the cached token on any 401/403/scope error — otherwise a correct scope fix would appear not to work until the hour-old token expired.

### Gotchas

- **There is no account-wide past-meeting report.** `fetchPastMeetings` fans out over `/report/users/{id}/meetings` per host and dedupes by meeting `uuid` — a recurring meeting instance can appear in overlapping chunks. `/metrics/meetings` would do it in one call but needs a **Business** plan; the report endpoint works on **Pro**.
- **Report endpoints reject ranges longer than one month.** `monthChunks()` splits the window into 30-day pieces; requests are `hosts × chunks`. Verified contiguous with no gaps across single-day, month, half-year, full-year and leap-year ranges.
- **Report endpoints are heavily rate limited** (and daily-capped on lower plans). Calls run through a concurrency pool of 4. A long range across many hosts is the thing most likely to hit 429.
- **A failing host doesn't blank the tab.** Per-host errors are collected into `warnings` and shown as an amber banner; the meetings that did load still render.
- **Zoom only reports meetings that actually started** — a scheduled meeting nobody joined won't appear. Worth saying out loud when a PM asks why a meeting is missing.
- Errors are mapped to remedies in `lib/zoom.ts` (missing scope, wrong credentials, plan restriction, rate limit) rather than surfacing raw Zoom codes. The tab renders full setup instructions when the env vars are absent.

### External attendees column

Shows only attendees from outside Loop. `INTERNAL_EMAIL_DOMAINS` in `lib/constants.ts` (`looperp.ai`, `loopservices.co`, `cebasolutions.com`) drives `isInternalEmail()` — add domains there, never at a call site. Subdomains count as internal; lookalikes (`notloopservices.co`, `loopservices.co.uk`, `cebasolutions.com.attacker.io`) correctly don't. Unit-tested.

Source is `/report/meetings/{uuid}/participants` (scope `report:read:list_meeting_participants:admin`), chosen over `/past_meetings/{uuid}/participants` because it returns `user_email`, which domain classification needs.

- **Zoom has no bulk participants endpoint — it's one call per meeting.** A month can hold 400+ meetings on a rate-limited endpoint, so `/api/meetings/participants` takes a batch of ≤25 uuids at concurrency 4, and the client requests chunks for the rows on show, caching by uuid and filling in progressively. Never fetch the whole range up front.
- **A stale run must not write over a newer one.** `attRunRef` is bumped on each run; chunks check it before calling `setAttendees`, so changing the date range or host filter mid-load can't repopulate the table with the previous range's data.
- **The External-only filter ignores rows whose attendees aren't loaded yet**, so rows don't vanish and reappear while chunks land.
- **A participant with no email counts as external** — internal staff join authenticated and always carry one, so a blank email is effectively a guest. Counted separately as `unknownCount` so the UI can say so.
- **Participants are merged on email (falling back to name)** because a rejoin produces multiple rows for the same person; durations are summed.

### Meeting detail drawer

Clicking a meeting opens `MeetingPanel`, a two-tab drawer:

| Tab | Source | Endpoint |
|---|---|---|
| **📝 Notes** (default) | AI Companion meeting summary | `/meetings/{uuid}/meeting_summary` |
| 🗒️ Transcript | Cloud-recording VTT | `/meetings/{uuid}/recordings` → download `TRANSCRIPT` (falls back to `CC`) |

Notes loads on open; the transcript loads only when its tab is first selected, so a large VTT isn't fetched unasked. Once opened a tab stays mounted (hidden, not unmounted) so switching back doesn't refetch.

**Notes** renders overview, then **next steps first** (the actionable part), then the sectioned key points. **Transcript** gives search with highlighting, speaker filter, per-speaker talk time, copy-all and a `.vtt` download.

- **Prefer `edited_summary` over the generated one.** When a human edits Zoom's summary, Zoom returns both; the edited version wins and the UI badges it "✎ Edited by a person".
- **`summary_details` is an array of `{label, summary}` sections — except inside `edited_summary`, where it's a plain string.** `normalizeSections()` handles both; unit-tested over array, string, whitespace-only, undefined, blank-entry, label-only and summary-only forms.
- **No summary is the normal case.** AI Companion must have been on *for that meeting*; it can't be generated retroactively. 404 / code `3001` → `available: false` with a reason at HTTP 200.

### ⛔ Zoom Notes has no public API — do not try again

The account's token carries `my_notes:read:note:admin`, `my_notes:read:content:admin`, `my_notes:read:notes_transcript:admin` and the whole `docs:*` family, which makes Zoom Notes look reachable. **It is not.** Every candidate path returns `2300 "endpoint not recognized"` or `64041 "Route Not Found"`:

```
/notes   /notes?page_size=30   /users/{id}/notes   /users/me/notes
/docs    /docs/files           /meetings/{uuid}/notes   /meetings/{uuid}/summary
```

Zoom staff confirmed on the developer forum (Jan 2024, re-confirmed July 2026) that "there is no API counterpart for Zoom Notes" — a known gap. The scopes are published ahead of the endpoints. **AI Companion meeting summaries are the closest thing Zoom does expose**, which is what the Notes tab shows.

### `/past_meetings/{uuid}` is the endpoint that resolves a past instance

`/meetings/{numericId}` resolves the **scheduled** meeting and returns a *different* UUID for the next occurrence — a quiet way to read the wrong meeting. Verified against a real meeting: numeric ID returned uuid `o0GW/…` with `status: "waiting"`, while the actual past instance was `bHAbMty…`.

`/past_meetings/{uuid}` also carries **`has_meeting_summary`**, which is authoritative. Consult it before explaining a missing summary: `/meetings/{uuid}/meeting_summary` returns `3001 "Meeting does not exist"` both when the meeting can't be resolved *and* when it simply has no summary, so the raw error cannot distinguish "wrong address" from "no notes".

### Diagnosing "the portal shows it but the app doesn't"

`/api/debug/zoom-meeting?topic=…` (or `?uuid=` / `?meetingId=` / `?hostId=`) reports the report-fan-out match, every candidate UUID encoding, raw status+body for each address form, the host's cloud recordings for the range, and the token's notes/summary/transcript scopes. Reach for it before theorising — it has now overturned two wrong diagnoses (UUID encoding, then missing scope).

- **Meeting UUIDs need conditional double URL-encoding.** They're base64 and can contain `/` and `+`; Zoom's rule is that a UUID starting with `/` or containing `//` must be double-encoded in a path. `encodeMeetingUuid()` handles it. Get this wrong and you get a 404 or, worse, a *different* meeting.
- **The UUID travels as a query param, not a path segment** (`?uuid=`), precisely because it can contain `/`.
- **Address instances by UUID, not meeting ID.** A numeric ID returns the *latest* instance of a recurring meeting, not the one clicked.
- **`download_url` needs the bearer token.** It's fetched server-side so the token never reaches the browser.
- **"Not recorded" is a normal outcome, not an error.** Zoom code `3301`/404 returns `available: false` with a reason at HTTP 200; only auth/scope/plan problems return 5xx. A recorded meeting with no `TRANSCRIPT` file means *Create audio transcript* was off at recording time — it can't be applied retroactively.
- **`parseVtt` must normalise `\r\n?`, not just `\r\n`.** A lone `\r` left mid-block swallows that cue's text and silently drops the cue, shifting every cue after it. Regression-tested along with cue settings after the timestamp (`align:start position:0%`), multi-line cues, unattributed lines, colons inside text, and BOMs.

---

## Module: Weekly Client Status Report

Generates the client-facing weekly status deck a PM would otherwise assemble by hand from NetSuite and ClickUp. Entry point is a **📄 Weekly Status Report** button in the **Project Status Reports** tab's (formerly "PM"; Tab id still `projectMgmt`, second in the nav after Projects) project drill-down (`PMView`, breadcrumb row) — shown only for projects backed by a NetSuite job, since the report needs phase budgets and task detail.

Supports the PMO cadence: a Tuesday status call with the customer, then the report at end of week. The default reporting week ends on the **Friday** of the current week (`fridayOf`), and the standing Tuesday call is auto-inserted into the meetings list.

### Flow

1. **Generate** — `POST /api/pm/status-report/generate` takes the `Project` the dashboard already holds (avoids a second full portfolio refresh) and adds one SuiteQL call for phase budgets. `deriveStatusReport()` assembles a fully populated draft.
2. **Draft** — `POST /api/pm/status-report/draft` has Claude write the narrative (key message, accomplishments, risk assessment, action items). Runs automatically so the PM doesn't need an extra click.
3. **Edit** — 8-step wizard (`StatusReportWizard`); every field editable.
4. **Refine** — `POST /api/pm/status-report/refine` is the Claude chat rail. Free-form instructions return a validated patch.
5. **Export** — `StatusReportPdf` renders an 8-slide 16:9 PDF client-side via `@react-pdf/renderer`; preview and download are the same document. **Download PPT** builds an editable `.pptx` of the same slides with `pptxgenjs` (`components/reports/statusReportPptx.ts`, loaded on click) — native text boxes and tables, same `D` palette, logo and teal band (a slide master, so continuation slides get them). Differences on purpose: **Arial, not Inter** (a .pptx can not carry its font and Inter is rarely installed, so PowerPoint would substitute and reflow); **long tables continue on "(cont.)" slides** instead of "+N more", chunked in code rather than pptxgenjs `autoPage`. ⚠ pptxgenjs text-box `margin` is in **points**, table-cell `margin` in **inches**. Verified December 2026 by opening the generated deck in PowerPoint (no repair prompt) and exporting every slide.
6. **Save** — `POST /api/pm/status-report` upserts the snapshot on `(project_ns_id, week_ending)`.

### Report sections

Cover · Quick Recap (status + phase tracker + accomplishments) · Deliverables (Loop vs customer) · Milestones · What's Next · Risks · Budget · Recap & Action Items.

### Files

```
/lib
  status-report.ts           → types, Loop deck palette (D), display helpers. CLIENT-SAFE (no NS/ClickUp imports)
  status-report-derive.ts    → server-side assembly from Project + NS phases + baselines
  status-report-ai.ts        → Claude tool schema, applyPatch() validation, prompt context
/components/reports
  StatusReportPdf.tsx        → the 8-slide PDF deck
  StatusReportPreview.tsx    → usePDF preview + download PDF / download PPT (loaded via next/dynamic ssr:false)
  statusReportPptx.ts        → editable PowerPoint export (pptxgenjs, dynamic import on click)
/components/dashboard
  StatusReportWizard.tsx     → wizard + Claude rail
/app/api/pm/status-report/   → route.ts (save/list), generate/, draft/, refine/
/supabase/status-report-schema.sql
/scripts/verify-status-report-pdf.tsx → render check with synthetic data
/public/fonts/DMSans-{Regular,Medium,Bold}.ttf
```

### Deck palette

**loopservices.co brand (December 2026)** — white slides, deep-teal accents, Inter, the
site's logo (`public/loop-services-logo.png`, byte-identical to the one on the site). Hex
values are the site's own, read from its Webflow stylesheet's `:root`. Replaced the dark-navy
deck sampled from the July 2026 Oxide template, which hid the teal logo. Exported as `D` in
`lib/status-report.ts` — **do not use the dashboard's `C` tokens in the PDF**. Token names are
left over from the dark deck (`navy` = slide background, `textOn` = strongest text, `*Deep` =
light fill behind a status color).

| Token | Hex | Use |
|---|---|---|
| `navy` / `navyDeep` | `#FFFFFF` / `#FFFFFF` | slide / cover background |
| `card` / `cardAlt` / `cardLine` | `#F5F8F8` / `#E4F2F1` / `#D3E6E4` | panels, table headers, borders |
| `accent` / `accentSoft` | `#155956` / `#347874` | bands & rules / eyebrows, bullets, card titles (site `--navy`, `--navy-halfs`) |
| `teal` / `tealLight` | `#2A9590` / `#B8E0DE` | logo teal / light aqua line under the top band |
| `green` / `amber` / `red` | `#15803D` / `#B45309` / `#B42318` | ON TRACK / AT RISK / CRITICAL (darkened to read on white — RAG, not brand) |
| `textOn` / `textFaint` / `textMut` / `textDim` | `#0A1F1E` / `#22312F` / `#4A5B5A` / `#6E7488` | text tiers, strongest first (site `--dark`, `--body-display`) |

Every slide has a deep-teal band across the top (`TopBand`) and the logo in the footer (via
`LogoCtx`, so slides don't each take a `logoSrc` prop); the cover has a larger logo and a teal
edge down the right side.

### Baselines — why the extra table

Neither NetSuite nor ClickUp keeps a prior value, so the deck's **"Orig. Due Date"** column and the **"114 (adjusted from 130)"** budget annotations are impossible without storing them. `pm_status_report_baselines` captures milestone due dates and phase allocated hours the **first** time a report is generated for a project, using `ignoreDuplicates: true` so the original is never overwritten. Read baselines *before* capturing new ones, or the first report shows a spurious "adjusted from".

### Gotchas

- **The Quick Recap metrics tile strip was removed (August 2026)** — tasks complete / tasks done / closed this week / hours vs budget / hours remaining / schedule index. Removed at the PM's request, not by accident; don't reinstate it without asking. `recap.metrics` is still derived and still hard-preserved by `applyPatch()`, because the phase tracker and the "since last week" delta line read from it — only the rendering went. The `tileRow` / `tile` / `tileVal` / `tileLabel` styles went with it; the Budget slide's similar-looking header figures use their own inline styles and are unaffected.
- **Claude cannot change numbers.** `applyPatch()` hard-preserves `budget.rows`, `recap.metrics`, `recap.phaseTracker` and `recap.delta`. The model may describe hours but never restate them, or the deck would stop reconciling with NetSuite. Keep this guarantee if you extend the patch schema.
- **Every AI value is re-validated** in `applyPatch()` — enums coerced, ids minted, unknown fields dropped. A malformed response degrades to a no-op instead of corrupting the report.
- **`@react-pdf/renderer` must never SSR.** Always reach the PDF through `next/dynamic(..., { ssr: false })`; `usePDF` breaks during server rendering.
- **Fonts are local, not CDN.** `/public/fonts/Inter-*.ttf` (status report; `DMSans-*.ttf` are still used by `ReleasePdf`) are static (non-variable) TrueType, fetched same-origin. A remote font fetch would add a failure mode to a client deliverable. If a font fetch does fail, react-pdf falls back to Helvetica and the PDF still generates — verified.
- **`CUTask.date_done` / `date_closed` / `date_updated`** were added to the type to work out what closed *inside* the reporting week. ClickUp already returns them on every task fetch; don't strip them.
- **Accomplishments come from close dates, not status.** A task that is `done` but closed weeks ago is not this week's accomplishment.
- **Loop vs customer split** matches ClickUp assignee usernames against `EMPLOYEES` + `PMS` (`isLoopPerson`, normalised + first/last-initial patterns). ClickUp usernames are inconsistent, so the wizard lets the PM move rows that land on the wrong side.
- **Never use `fontStyle` (or an unregistered `fontWeight`) in `StatusReportPdf`.** Only Inter 400/500/700 are registered, and react-pdf throws `Could not resolve font for Inter, fontWeight 400, fontStyle italic` — killing the whole preview, not just that one line. This reached production once via an italic `overflowNote`. The Node render check *cannot* catch it, because fonts don't load under Node and the Helvetica fallback does have an oblique, so the verify script asserts against the stylesheet source instead.
- **`projecttask` rows are a tree — filter on `parent IS NULL` to get phases.** `isPhaseRow()` matches loosely (any title containing "planning", "design", "pm"), so title matching alone returns task rows too: Salt and Stone (18403) reported **20 "phase rows"**. `selectPhaseRows()` takes top-level rows, then one row per canonical phase number (largest budget wins), falling back to top-level-rows-with-hours and then to project-level totals. Summing all matching rows would also double-count, since a phase's `actualwork` rolls up its children.
- **`renderToBuffer` in Node** needs `PDF_FONT_DIR` and a `logoSrc` it can read: the verify script embeds the logo as a data URI, because browser-relative paths resolve to nothing and on Windows a drive path is fetched as a URL (the logo silently drops out).
- Slide row counts are capped (milestones 9, risks 6, actions 8, budget 8, deliverables 9/column) and render an explicit **"+N more"** line — never truncate silently. Budget **totals are computed across all rows**, not just the rendered ones, so the TOTAL line always reconciles with NetSuite.
- **Run the verify script against a high-volume scenario, not just a tidy one.** Both production bugs above only appear once a table exceeds its cap or a project has a deep task tree — the original happy-path fixture rendered clean.
- **`.ttf` is excluded from the auth middleware** in `proxy.ts`, alongside `.png`/`.webp`. Without that, react-pdf's font fetch can be redirected to the login page and fontkit gets an HTML body.

---

## Module: CRM (pipeline, contacts, tasks)

A lite CRM on the HubSpot model — Accounts, Deals, Contacts, Tasks, plus an
activity timeline. The `🤝 CRM` tab, four modes: Accounts · Pipeline · Contacts · Tasks.

```
/lib/crm-accounts.ts                  → the local:<uuid> id convention. CLIENT-SAFE.
/app/api/crm/accounts/route.ts        → local prospects (GET/POST/PATCH)
/app/api/crm/accounts/link/route.ts   → promote a local account onto a NetSuite one
/app/api/crm/opportunities/route.ts   → board data, ?id= for one deal in full
/app/api/crm/deal-contacts/route.ts   → deal ↔ contact associations
/app/api/crm/contacts/route.ts        → contacts
/app/api/crm/tasks/route.ts           → tasks
/app/api/crm/activities/route.ts      → timeline + Gmail send
/components/dashboard/CrmView.tsx           → the tab, account list, prospect create, linking
/components/dashboard/CrmCustomerPanel.tsx  → one account
/components/dashboard/CrmDealPanel.tsx      → one deal (the record page)
/components/dashboard/CrmPipeline.tsx       → the board
/components/dashboard/CrmContacts.tsx · CrmTasks.tsx
/supabase/crm-schema.sql · pm-crm-rename.sql · pm-crm-associations.sql · pm-crm-accounts.sql
```

**All four SQL files are run by hand, in that order.** There is no migration runner.

### Nothing syncs with NetSuite any more (September 2026)

Customers are read live from NetSuite and are still the master. **Deals,
contacts, tasks and activities are app-owned** — `lib/crm-sync.ts` and
`/api/crm/sync` were deleted, in both directions.

`ns_opportunity_id` / `ns_contact_id` / `ns_message_id` on rows imported before
that are **provenance, not keys**: nothing matches on them and nothing
overwrites those rows. Don't reintroduce a sync without saying so — these are
hand-curated now, and an overwrite would be silent data loss rather than a
refresh.

Consequences worth knowing: the 295 imported deals and the 4,310-email archive
are frozen, and inbound replies never arrive late through NetSuite any more
(reading Gmail needs `gmail.readonly`, which this app does not request).

### Local accounts — `customer_ns_id = "local:<uuid>"`

A prospect NetSuite has never heard of, so a deal can start on day one. Marked
**LOCAL** everywhere; `pm_crm_accounts` holds them.

**The synthetic id is written straight into `customer_ns_id`, and that is the
whole design.** Every CRM table already keys on `customer_ns_id text` with no
foreign key, precisely because the master is elsewhere — so a prefixed id slots
into contacts, deals, tasks and activities with no schema change and no query
change. The alternative was a nullable parallel column on four tables plus a
branch in every read.

- **Anything that asks NETSUITE about a `customer_ns_id` will not find a local
  one.** That is safe (empty result, not an error) and correct. The CS layer,
  health scoring and the Customers tab therefore do not see these rows at all —
  intended: there is nothing to score.
- **Never render a NetSuite link for one.** `custjob.nl?id=local:<uuid>` is a
  dead page that asserts, with the authority of a working-looking link, that the
  account is in NetSuite. `CrmCustomerPanel` branches on `isLocalAccountId()`.
- **`lib/crm-accounts.ts` is client-safe** and must stay that way — `CrmView`
  imports it in the browser.
- NetSuite internal ids are integers, so the namespaces cannot collide.

**Linking re-keys four tables with no transaction**, because supabase-js cannot
open one. The ordering IS the safety mechanism: collision check → re-key the
children → mark linked **last**. That makes the whole operation re-runnable — a
failure partway leaves the account live and unlinked, and a retry matches
nothing for the rows already moved and finishes the rest. Linking first would
retire an account whose records still sat on the old key, which nothing would
ever show again.

- **The contact email collision is checked up front and refused whole.**
  `pm_crm_contacts` is unique on `(customer_ns_id, lower(email))`, so a shared
  address would fail the re-key midway. Naming the clashing person is
  actionable; a half-migrated account is not.
- The per-table moved counts are returned, because "it worked" and "it matched
  nothing" must be distinguishable by whoever ran it.

### Deal ↔ contact associations

`pm_crm_deal_contacts`, many-to-many with HubSpot-style labels.
`primary_contact_id` held exactly one person, so on a deal with a sponsor, a
budget holder, an IT contact and a quiet objector, three were invisible.

- **The deal label is NOT `pm_crm_contacts.role`, and they are separate columns
  on purpose.** Role is what someone is to the ACCOUNT and drives the
  champion-silence signal; the label is what they are to THIS DEAL. The account
  champion is regularly a blocker on one particular piece of work, and
  collapsing the two loses whichever was written second.
- **`primary_contact_id` is kept and mirrored, not dropped** — it is what the
  pipeline card reads. Every write touching the primary flag updates both and
  clears the old one first, because the partial unique index rejects a second
  primary outright.
- **Cross-account attachment is refused, not warned about.** It would put one
  customer's name on another customer's deal.

### The account page

Opening an account REPLACES the list (`CrmAccountPage`), the same drill-down
shape the PM tab uses; opening a deal in turn replaces the account page, so
closing it returns you where you were. A key-information band sits above the
Opportunities / Contacts / Tasks / Activity tabs and stays put across them.

- **The account row is passed down, not re-fetched.** `CrmView` loads the list
  on mount (not on first visit to the tab, because a deal reached from the
  pipeline links straight to its account page and needs the row immediately).
- **Only populated fields render.** NetSuite has an address for 90 of 180 active
  customers and a phone for **31**, so a blank band is the common case — it says
  so in one line rather than showing a column of em-dashes, which reads as a
  broken page.
- Address comes from `BUILTIN.DF(defaultbillingaddress)` — see the field
  reference; there is no address table in this account.

### Contracts and renewals on the account page

A **Contracts** tab, read live from NetSuite's `CUSTOMRECORD_CONTRACTS`, plus a
renewal chip in the account header that is visible from every tab.
`/api/crm/contracts` reuses `fetchNsContracts()` and `renewalClock()` — the CS
layer's, not a second implementation.

- **Session-gated, NOT `cs_layer`-gated, deliberately.** The CS boundary
  contains JUDGMENTS — scores, bands, churn flags. A contract's dates, term,
  value and notice deadline are FACTS needed for ordinary commercial work, and
  CLAUDE.md already draws that line for the Renewals view. **`cs_contracts.notes`
  is CS-authored commentary and is withheld**: the route selects
  `source, notice_period_days` only. Never widen it to `*`.
- **Read-only, linking out to NetSuite** (`rectype=463` — verified via
  `customrecordtype`; 458 is Contract *Item* and would open the wrong record).
  A second editable copy would drift from the renewal process the business runs
  on.
- **The governing contract is not the first row.** Sortera holds an expired
  2025-26 term beside the 2026-27 one that replaced it, so the page filters out
  expired, then prefers Active, then the latest end date — mirroring
  `currentContractByCustomer()`. Taking row one reports an expired contract as
  current.
- **`auto_renew` is passed as `false` because NetSuite does not expose it.**
  Passing `true` would render "auto-renews in 291d" — a claim about the
  contract's terms invented from nothing, the same failure
  `custrecord_swe_days_b4_renewal` already caused once.
- **With no notice period recorded the clock runs to the END date, and the card
  says so in words.** NetSuite holds no notice period; its days-before-renewal
  field reads 358 on every contract in the account, making it a SuiteApp
  setting rather than a term. An unlabelled countdown would look like a real
  deadline.
- **Five contracts on four customers is the whole population**, so "no contract
  on this account" is the normal answer for ~176 of 180 and the empty state says
  that rather than implying something is missing.
- **A local prospect short-circuits before SuiteQL** and says contracts appear
  once it is linked — an empty list there would read as "no contracts found"
  when the truth is the account does not exist in NetSuite yet.
- RAG is licensed on the renewal chip and card for the reason the Renewals view
  gives: a notice deadline inside 30 days is a hard fact requiring action. "Not
  due yet" stays neutral — it is not healthy, it is just not due.

### Assigning a task to a user of the tool

`pm_app_users` + `/api/users` + `useAppUsers()`. CRM tasks are assigned by
**email**, chosen from a picker, not typed as free text.

**Two sources merged on email, because neither answers the question alone:**

| Source | Answers | Gap |
|---|---|---|
| `pm_app_users` | who has actually signed in | empty for a new colleague |
| `getActiveStaff()` | who works here and could sign in | includes people who never have |

A row is written to `pm_app_users` in the `signIn` callback, and the table is
backfilled from `google_tokens` (every completed sign-in has written there
already), so the picker is populated from day one.

- **Recording a user must never block sign-in.** The upsert is wrapped in
  try/catch: returning false there locks someone out of the entire application,
  and a missing table is not worth that. Worst case they are briefly absent from
  a dropdown.
- **Assigning to someone who has not signed in is allowed**, flagged
  *(not signed in)*. Refusing would mean you cannot hand work to a new starter
  until they happen to log in; the task is simply waiting when they do.
- **The NetSuite name wins over the Google display name**, so an assignee reads
  the same here as everywhere else — and a backfilled row, which has no name at
  all, gets one.
- **Email is lower-cased on every write.** `assigned_to` is the join key for the
  "mine" filter and for name resolution; Google can return a differently-cased
  address, and two spellings silently split one person into two assignees.
- **An unknown `assigned_to` is preserved, not overwritten.** Tasks predating the
  picker hold free text, so the editor keeps the raw value as its own option
  rather than silently reassigning on save, and the row falls back to showing it.
- **`pm_app_users` is NOT an authorisation table.** Presence means "has logged
  in". What anyone may DO still comes from `AUTH_ALLOWED_DOMAIN` and
  `lib/cs-permissions.ts`.

> **⚠ `AUTH_ALLOWED_DOMAIN` is `cebasolutions.com, loopservices.co` — it does NOT
> include `looperp.ai`.** So 7 of 24 active staff (Ron, Merl, Chris, Winny,
> Jason Riley, Enrique, Andrea) **cannot sign in at all**, and therefore cannot
> be assigned a task. Note this is narrower than `INTERNAL_EMAIL_DOMAINS` in
> `lib/constants.ts`, which does include `looperp.ai` — the two serve different
> purposes and are deliberately not the same list, but the difference surprises
> people. Adding the domain is a Vercel env change plus a redeploy.

**PM tasks (`pm_tasks`) are a different model and are deliberately untouched.**
They carry `assignee_ns_id`/`assignee_name` — a NetSuite *employee* reference
picked via `useStaff()` — because delivery work is assigned to the person whose
time is booked against the project. CRM tasks are assigned to whoever uses the
tool. Don't merge them.

### Projects

`CRM → Projects` and a **Projects** tab on the account page. NetSuite is the
master: nothing here creates or edits a project.

**`ProjectTable` is reused, not reimplemented** — the same component the
Portfolio Overview renders, so the health badge, progress-vs-burn bar, hours,
billable split, budget fit, go-live countdown, notes and the row drill-down are
identical in both places and cannot drift. Same reasoning as `ProjectTaskPanel`
being shared between Portfolio Overview and the PM tab.

`lib/use-projects.ts` loads `/api/projects` + `/api/reports/phase-rag`.

- **`/api/projects` is the expensive one** — it fans out to ClickUp once per
  project — so the in-flight promise is cached at module scope. Opening
  Projects, then an account, then Projects again costs one request. A failure is
  never cached, or one bad response leaves the view empty for the life of the
  page.
- **The homescreen deliberately does NOT use this hook.** `app/page.tsx` owns its
  own copy, driven by the header's Refresh Data button and interleaved with
  cases, allocations and the roster. Unifying them means reworking that button's
  semantics, so the cost is one extra fetch per session if you use both — not
  one per navigation. If they are ever unified, `use-projects.ts` is where.
- **A phase-RAG failure degrades the Phase column, it does not blank the table.**
  Hours, budget and go-live are why the view gets opened.
- **Account scoping joins on `Project.customerNsId`**, not on the client name.
  Verified September 2026: 15 active projects, all 15 carry it, across 7
  customers. `job.companyname` is the PROJECT name in this account and would
  match nothing.
- **Internal projects are hidden by default** (as on Portfolio Overview) but the
  count is shown with a toggle, because "where did 419 go" is a real question.
- **A local prospect says so rather than rendering an empty table** — "no
  projects" and "this account does not exist in NetSuite" are different claims,
  and the second must not read as the first.
- **Note edits write back into the unfiltered list.** Writing into the filtered
  one would discard a note the moment a search or toggle changed.

Not carried over from the homescreen: the KPI cards and phase heatmap. They are
portfolio-level summaries and would duplicate the Overview rather than add
anything to an account.

### The account status filter

The Accounts list defaults to **Customer-Closed Won** (entitystatus **13**) — 55
of the 180 active records. Three settings: Customers · Pipeline · All, each
showing its count.

Verified September 2026 across all 180: `13` Customer-Closed Won (55) · `14`
Prospect-Closed Lost (68) · `16` Customer-Lost Customer (30) · `9`
Prospect-Coordinate Discovery (12) · `10` Prospect-Proposal (6) · `6`/`23` Lead
(3) · `25`/`11`/`26` Prospect tail (4) · `35` Customer-Non Renewing (1) · `36`
Customer-Pending (1).

- **It is a DEFAULT, not a hard filter, deliberately.** Restricting the list to
  Closed Won outright would hide every prospect and lead — and the pipeline,
  contacts and tasks all hang off an account, so you could no longer open a deal
  on anyone not already won. It would also hide every local prospect, making
  "+ New prospect" create something invisible. Creating one therefore switches
  the filter to Pipeline.
- **Match the id, not the label.** `entitystatus` labels are editable in
  NetSuite; 13 is stable.
- **A local account has `entitystatusId: null`**, not a stand-in, so it can
  never match the Customers filter by accident.
- **⚠ The default hides two CUSTOMER-stage accounts that are not lost**, and one
  is a live renewal risk: **Elis Packet Solutions** (Customer-Non Renewing) and
  **Fortem Technologies** (Customer-Pending, a Loop ERP account). This is the
  same trap that made `entitystatus = 13` the wrong universe for the CS layer —
  see the Customer Success module. The list says how many records it is hiding
  rather than leaving it implicit.
- **This filter is CRM-view-only.** `fetchCsCustomers()` still returns all 180,
  because the CS layer, the Customers tab, PMView and ProjectManagementView all
  read it and narrowing it there would change five features at once.

### Gotchas

- **A capable route with no caller is this module's recurring bug.** It has now
  happened four times: `POST /api/crm/opportunities`, `POST /api/crm/contacts`,
  and the PATCH routes for contacts and tasks all shipped accepting fields the
  UI never sent — so a deal could not be created, a contact's email could not be
  corrected, and a task's due date could not be changed. **When adding a field
  to a CRM route, check something calls it.**
- **Stages no longer come from anywhere.** They were seeded from NetSuite's
  `entitystatus` by the deleted sync. `pm-crm-rename.sql` seeds seven defaults
  guarded on the table being **empty** — not `ON CONFLICT`, because an existing
  board carries ~30 NetSuite-derived stages whose ids don't collide, so a
  per-row guard would add seven more columns beside them and split every deal's
  pipeline in two.
- **Clearing a field must be distinguishable from not setting it.** The close
  date and probability were both skipped by a truthiness check, so clearing one
  and pressing Save silently did nothing. An empty close date now writes NULL;
  an empty probability falls back to the stage's, never 0% — a deal at 0% reads
  as lost, which is a different claim.
- **Deal inactivity is derived, never stored**, like the renewal clock — a
  stored "days since" is wrong by one every midnight.
- **RAG is used in exactly two places here and both are facts about a date**:
  overdue/due-today on tasks, and deal inactivity (amber 21d, red 45d). No
  health score, band or flag appears anywhere in this tab — that is the CS
  layer's job, behind `cs_layer`. The LOCAL chip is teal for the same reason the
  task statuses use teal for "supplied": it marks provenance, not health.
- **`CrmTasks` scopes three ways** (whole book / account / deal) from one
  component. "My tasks only" defaults ON for the book and OFF when scoped, or a
  colleague's task on the deal you are reading would be hidden.
- **A row in the account list is a `<button>`**, so the Link action sits beside
  it in a flex wrapper — a nested button is invalid HTML.

---

## Module: Loop Services Intranet Wiki

This module adds an internal knowledge base and company directory to the existing Loop Services dashboard. It is built as a new top-level section within the same Next.js app — no separate service required.

---

### Overview & Goals

The wiki gives Loop Services staff a single place to find:
- **SOPs** — Standard Operating Procedures for delivery, onboarding, billing, etc.
- **Company Directory** — Employee profiles, departments, org chart
- **Announcements** — Internal news and updates
- **Search** — Full-text search across all content

It shares the existing design system (`C` constants, DM Sans/DM Mono, RAG-free color use), auth pattern, and header navigation.

---

### Navigation Integration

Add a 4th top-level tab to the existing header tab bar:

```
📊 Portfolio Overview | 🗂️ Task Command Center | 👥 Resource Allocation | 📚 Wiki
```

Active/inactive tab styles match existing pattern: blue bg + white text when active, transparent + `#64748B` when inactive.

The Wiki tab routes to `/wiki` (Next.js App Router page).

---

### Tech Stack (additions only)

| Addition | Purpose |
|---|---|
| `@supabase/supabase-js` | Supabase client for wiki content (PostgreSQL via Supabase) |
| `next-mdx-remote` or `marked` | Markdown rendering for SOP page bodies |
| `flexsearch` or Supabase full-text search | Full-text search across pages + directory |
| `@heroicons/react` | Icons for wiki UI (already consistent with design system) |

> All wiki data is stored in **Supabase** (PostgreSQL). Use the Supabase client (`@supabase/supabase-js`) for all DB access. Add `SUPABASE_URL` and `SUPABASE_ANON_KEY` (or `SUPABASE_SERVICE_ROLE_KEY` for server-side routes) to `.env.local` and Vercel environment variables.

---

### Database Schema

Create the schema in Supabase via the SQL editor or migration files. Use the Supabase dashboard or `supabase` CLI for migrations:

```sql
-- Wiki pages (SOPs, guides, announcements)
CREATE TABLE IF NOT EXISTS wiki_pages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  body        TEXT NOT NULL,             -- Markdown content
  category_id INTEGER REFERENCES categories(id),
  author      TEXT NOT NULL,             -- Employee name (string, no auth table yet)
  is_pinned   INTEGER DEFAULT 0,        -- 1 = pinned to wiki homepage
  created_at  TEXT DEFAULT (datetime('now')),
  updated_at  TEXT DEFAULT (datetime('now'))
);

-- Page revision history
CREATE TABLE IF NOT EXISTS wiki_page_versions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  page_id     INTEGER NOT NULL REFERENCES wiki_pages(id),
  body        TEXT NOT NULL,
  changed_by  TEXT NOT NULL,
  changed_at  TEXT DEFAULT (datetime('now'))
);

-- Hierarchical categories (e.g. Delivery > Onboarding > New Hire SOP)
CREATE TABLE IF NOT EXISTS wiki_categories (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  parent_id   INTEGER REFERENCES wiki_categories(id),
  icon        TEXT                        -- emoji or icon name
);

-- Tags and page-tag junction
CREATE TABLE IF NOT EXISTS wiki_tags (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  name  TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS wiki_page_tags (
  page_id INTEGER NOT NULL REFERENCES wiki_pages(id),
  tag_id  INTEGER NOT NULL REFERENCES wiki_tags(id),
  PRIMARY KEY (page_id, tag_id)
);

-- Company directory
CREATE TABLE IF NOT EXISTS employees (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  title         TEXT,
  department_id INTEGER REFERENCES departments(id),
  email         TEXT,
  phone         TEXT,
  manager_id    INTEGER REFERENCES employees(id),
  photo_url     TEXT,
  bio           TEXT,
  ns_id         INTEGER UNIQUE            -- maps to NetSuite employee internal ID
);

CREATE TABLE IF NOT EXISTS departments (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  name               TEXT NOT NULL,
  parent_dept_id     INTEGER REFERENCES departments(id)
);

-- Full-text search using PostgreSQL tsvector (Supabase)
ALTER TABLE wiki_pages ADD COLUMN IF NOT EXISTS fts tsvector
  GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body, '') || ' ' || coalesce(author, ''))
  ) STORED;

CREATE INDEX IF NOT EXISTS wiki_pages_fts_idx ON wiki_pages USING GIN (fts);
```

---

### Seed Data (`/db/wiki-seed.ts` → run via `npx ts-node db/wiki-seed.ts` or Supabase SQL editor)

Pre-populate the wiki on first run:

**Departments:**
- Delivery
- Sales & Partnerships
- Operations
- Finance
- Leadership

**Categories:**
- Delivery > Onboarding
- Delivery > Project Execution
- Delivery > Go-Live
- Operations > HR
- Operations > Finance & Billing

**Sample SOPs (3 minimum):**
1. `new-hire-onboarding` — New Hire Onboarding SOP (Category: Onboarding)
2. `project-kickoff-checklist` — Project Kickoff Checklist (Category: Project Execution)
3. `go-live-readiness` — Go-Live Readiness Checklist (Category: Go-Live)

**Directory — pre-load from EMPLOYEES constant:**
```typescript
// Sync these from the existing EMPLOYEES / PMS constants in lib/constants.ts
// ns_id maps directly to NetSuite employee internal IDs
{ ns_id: 11944, name: "Shai Aradais",     title: "Project Manager" },
{ ns_id: 15622, name: "Alecia Gilmore",   title: "Project Manager" },
{ ns_id: 4812,  name: "Kathy Bacero",     title: "Project Manager" },
{ ns_id: 15735, name: "Sam Balido",       title: "Consultant" },
{ ns_id: 15849, name: "Jason Tutanes",    title: "Consultant" },
{ ns_id: 17191, name: "Piero Loza Palma", title: "Consultant" },
{ ns_id: 18376, name: "Carlos Roman",     title: "Consultant" },
```

---

### API Routes

Add these under `/app/api/wiki/`:

```
GET  /api/wiki/pages                → list all pages (with optional ?category=&tag=&q=)
POST /api/wiki/pages                → create a new page
GET  /api/wiki/pages/[slug]         → get single page with body + metadata
PUT  /api/wiki/pages/[slug]         → update page (saves version to wiki_page_versions)
DEL  /api/wiki/pages/[slug]         → delete page

GET  /api/wiki/categories           → category tree (nested)
POST /api/wiki/categories           → create category

GET  /api/wiki/directory            → list all employees (with optional ?dept=&q=)
GET  /api/wiki/directory/[id]       → get single employee profile
POST /api/wiki/directory            → create/update employee
PUT  /api/wiki/directory/[id]       → update employee

GET  /api/wiki/search?q=...         → full-text search across pages + directory
```

**Search response shape:**
```typescript
interface SearchResult {
  type: "page" | "employee";
  id: number;
  title: string;        // page title OR employee name
  snippet: string;      // 120-char excerpt with match highlighted
  category?: string;    // for pages
  slug?: string;        // for pages
  url: string;          // route to navigate to
}
```

---

### File & Folder Additions

```
/app
  /wiki
    page.tsx                   → Wiki homepage: pinned pages, recent updates, search bar
    /[slug]
      page.tsx                 → Individual wiki page (markdown rendered)
    /edit
      page.tsx                 → Create / edit wiki page form
    /directory
      page.tsx                 → Company directory (list + search)
    /directory/[id]
      page.tsx                 → Employee profile page
  /api/wiki
    /pages/route.ts
    /pages/[slug]/route.ts
    /categories/route.ts
    /directory/route.ts
    /directory/[id]/route.ts
    /search/route.ts

/components/wiki
  WikiSidebar.tsx              → Category tree nav + quick links
  WikiPageCard.tsx             → Page card (title, category, excerpt, updated date)
  WikiSearchBar.tsx            → Search input with Cmd+K shortcut
  WikiSearchResults.tsx        → Dropdown or results page
  MarkdownRenderer.tsx         → Renders page body markdown safely
  EmployeeCard.tsx             → Directory card (name, title, dept, contact chips)
  OrgChart.tsx                 → Collapsible org tree (department → employees)
  CategoryBreadcrumb.tsx       → Breadcrumb trail from root to current page

/lib
  wiki-db.ts                   → Supabase client instance + query helpers (@supabase/supabase-js)
  wiki-search.ts               → FTS query wrapper using Postgres tsvector + result formatting
```

---

### Wiki Homepage (`/wiki/page.tsx`)

Layout:

```
┌─────────────────────────────────────────────┐
│  🔍  Search the wiki...         [Cmd+K]      │
├───────────────┬─────────────────────────────┤
│  SIDEBAR      │  MAIN CONTENT               │
│               │                             │
│  Categories   │  📌 Pinned Pages (row)      │
│  ├ Delivery   │  ─────────────────────────  │
│  │ ├ Onboard  │  🕐 Recently Updated        │
│  │ └ Exec     │     [page cards]            │
│  ├ Operations │                             │
│  └ ...        │  📂 Browse by Category      │
│               │     [category cards]        │
│  Quick Links  │                             │
│  📋 Directory │                             │
│  📣 Announcements                           │
└───────────────┴─────────────────────────────┘
```

- Pinned pages: horizontal card row, max 4 visible
- Recently Updated: vertical list of `WikiPageCard`, sorted by `updated_at DESC`, limit 10
- Browse by Category: grid of category cards with icon + page count

---

### Individual Wiki Page (`/wiki/[slug]/page.tsx`)

```
┌─────────────────────────────────────────────┐
│  ← Back     Category > Sub-category         │
│                                             │
│  # Page Title                               │
│  By Author · Updated 3 days ago             │
│  Tags: [onboarding] [sop]                   │
│  ─────────────────────────────              │
│  [Rendered markdown body]                   │
│  ─────────────────────────────              │
│  📝 Edit this page    🕐 View history       │
└─────────────────────────────────────────────┘
```

- Render markdown with `marked` or `next-mdx-remote`; sanitize with `DOMPurify` or server-side only
- "Edit this page" links to `/wiki/edit?slug={slug}`
- "View history" expands a panel listing versions from `wiki_page_versions`

---

### Directory Page (`/wiki/directory/page.tsx`)

```
┌─────────────────────────────────────────────┐
│  🔍 Search people...   Filter: [All Depts ▾]│
├─────────────────────────────────────────────┤
│  DELIVERY                                   │
│  [EmployeeCard] [EmployeeCard] [EmployeeCard]│
│                                             │
│  OPERATIONS                                 │
│  [EmployeeCard] ...                         │
└─────────────────────────────────────────────┘
```

**EmployeeCard:**
- Avatar circle (initials fallback if no photo_url)
- Name (bold), Title (muted), Department pill
- Email chip (mailto:), phone chip (tel:)
- "↗ NetSuite" link if `ns_id` is present: `https://system.na1.netsuite.com/app/common/entity/employee.nl?id={ns_id}`

**Employee Profile Page (`/wiki/directory/[id]`):**
- Full bio section
- Manager link (if `manager_id` set)
- Direct reports list
- Active projects they're assigned to (pull from `/api/projects` data using `ns_id` cross-reference)

---

### Search

**Keyboard shortcut:** `Cmd+K` (Mac) / `Ctrl+K` (Win/Linux) opens a centered modal search overlay.

**Search modal UI:**
```
┌──────────────────────────────────────┐
│  🔍 Search wiki...                   │
├──────────────────────────────────────┤
│  Pages                               │
│  > Go-Live Readiness Checklist       │
│    Delivery > Go-Live · Updated 2d   │
│                                      │
│  People                              │
│  > Sam Balido · Consultant           │
└──────────────────────────────────────┘
```

- Results appear as you type (debounce 200ms)
- Highlight matched term in snippet
- Press Enter or click to navigate
- Esc to close

**FTS Query (Supabase / PostgreSQL tsvector):**
```typescript
// In /lib/wiki-search.ts
import { supabase } from "./wiki-db";

export async function searchWiki(query: string): Promise<SearchResult[]> {
  const { data: pages } = await supabase
    .from("wiki_pages")
    .select("id, title, slug, body, wiki_categories(name)")
    .textSearch("fts", query, { type: "websearch", config: "english" })
    .limit(10);

  const { data: people } = await supabase
    .from("employees")
    .select("id, name, title, departments(name)")
    .or(`name.ilike.%${query}%,title.ilike.%${query}%,bio.ilike.%${query}%`)
    .limit(5);

  return [
    ...(pages ?? []).map(p => ({
      type: "page" as const,
      id: p.id,
      title: p.title,
      slug: p.slug,
      snippet: p.body?.slice(0, 120) + "…",
      category: (p.wiki_categories as any)?.name,
      url: `/wiki/${p.slug}`,
    })),
    ...(people ?? []).map(e => ({
      type: "employee" as const,
      id: e.id,
      title: e.name,
      snippet: `${e.title} · ${(e.departments as any)?.name}`,
      url: `/wiki/directory/${e.id}`,
    })),
  ];
}
```

---

### Design Guidelines (Wiki-specific)

Follow all existing Loop Services design system rules (`C` constants, DM Sans/DM Mono, shadow tokens). Additional wiki-specific rules:

- **Sidebar width**: 240px, `C.surface` bg, `C.border` right border
- **Category active state**: `C.blueBg` bg, `C.blue` text, `C.blueBd` left border (3px)
- **Page cards**: `C.surface` bg, `C.border` border, `C.sh` shadow; hover → `C.shMd`
- **Markdown body**: max-width 720px, `C.text` color, 1.7 line-height; `h1`/`h2`/`h3` use DM Sans bold
- **Code blocks in markdown**: `C.alt` bg, `C.mono` font, `C.border` border, 4px radius
- **Tags**: small pills, `C.alt` bg, `C.textSub` text — same pattern as existing status chips but no color coding
- **Employee avatars**: circle, 40px (card) / 64px (profile), `C.blue` bg with white initials as fallback
- **RAG colors are NOT used in wiki** — no health scoring in the knowledge base
- **Search modal overlay**: `rgba(0,0,0,0.5)` backdrop, `C.surface` modal, `C.shMd` shadow, 600px max-width

---

### Edit / Create Page Form (`/wiki/edit/page.tsx`)

Fields:
- Title (text input, required)
- Category (dropdown from `/api/wiki/categories`)
- Tags (multi-select or comma-separated input)
- Body (textarea — plain markdown; add a simple toolbar for bold/italic/heading if time allows)
- Is Pinned (checkbox — admin only)
- Author (auto-filled from current user name; editable for now since no auth yet)

On save:
1. `PUT /api/wiki/pages/[slug]` with updated body
2. Previous body is saved to `wiki_page_versions` before overwrite
3. Redirect to `/wiki/[slug]` on success

---

### Integration with Existing Dashboard Data

The wiki directory integrates with live NetSuite data in two ways:

1. **Employee active projects** — on an employee's profile page, cross-reference their `ns_id` against the project data from `/api/projects` to show their currently assigned projects and hours.

2. **Seed sync script** — `/db/wiki-seed.ts` should import from `lib/constants.ts` (`EMPLOYEES`, `PMS`) so the directory stays in sync with the existing employee roster. Run this once on first deploy.

---

### Out of Scope for Wiki (Phase 1)

- File/attachment uploads (link to external docs instead)
- Rich WYSIWYG editor (plain markdown textarea is sufficient)
- Comments on pages
- Page locking / concurrent edit detection
- Client-visible wiki pages
- AI-generated SOP summaries (can be added later using existing Anthropic integration)


---

## Module: Customer Success Agent Layer

An agent-assisted CS layer that monitors account health, generates customer-specific
outreach and supports NetSuite / Loop ERP upsell. Full specification lives in `docs/` —
`00-PROJECT-BRIEF.md` through `07-BUILD-SEQUENCE.md`; read `07` for phasing before building
anything here.

**Status: Phase 0 complete (Sep 2026).** Schema deployed, boundary enforced, identity layer
built. Phase 1 (customer profile extraction) is next and has not started.

```
/docs/00-…07-*.md              → the specification (read 07 first)
/supabase/cs-agent-schema.sql  → 10 tables, run by hand in the Supabase SQL editor
/lib/cs-permissions.ts         → the cs_layer boundary. Server-only.
/lib/cs-customers.ts           → customer identity: the list, the project index, rollups
/app/api/cs/customers/route.ts → customer base with hours + silence. Gated on cs_layer.
/app/api/cs/access/route.ts    → { csLayer: boolean } — lets the client hide the tab
/app/api/cs/cron/health/route.ts → nightly job. Currently a Phase 0 stub that writes nothing.
/app/api/cs/profiles/route.ts  → GET list/one · PUT commit a dry run · PATCH notes+verified
/app/api/cs/profiles/extract/route.ts → POST { customerNsId, dryRun?, force? }
/lib/cs-profile-corpus.ts      → gathers and REDUCES the per-customer corpus
/lib/cs-profile-extract.ts     → tool schema, prompt, validation
/components/dashboard/CustomerSuccessView.tsx  → 💚 Customer Success tab
/components/dashboard/CustomerProfilePanel.tsx → profile, evidence, re-extract
/scripts/verify-cs-customers.ts → reconciliation check against live NetSuite
/scripts/probe-cs-corpus.ts     → how much source material each customer has
/scripts/try-cs-profile.ts      → extract one profile and print it, no DB
```

### Profile extraction (Phase 1)

Click a customer in the CS tab to see their profile. Extraction reads projects, support
cases and consultant time memos, and writes `cs_customer_profiles`.

**Re-extract never overwrites in place.** It runs with `dryRun`, shows the new version
beside the stored one, and commits through `PUT /api/cs/profiles` only when kept — so the
accept path costs no second model call. `human_notes` survives every re-extraction, and a
profile marked `human_verified` answers **409** with both versions rather than being
replaced.

**An item with no `evidence_refs` is dropped, not downgraded.** A claim that cannot be
drilled into is worse than a shorter profile, because it gets believed anyway. The count
dropped is reported in the response.

**A capability claimed as owned AND as never-bought is struck from the owned list.**
Reproduced on both validation accounts in the same direction — the model reads "discussed"
as "owned". The cause is structural: `modules_owned` and `integrations` are the only bare
strings in the profile, with nowhere to record how a claim is known. The evidenced side
wins, and the removal is always reported. Proper fix is migrating those two columns from
`text[]` to `jsonb` so they carry evidence like everything else.

**Confidence is never RAG-coloured.** Confidence is not health, and a red "low confidence"
chip reads as "this customer is in trouble". Only observed-vs-inferred is tinted, in blue,
because that is the distinction deciding whether a claim may be quoted to a customer.

### Contracts and renewals (Phase 3)

`lib/cs-contracts.ts` · `app/api/cs/contracts/route.ts` · `components/dashboard/CsContracts.tsx`.
Per-customer in the profile panel; portfolio-wide under the **Renewals** toggle on the CS tab.

**Contracts are READ FROM NETSUITE**, from the Contract Renewals SuiteApp record
`CUSTOMRECORD_CONTRACTS` (`lib/cs-ns-contracts.ts`). Terms, dates, values and status are
NetSuite's and are not editable in the dashboard — a second copy would drift from the
renewal process the business actually runs on.

> **⚠ A correction worth reading before you go looking.** This was first built on the
> conclusion that NetSuite held no contract data at all. That came from probing for SuiteQL
> tables named `contract`, `subscription` and `billingschedule` — all of which genuinely
> fail — and checking the 85 columns on `customer`. **The probe was too shallow.** Custom
> records are queryable in SuiteQL by their script id, and `SELECT … FROM customrecordtype`
> lists all 178 of them. Run that first when looking for anything in this account.
>
> Verified Sep 2026: 5 contracts, 4 customers — Sortera (×2, one superseded by its renewal),
> Certified Waste Solutions, The Yaffe Companies, Strategic Telecom.

**A customer can hold several contract rows and only one governs.** Sortera has a 2025–26
term at status *Renewal Processed* and the 2026–27 term that replaced it. `currentContract
ByCustomer()` prefers Active, then the latest end date — taking the first row would report
an expired contract as current.

**`custrecord_swe_days_b4_renewal` is NOT a notice period.** It reads **358 on every
contract in the account**, so it is a SuiteApp setting for when to raise the renewal
transaction, not a per-contract term. Using it as a notice period would generate confident,
wrong deadlines — worse than none, since the whole point of the clock is that the notice
date is the real one. **NetSuite carries no notice period at all**, so it stays a local
annotation in `cs_contracts`, keyed by `source = 'netsuite:<id>'`. Until one is entered the
countdown runs to the END date and the row says so.

**⚠ The deadline is the NOTICE date, not the end date.** A 90-day notice period on a
31 December contract means the decision is due 2 October; the end date is merely when it
became too late. Every countdown and every alert band (120/90/60/30) runs on
`daysToNotice`. A contract past its notice date and set to auto-renew is *already
committed* — `renewalSummary` says so outright.

**`days_to_renewal` / `days_to_notice_deadline` are derived, never stored** — a stored
countdown is wrong by one every midnight. `renewalClock()` computes both.

**This view uses amber and red where the accounts table deliberately does not.** A notice
deadline inside 30 days is a hard fact requiring action, not an inference about health, so
it cannot cry wolf the way colouring 40 of 55 quiet accounts would. Green is unused: a
contract that is simply not due yet is not "healthy", it is just not due.

**`custentity_date_lsa`** on the customer (populated on 132 of 180) holds a date with a
linked message and reads as **last sales activity** — the "last contact date" the triage
view wants. Not yet wired up.

### Health scoring and triage (Phase 2)

`lib/cs-signals.ts` (compute) · `lib/cs-rules.ts` (rules as data) ·
`lib/cs-scoring-run.ts` (the nightly run) · `app/api/cs/triage/route.ts` ·
`components/dashboard/CsTriage.tsx`. **Triage is the default tab view.**

**An absent signal is `null`, never `0`.** "No contacts recorded" and "every contact has
gone silent" look identical if absence is zero, and the second is a churn alarm. Only the
`isNull` operator matches a null, so empty tables produce no flags instead of flagging the
whole book. `cs_contacts`, `cs_commitments` and `cs_consultant_sentiment` are all empty
today; four specced rules ship **disabled** with a `requires` note naming what they need.

**Silence rules are gated on `contractStatus === 'active'`, and that clause is
load-bearing.** The spec's own example rule carries it. Without it, `silent_account` fired
on **38 of 55** accounts on the first real run, because most are finished implementations
rather than live relationships going quiet. Likewise `stalled_work` requires
`hoursLast90 > 0` — otherwise it just reports NetSuite projects left open after the work
finished, which it did on 38 accounts. With both gates the list is **18 rows**, and reads.

> Expect the silence rules to need retuning once contracts are populated. Simulating an
> active contract on every account puts 54 of 55 back on the list. The designed answer is
> dismissal with a reason plus 90-day suppression, and ranking by contract value — but this
> is the part that needs real contract data, not more tuning against a guess.

**The run evaluates every account, never a change feed** — the state it exists to catch
generates no events. Flags are idempotent (an open flag is updated, not duplicated), a rule
that stops firing **resolves** its flag rather than deleting it, and a dismissed flag stays
suppressed until `suppressed_until`. If existing flags can't be read the run **throws**
rather than proceeding, because the alternative is duplicating every flag in the table.

**A dismissal requires a reason.** It is the only feedback on rule quality — a rule
dismissed across many accounts is a bad rule. The route rejects a dismissal without one.

**Triage is RAG-coloured and the accounts table is not.** A health band is a judgment the
system made and must defend with evidence; "quiet for 200 days" is a fact, and facts don't
get colour. That line runs through this whole module.

### Draft queue (Phase 4)

`lib/cs-suppression.ts` · `lib/gmail-send.ts` · `app/api/cs/drafts/route.ts` ·
`components/dashboard/CsDraftQueue.tsx`. The **Drafts** toggle on the CS tab.

**Draft, never autosend — permanently.** Sending happens only on an explicit PATCH from a
signed-in reviewer, through *their* mailbox. There is no code path from the nightly job to
an outbound email and there must never be one. The architecture enforces it: mail goes via
the user's own OAuth token, so an unattended job *cannot* send. **Do not add a
service-account sender to make cron able to email.**

**A skipped suppression check is not a passed one.** Several rules need contact roles and
`cs_commitments`, both empty — those record `skipped` with the reason, never `passed`.
Recording them as passed would quietly convert missing data into permission to send. The
queue shows the split ("4 passed, 4 not evaluated").

> ⚠ **That rule was written here while two checks broke it.** `owed_commitment` and
> `declined_topic` both returned `passed` on an empty read — and since nothing in the
> application writes `cs_commitments`, *"No open commitments we owe"* was reported on
> **every draft ever generated**. That is the exact failure the rule above forbids, on the
> rule `04-DRAFT-QUEUE.md` singles out as mattering most.
>
> Fixed September 2026. `owed_commitment` now probes whether **any** commitment exists
> before trusting a zero-row answer for one account; `declined_topic` skips when the
> customer has no profile at all, because `.maybeSingle()` returns null *without* an error
> and "never profiled" was arriving indistinguishable from "declined nothing".
>
> When adding a check, the test is not "did the query error" but **"did I actually learn
> anything"** — an empty result from a table nothing writes teaches you nothing.

**`cs_commitments` now has a writer.** The Process-meeting wizard extracts promises from the
transcript in both directions, a human reviews and keeps them, and `POST /api/cs/commitments`
records them with `confirmed_by_human` set. So `owed_commitment` can start passing honestly
instead of skipping.

> The write path is **session-gated, the read path is `cs_layer`-gated** — the same split as
> `/api/cs/sentiment`, for the same reason. The people who know what was promised are the PMs
> and consultants on the call, and they must not hold `cs_layer`. They record; they never
> receive. Reading the book of outstanding obligations is commercial context.

**`cs_contacts` is now `pm_crm_contacts`** (renamed by `supabase/pm-crm-rename.sql`). The
suppression code follows the rename; several comments in `lib/cs-*.ts` still say the old
name. Run order on a fresh database is `cs-agent-schema.sql` → `crm-schema.sql` →
`pm-crm-rename.sql`; the other order leaves two contact tables.

**Suppression re-runs at send time, not only at generation.** A draft may have sat for days,
and an escalation or a broken promise arriving since is exactly when it must not go out.

**A blocked draft is still written**, with status `rejected` and the reason, rather than
silently discarded — a generator producing blocked drafts is telling you something.

**`original_body` is captured on the FIRST edit only.** The diff between generated and sent
is the highest-value training data in the system; overwriting it on a second edit loses the
original permanently.

**Rejection requires a reason, and expiry is enforced on read.** An expired draft cannot be
sent — its facts are stale, so it is regenerated rather than sent late.

**`lib/gmail-send.ts` exists so this is not a third copy of MIME assembly.**
`app/api/email/send` and `app/api/pto-requests/*` still build their own; they are left alone
deliberately (they work), but new callers use the lib and those two should move when someone
is in them anyway.

**`POST /api/cs/sentiment` is deliberately NOT gated on `cs_layer`** — the only route in
the module that isn't. Consultants are the people with the opinion worth capturing and must
not hold `cs_layer`, because a risk flag reaching the delivery team is self-fulfilling. They
answer; they never receive. Reading sentiment back **is** behind `cs_layer`, since the trend
is commercial risk data. The prompt lives on each project card in **My Work**.

### The Customer Success tab

`💚 Customer Success` lists every customer with project count, hours in the last 90 days
and days since anyone last logged time, quietest first. Self-loading, like the Meetings
tabs — the header's Refresh Data button does not drive it.

**Nothing in it is RAG-coloured, deliberately.** "Quiet for 200 days" is a fact; "at risk"
is a judgment this view is not entitled to make while 40 of 55 accounts are quiet simply
because their implementation finished. Colour arrives with scoring in Phase 2, and only
once contracts can separate "delivered and done" from "going quiet". Per the design system,
green/amber/red are only ever RAG status — using them decoratively here would be wrong
twice over.

**The tab is gated on `GET /api/cs/access`, not on a list in the client.** `cs_layer` cannot
be checked in the browser: the allow-list is in `lib/cs-permissions.ts`, which is
server-only precisely so it does not ship in a bundle the way `PTO_APPROVER_EMAILS` does.
Hiding the tab is cosmetic — every `/api/cs/*` route enforces `requireCsLayer()` itself.

### Linked resources — they live on the PROJECT, not the customer

`lib/cs-resources.ts` unions both sides, because neither alone is sufficient.
Measured September 2026 against live NetSuite:

| Source | Coverage |
|---|---|
| `customer.custentity_customer_folder` | 8 of 180 customers |
| `job.custentity_project_folder` | 13 jobs → 6 customers |
| `job.custentity20` (ClickUp) | 19 jobs → 11 customers |
| `job.custentity_slack_channel` | 13 jobs → 6 customers |
| **union of both** | **17 customers**, 12 with a Drive folder |

Reading only the customer record misses Salt and Stone (5 project folders, 4
ClickUp lists) and Oxide (2 and 2) — the two richest accounts in the book.
Reading only projects misses HDMI, Liquidpulse, Martin Water, Quora, Sabbel and
Samara, which have a customer folder and no project links.

**Three fields found while enumerating, previously undocumented:**

| Field | Record | Notes |
|---|---|---|
| `custentity_link_lsa` + `custentity_link_name_lsa` | customer | Deep link to the last sales activity, pairing with the known `custentity_date_lsa`. **132 of 180** — by far the best-covered signal on the customer record. The link is a NetSuite-**relative** path (`/app/crm/common/crmmessage.nl?...`), so `nsAbsolute()` exists rather than rendering something broken. |
| `custentity_internal_pm_link` | job | ClickUp *space* for internal PM work. 2 of 15. |
| `custentityproduct` | customer | 1 of 180. Not used. |

- **To find out whether a field exists, union the keys across MANY rows.**
  `SELECT *` omits every column NULL on the row it returns, and the metadata
  tables (`customfield`, `entitycustomfield`, `othercustomfield`) are **not
  queryable** in this account — only `customfieldtype`, which lists nothing
  useful. 180 customer rows and 60 job rows gave the real list.
- `custentity_user_notes` and `custentity16` return NOT_EXPOSED. Don't retry.
- **Coverage is narrow and that is the data, not a bug.** 17 of 180 have
  anything linked, all 17 entitystatus 13. Anything built on this degrades
  honestly for the other 163.

### The research agent (`/api/cs/research/[customerNsId]`)

`lib/cs-research.ts` · `components/dashboard/CsResearch.tsx` ·
`supabase/cs-research-schema.sql`. Sits below the profile in the CS panel.

A bounded read-only tool-use loop over Drive documents, ClickUp tasks, NetSuite
projects and support cases. **This is the only genuinely agentic surface in the
module and it earns it**: which document matters depends on what the earlier
ones said, which no fixed query can do. Everything else — scoring, rules, flags,
the renewal clock, suppression, every PDF — stays deterministic code.

- **Read-only by construction.** There is no write tool defined, so the loop has
  no way to reach one. Not "a write tool the prompt declines to use".
- **Bounded in code, not in the prompt.** `MAX_TOOL_CALLS` 14 and
  `TIME_BUDGET_MS` 240s, enforced in the route. Hitting either forces a submit
  rather than discarding the run, and the stop reason is stored — the UI labels
  it **Partial**, because a truncated look at the evidence must never read as a
  considered conclusion.
- **A finding citing no evidence is DROPPED, not downgraded**, and the count is
  reported. Same rule as profile extraction. So "no findings" means the material
  was thin, and the UI says that rather than letting it read as "the account is
  fine".
- **The read log is stored and shown.** "It found little" and "there was little
  to find" are different claims and only the log separates them.
- **A tool failure is returned to the model, not thrown** — one unreadable file
  must not end a run that already read six useful things.
- **At least one next step must cost the customer nothing.** A set of
  recommendations that all carry a price tag reads as a sales document; the
  validator flags a run where every step was chargeable rather than rewriting it.
- **An account with nothing linked is refused up front**, naming which of the
  two problems it is, rather than burning a model call to find out.
- Runs are stored in `cs_research_runs` — a run costs model calls plus a walk
  over Drive, ClickUp and SuiteQL, and the evidence must stay pinned to what was
  read at the time.
- `motion = 'research'` was added to the `cs_outreach_drafts` CHECK so a proposal
  lands in the **existing** queue behind the **existing** approval, rather than
  growing a second path with its own rules.

**Drive gained read capability**: `listFilesRecursive()` and `readFileText()`. It
could previously only list folders and CREATE documents. Google-native formats
export (a Doc has no bytes to download); **PDFs are deliberately not parsed** —
an extractor is heavy on serverless and a half-extracted PDF produces confident
nonsense, so the agent is told to treat it as a pointer for a person.

**Cases are scoped to the customer id AND its job ids**, because
`supportcase.company` is either — 596 of 1080 are jobs.

### The CSM agent (Phase D–F)

Decides whether to contact an account, who, and about what, then proposes the
email into the existing Draft Queue. **It never sends.**

```
/lib/cs-agent-loop.ts    → the bounded loop, shared with the research agent
/lib/cs-agent-tools.ts   → the five shared read tools + makeDispatch
/lib/cs-csm-agent.ts     → tools, motion rules, prompt, output validation
/lib/cs-csm-run.ts       → ONE run, independent of trigger
/lib/cs-csm-queue.ts     → nightly candidate selection + the claim
/app/api/cs/agent/[customerNsId]  → manual run (cs_layer)
/app/api/cs/cron/agent            → nightly worker (CRON_SECRET)
/app/api/cs/agent-metrics         → Phase F numbers
/components/dashboard/CsAgentPanel.tsx · CsAgentMetrics.tsx
/supabase/cs-agent-runs.sql
```

- **The prompt describes the rules; `checkProposal` enforces them.** Contact
  exists and has not opted out · the motion's trigger holds · the contact's role
  is allowed for that motion · every cited `factId` is real · the body is not
  eight sentences. A failure is handed **back to the model**, which chooses
  again — and costs a tool call, so a model that keeps proposing invalid
  outreach runs out of budget rather than looping.
- **`role = 'unknown'` is never allowed for any motion.** A role nobody has set
  is not permission. Expect `no_suitable_contact` skips until roles exist — only
  14 of 458 closed-won contacts have a job title to infer one from.
- **Two terminal tools, and the forced one is `skip_account`.** Running out of
  budget is not a reason to propose contacting a customer.
- **A skip is an outcome, not a failure.** `nothing_specific_to_say` on a
  repeatedly-flagged account means the profile is too thin, not that the account
  is fine, and the UI says so.
- **`blocked` is distinct from `skipped`.** The agent decided to write and
  suppression stopped it — that tells you whether the agent or the rules need
  attention.
- **No profile → refused up front.** Without one there are no quotable facts, so
  every motion would skip with nothing_specific_to_say.
- **It cannot see email, and the prompt says so.** `get_recent_meetings` covers
  Fireflies only. Absence of a meeting is NOT evidence nobody has been in touch,
  and the prompt tells it to prefer skipping when it cannot confirm.

**Nightly.** Scoring fills the queue (`enqueueCsmCandidates`), a worker drains it
**one account per invocation** — a run can use 240s of a 300s function, so
looping the book inside one request would time out unpredictably and strand rows
at `running`. **The claim is a conditional update** (`.eq("status","queued")` on
the UPDATE): two overlapping invocations both select the same row, only one
matches, the loser does nothing. Without that predicate one reviewer gets two
drafts for the same account.

> The batch cap of 10 is **not** a performance setting. Review throughput is the
> bottleneck (`00-PROJECT-BRIEF.md`); forty drafts nobody reads is worse than
> five that do, because the unread ones expire and the reviewer stops looking.

**Loop extensions made for this**, both of which the research agent must survive
unchanged (`scripts/verify-agent-loop.ts` is the acceptance test):

- `terminalTool` may be a **set** — a decision agent has more than one way to
  finish.
- `isTerminal()` lets a terminal tool **refuse to be terminal**, which is what
  allows `propose_outreach` to fail its checks without ending the run.
- `validate()` receives the terminal tool's **name**, so the route does not stash
  it in module-level state that two concurrent runs would race on.

### Gotchas

- **`quotableFacts` treats anything not explicitly `"observed"` as inferred.**
  The test is deliberately not `=== "inferred"`: a profile row written before
  `basis` existed has it undefined, which slipped past that check and let a
  high-confidence GUESS become quotable material in a customer email. Fixed
  September 2026.
- **`lint` is now persisted.** It was computed by the health-check motion from
  the day it was built and returned in the HTTP response only — so the Draft
  Queue, the screen whose job is reviewing drafts, never once showed a lint hit.
- **Cost was not measured at all** until Phase F. The columns existed and nothing
  wrote them. `RunState` now accumulates usage across every turn.
- **Anything added under `app/api/cs/cron/` that forgets `requireCronSecret` is
  fully public** — `proxy.ts` exempts the whole prefix from the login redirect,
  and the secret check is the only thing behind it.
- **The agent cron needs a Vercel plan allowing sub-daily schedules**
  (`*/5 7-8 * * *`). On a plan limited to daily crons it will not run.

### `customers` — the identity table (slice 1 of the CRM+CS merge)

`supabase/customers.sql` · `lib/customers.ts` · `scripts/verify-customers-table.ts`

A thin table holding who a customer IS. Every module already agreed on a join
key — `customer_ns_id text`, on 22 deployed tables, with **zero foreign keys** —
but there was no row to point at, so there was no way to ask "everything about
this customer" and no referential integrity anywhere.

- **It is NOT `cs_customer_index`, and the difference is load-bearing.** That
  one says in capitals that it is a cache, safe to drop and rebuild, and it
  prunes rows that vanish. You cannot hang foreign keys off something you are
  allowed to truncate. `customers` is never truncated and **never deletes**: a
  customer going inactive in NetSuite gets `is_active = false`. Health, hours,
  contracts and flags stay in the index, which stays droppable.
- **Nothing judgmental lives in it.** No score, no band, no flag count — not
  tidiness, but the `cs_layer` boundary: this is the one table every module
  joins to, so a risk field landing here would mean every route that touches it
  suddenly has to think about who is asking. Keep it identity-only.
- **`key` is the migration's whole safety argument.** It holds *verbatim* what
  the existing `customer_ns_id` columns hold, heterogeneity included — a
  NetSuite id as text, **or** a `local:<uuid>` for a prospect NetSuite has never
  heard of (`lib/crm-accounts.ts`). `ns_id` / `local_id` decompose it, a CHECK
  makes `key` derivable rather than hand-editable, and a CHECK enforces exactly
  one origin. So slice 2 backfills `customer_id` on `key = customer_ns_id` with
  **no existing value rewritten anywhere** — and no local prospect orphaned,
  which a naive FK to a NetSuite-keyed table would have done to all of them.
- **A linked local prospect is retired, not deleted.** `merged_into` points at
  the NetSuite row that took over, and `customerIdByKey()` resolves the old
  `local:` key to it — so CRM history written before the link shows up on the
  real account instead of on a shell nobody opens.
- **⚠ The universe is EVERY customer record, inactive ones included — wider
  than `fetchCsCustomers()`, which filters `isinactive = 'F'` and is right to.**
  445 rows, 265 of them inactive, against the scoring universe's 180. Measured:
  the CRM holds 295 deals and 815 contacts imported before the NetSuite sync was
  retired, and **67 of the customers they reference have since been deactivated**
  — so against the active-only list, 23 contact keys and 59 opportunity keys
  resolved to nothing and slice 2's foreign key would have rejected real, wanted
  history. Being in this table is not a claim that a customer is live; it is a
  claim that something references them, and `is_active` (NetSuite's own flag,
  not "did we see it this run") says which. Verified: of those 67, zero were
  active, zero were missing from NetSuite, zero were local.
- **`syncCustomers()` runs FIRST in the nightly job**, where `buildCustomerIndex()`
  runs last. Opposite ends for opposite reasons: the index caches the scores the
  run just produced; the identity table has to exist before anything writes a row
  that references it. A sync failure warns and lets scoring continue — scoring
  reads NetSuite directly — but slice 2's foreign keys will not be so relaxed.
- **`first_seen_at` is deliberately absent from the upsert payload.** Supabase
  writes every column it is given, so including it would reset "we have known
  about this customer since…" to today, every night.
- **A failed `pm_crm_accounts` read throws rather than continuing.** Carrying on
  would read as "every local prospect has vanished" and deactivate all of them.
- Run `supabase/customers.sql` by hand, then
  `npx tsx --env-file=.env.local scripts/verify-customers-table.ts`. The second
  half of that script is the gate on slice 2: it counts, per table, how many
  distinct keys fail to resolve to a customer row. Anything non-zero has to be
  explained before a foreign key is added, because "it should be fine" is not a
  number — and on the first real run it was 82, which is how the universe above
  got widened. **As of 28 September 2026 every key in every deployed table
  resolves.**
- **There are no Supabase credentials in `.env.local`.** `npx vercel env pull
  .env.vercel --environment=production` gets them; the file is gitignored
  because it carries `SUPABASE_SERVICE_ROLE_KEY`, which bypasses RLS on
  everything. Run the scripts with `--env-file=.env.vercel`.
- **⚠ `pm_crm_accounts` in production is missing `email` and `address`** — the
  two ALTERs at the BOTTOM of `supabase/pm-crm-accounts.sql` never ran. **This
  breaks `POST /api/crm/accounts` outright**, so creating a local prospect
  currently fails; `pm_crm_accounts` holds zero rows. The sync degrades to a
  warning rather than refusing, because identity must not break over an optional
  contact field, but the warning is the fix instruction. Run those ALTERs.

### `customer_id` + foreign keys (slice 2 of the CRM+CS merge)

`supabase/customers-fk.sql` · `scripts/dry-run-sql.ts`

Adds a **nullable** `customer_id uuid REFERENCES customers(id)` to all 23
customer-referencing tables, backfills it from `key = customer_ns_id`, and
installs a trigger that keeps it filled. Dry-run against production September
2026: 23 tables, **2,316 rows linked, zero unlinked**.

- **`customer_ns_id` stays and nothing is rewritten.** Every read path still
  speaks in keys; this migration is purely additive, and reverting it by
  dropping the column would go unnoticed by the app. Dropping the text column
  is a later slice, once the reads have moved.
- **Nullable on purpose.** `meeting_processing.customer_ns_id` is NULL on every
  pre-September row, `pm_projects` can hold a native project with no NetSuite
  customer, and a row whose key does not resolve must still be insertable. NOT
  NULL would turn each of those into a failed write on a working feature. The
  guarantee is narrower but real: **`customer_id` is either NULL or a genuine
  customer — a join on it can be empty, never wrong.**
- **`ON DELETE RESTRICT`, not CASCADE.** `customers` documents that nothing is
  ever deleted from it; RESTRICT is that sentence enforced by the database
  rather than by convention, so an accidental DELETE fails loudly instead of
  taking 815 contacts with it.
- **A trigger, not 23 edited writers.** `customers_link_from_key()` fills the
  column on INSERT/UPDATE for every listed table. Editing each call site and
  hoping the 24th is never written is a bet this codebase has already lost four
  times — see "a capable route with no caller". **An unresolvable key leaves
  NULL rather than failing the insert**: a customer going inactive in NetSuite
  must not break an unrelated feature at 3am, and a NULL is visible to the
  verify script while a rejected insert is lost work.
- **It writes ONLY the new column — verified, not assumed.** Running the whole
  file in a transaction and comparing a per-column MD5 digest of all 23 tables
  before and after found no row added, none removed and no existing value
  altered. The file holds no DELETE, TRUNCATE, DROP TABLE or DROP COLUMN; its
  two destructive-looking lines are `ON DELETE RESTRICT` (a rule that BLOCKS
  deletes) and `DROP TRIGGER IF EXISTS` on a name it recreates two lines later.
- **⚠ The backfill suspends the `updated_at` triggers, and must.** Four tables
  carry `cs_set_updated_at()`; without suppressing it the backfill stamps
  `updated_at = now()` on **1,149 rows**, so every contact and deal in the CRM
  would read as edited today by a migration that changed nothing anyone typed.
  Caught by that same digest, not by reading the SQL. Only triggers whose
  function is `cs_set_updated_at` are touched, found by name at runtime because
  the naming is inconsistent (`cs_contacts_updated_at`, `pm_crm_opps_touch`);
  ALTER TABLE is transactional, so they cannot be left off.
- **⚠ `customers_relink_all()` must be SECURITY DEFINER, and that is not a
  convenience.** Disabling a trigger demands table ownership. The SQL editor
  runs as `postgres`, which owns these tables, so running the file by hand
  works either way — **the nightly job does not.** `syncCustomers()` reaches it
  through `supabase.rpc()` as the service role, and the first real run failed
  with `must be owner of table pm_crm_contacts`. Without SECURITY DEFINER the
  repair pass silently stops running the moment it leaves the one place it is
  not needed. `search_path` is pinned for the usual reason. Reproduced and
  fixed by calling the function under `SET ROLE service_role` in a rolled-back
  transaction — the only way to see this, since a postgres connection cannot.
- **`customers_relink_all()` is the repair pass, and re-running IS the fix.**
  The backfill is written as "set it to what it should be", not "set it where
  null", so it is idempotent *and* self-healing: it re-points children of a
  local prospect merged since they were written, and rows inserted while the
  trigger was briefly absent — the two cases a write-time trigger cannot see.
  `syncCustomers()` calls it nightly via `supabase.rpc()`, best-effort.
- **`scripts/dry-run-sql.ts` runs any hand-applied SQL file in a transaction
  and rolls back.** There is deliberately **no `--commit` flag**: this repo's
  convention is that `supabase/*.sql` is applied by hand in the SQL editor, and
  a script that could apply one would quietly become a second, untracked
  migration path. It needs `POSTGRES_URL_NON_POOLING` (from `vercel env pull`)
  and strips `sslmode` from the connection string, because pg now reads
  `require` as `verify-full` and Supabase serves a self-signed chain.

### `GET /api/customers/[id]` — the whole customer (slice 3)

`lib/customer-record.ts` · `app/api/customers/[id]/route.ts` ·
`scripts/try-customer-record.ts`

Identity, people, deals, tasks, timeline, projects and contracts for ONE
customer, in one request. Nothing could answer "everything about this customer"
before: `CrmAccountPage` assembled an account from four routes, the CS panel
assembled the same account from four different ones, and the only thing
rendered twice was the contract — by two different components.

- **⚠ The `cs_layer` boundary is a TYPE boundary here.** `CustomerRecord.cs` is
  optional and is **absent** for a reader without `cs_layer` — not zeroed, not
  nulled, not sent-and-hidden. A component handed a record without it cannot
  leak a health band because it was never given one. Same reasoning as
  `CustomerFacingPack` in `lib/cs-qbr.ts`: "remember not to render that field"
  is not a safeguard.
- **The route is session-gated, not `cs_layer`-gated.** The difference is in the
  RESPONSE, not the access check. Identity, people, deals and projects are
  ordinary commercial work. Health, flags, profile and drafts are judgments.
- **Contracts sit OUTSIDE the boundary, deliberately** — dates, term, value and
  notice deadline are facts needed for ordinary commercial work, the line the
  CRM module already draws. `cs_contracts.notes` is CS-authored commentary and
  stays in: the overlay read selects `source, notice_period_days` **only**.
  Never widen it to `*`.
- **`id` accepts three forms** — a NetSuite id, a `local:<uuid>` key, or a
  `customers.id` uuid — because the callers genuinely hold different things.
  A merged local key resolves to the account that took it over, so an old
  bookmark lands on the live customer rather than a retired shell.
- **A missing `customers` row is not a 404.** `supabase/customers.sql` may not
  have been run; a NetSuite id is still a usable key, so `resolveCustomerKey`
  falls through with `id: null`.
- **Projects come from a direct `job` query, not `/api/projects`** — that route
  fans out to ClickUp once per project across the whole portfolio, far too heavy
  for one account. Same reasoning as `/api/projects/folders`.
- **A local account returns empty projects and contracts and flags itself
  `isLocal`.** "No projects found" and "this account does not exist in NetSuite"
  are different claims and the caller must not render the second as the first.
  It also gets `netsuiteUrl: null` — never link `custjob.nl?id=local:<uuid>`.
- **`scripts/try-customer-record.ts` prints the record TWICE**, as a `cs_layer`
  reader and as a consultant, and greps the consultant copy for any health-
  shaped key. The claim being made is about ABSENCE, and the only way to check
  one is to look at both. Verified September 2026 on Salt and Stone (health 83,
  profile, 10 projects) and Sortera (picks the Active 2027 term over the expired
  2025–26 one, and labels the countdown "END (no notice period recorded)"
  rather than inventing a notice deadline).

> **Not done in this slice: the two LIST shapes still differ.** `/api/customers`
> returns `CsCustomer` and `/api/cs/customers` returns its own flattened index
> row, and six components read one or the other. Retiring that split means
> moving those components, which belongs with the unified page — doing it here
> would have been a rewrite with nothing to show for it.

### One customer page, reached from both tabs (slice 4)

`components/dashboard/CrmAccountPage.tsx` · `CustomerCsPanel.tsx`

The CRM account page and the CS profile panel described the same customer
through two components that could not see each other. The CS side had no
contacts, deals, tasks or timeline; the only thing both rendered was the
contract, separately. `CustomerSuccessView` now opens `CrmAccountPage`, so both
tabs land on the identical page.

- **The page gained Health and Profile tabs, and they appear because the SERVER
  sent a `cs` block** — not because of which tab you arrived from, and not from
  any permission list in the browser. `CustomerCsPanel` reports `"cs" in json`
  upward and the tab list follows. The old comment on this page said it carries
  no health data because it is open to anyone signed in; that reasoning is
  unchanged, but the boundary now runs through `/api/customers/[id]` instead of
  through which page you are on. A consultant is handed nothing to render.
- **`CustomerCsPanel` is mounted even when its tab is closed** (hidden, not
  unmounted) because it is what decides whether the tab exists — a tab that only
  appears after you click something you cannot see is not a tab. `Profile` is
  the opposite: mounted only when opened, since extraction state is expensive
  and nobody needs it until they ask.
- **`CustomerProfilePanel` takes an `embedded` prop** that drops its own name
  heading, Close button and top rule. Without it the page renders two headings
  and two Close buttons, which reads as two pages stacked.
- **⚠ The `account` prop is optional and the fallback is load-bearing.**
  `CrmView` passes the row it already holds, so the CRM tab costs no extra
  request. The CS tab has no such row — its table carries rollups, not an
  address — and the first version of this left the key-information band on
  "Loading…" forever for those callers, which reads as a hung page rather than
  a missing prop. Identity now falls back to `/api/customers/[id]`, skipped
  entirely when the prop is supplied.
- **Health band and flag severity ARE RAG-coloured here** — a judgment the
  system made and must defend with evidence. **Profile verification is tinted
  blue, never RAG**: it decides whether a claim may be quoted to a customer, and
  a red chip would read as "this customer is in trouble".
- **"No flags" does not say "healthy"** — several rules ship disabled for want
  of data, so the empty state says what was actually evaluated.

### Focus — the default CS view (slice 6)

`lib/cs-focus.ts` · `app/api/cs/focus/route.ts` ·
`components/dashboard/CsFocus.tsx` · `scripts/try-cs-focus.ts`

"Which customers should I open this morning, and why." Six sections: renewal
decision due · drafts waiting · we owe them, overdue · serious flags · quiet
under an active contract · never health-checked. **It replaced Triage as the CS
tab's default.**

- **Grouped by reason to act, never ranked into one list.** A single ranked list
  forces a comparison the data cannot support — is a notice due in 20 days more
  urgent than a draft waiting three? There is no honest answer, and a composite
  score invented to produce one is confident and wrong. Each section states its
  own reason, in its own words, always visible rather than in a tooltip.
- **Triage is still the flags view and Focus does not duplicate it.** Every open
  flag put **23 accounts** here on the first run, most banded `healthy` with one
  or two low-severity flags — a list nobody would work. Focus now shows **high
  and critical only**, names the flag's own title rather than a count, and says
  how many lower-severity ones are waiting in Triage. Triage ranks by severity,
  holds the evidence and owns dismiss-with-reason; this section exists to
  interrupt you.
- **⚠ A section where EVERY eligible account qualifies is a fact about a
  process, not a list.** 87 of 87 customers have no health check recorded; that
  does not mean "open 87 accounts", it means the quarterly call is not being
  recorded at all. `FocusSection.summary` says it in one sentence and the list
  is dropped. Not a display cap — the test is literally "all of them".
- **Three empty states that must never look alike**: genuinely nothing to do;
  a source that could not be read (amber — an unevaluated check is not a passed
  one); and **a source nothing has ever written to**. The third is the dangerous
  one — "no overdue commitments" reads as reassurance when the truth is that no
  commitment has ever been recorded, the exact failure `lib/cs-suppression.ts`
  had to be fixed for. `cs_commitments` is probed for ANY row before a zero is
  trusted.
- **The quiet-account section is gated on an active contract**, the same
  load-bearing clause as the `silent_account` rule. Without it, most of the book
  appears, because most accounts are finished implementations rather than live
  relationships going quiet.
- **RAG only where a section earned it** — notice deadlines and serious flags
  are dated facts or defended judgments. "Quiet 200 days" and "a draft is
  waiting" get no colour, and a neutral row gets no dot at all rather than a
  grey one: decorative colour is what stops real colour meaning anything.
- **`cs_outreach_drafts` has `generated_at`, not `created_at`**, and the waiting
  statuses are `draft` · `edited` · `approved`. `snoozed` is parked on purpose,
  `expired` is regenerated rather than sent late, and expiry is filtered on read
  here as everywhere else in the queue.
- `scripts/try-cs-focus.ts` prints the whole thing and **warns when any section
  exceeds 20 rows** — "a section that long is a list to ignore". That check
  caught both problems above on the first run; the item count went 110 → 24 → 1.

### One Customers tab, not three (slice 7)

`components/dashboard/CustomersArea.tsx`

🏢 Customers, 🤝 CRM and 💚 Customer Success were three top-level tabs about the
same thing, each with its own account list reached from its own nav entry. They
are now one tab with one bar, grouped **Act** (Focus · Triage · Drafts) ·
**Book** (Accounts · Pipeline · Contacts · Tasks · Projects) · **Cadence**
(Health checks · Renewals · Releases · Agent). 18 nav entries became 16.

- **The three views are unchanged components.** `CustomersArea` owns the bar and
  drives their mode through new optional `mode` / `onModeChange` /
  `hideModeBar` props; left undefined, each still owns its own state and works
  standalone. Rewriting 1,800 lines of working view code to merge a navigation
  concern would have meant re-proving all of it.
- **The bar is hidden, not removed, when a parent drives it.** Two mode bars
  stacked is exactly the "which of these am I in" confusion this slice removes.
- **`onModeChange` flows back up**, because a view can still change its own mode
  — opening a deal from the pipeline, say — and the bar must not then disagree
  with the page about where you are.
- **⚠ `csLayer` here decides what is OFFERED, never what is served.** It comes
  from `/api/cs/access` and hides entries that would 403. Every `/api/cs/*`
  route enforces `requireCsLayer()` itself and `/api/customers/[id]` omits its
  `cs` block server-side. `lib/cs-permissions.ts` is server-only precisely so
  the allow-list cannot reach a client component — hiding a tab is a courtesy,
  not the boundary, and must never be mistaken for one.
- **⚠ Stable keys on the mounted views — NOT `crm-${mode}`.** Keying by mode
  remounts the view on every bar click, discarding the account or deal it had
  open: click Accounts, open a customer, glance at Pipeline, come back, and you
  are at the top of the list again. It also discarded the customer Focus had
  just selected, which made **clicking a row in Focus do nothing** — the primary
  interaction of the default screen, dead on arrival in the first version of
  this slice.
- **`csOverride` honours a mode with no bar entry.** Focus opens a customer by
  setting the CS view to `accounts`, but "Accounts" in this bar is the CRM view,
  so the lookup found nothing and the mode never changed. A second "Accounts"
  entry would put one label on two buttons, which is the confusion this slice
  removes — so an unmatched mode renders without appearing in the bar, and
  **nothing is highlighted while it does**, since the bar would otherwise claim
  you are on Focus with a customer page open.
- **A consultant's default entry is Accounts, not Focus.** Focus is not in their
  bar at all, and defaulting to an entry that does not exist renders an empty
  page.
- **Each view is mounted only while selected.** They are self-loading and
  several are expensive — the health-check grid, the CS index reads — so keeping
  all three alive would run every fetch on every visit to the area.
- **The `tab === "cs"` and `tab === "crm"` render branches were deleted, not
  left behind a `false &&`.** `tab` is plain `useState` with no URL or storage
  behind it, so they were unreachable; an earlier draft of this note claimed a
  bookmarked state would still resolve, which was wrong. The ids stay on the
  `Tab` union only because narrowing it buys nothing. This is NOT the same as
  `meetings` / `utilization`, which keep their ids so restoring them is a
  one-line change — there is nothing to restore here, the views are still
  mounted.

### Contact roles — why the CSM agent does nothing

`scripts/suggest-contact-roles.ts` (the whole book) ·
`app/api/crm/contacts/suggest-roles` (one account) · `lib/cs-contact-roles.ts`

Measured September 2026, and it explains the agent's behaviour completely:

```
815 contacts, every one role = 'unknown'
 68 have a job title — the only thing a role can be inferred from
  0 of 87 scored customers have a contact the agent may write to
```

`role = 'unknown'` is never allowed for any motion, deliberately: a role nobody
set is not permission. So the CSM agent is built, tested, and reaches
`no_suitable_contact` on every account in the book. **Nothing is wrong with the
agent. The field it depends on has never been populated.**

- **The bulk script writes `suggested_role`, never `role` — even with
  `--write`.** Only a human accepting a suggestion writes the field that
  authorises contacting someone. A bulk pass is exactly where that guarantee
  would be most tempting to skip, so it does not; the update is additionally
  guarded on `role = 'unknown'` so a run that takes minutes cannot overwrite a
  decision someone made while it was running. Verified after the first real run:
  58 suggestions stored, `role` still `unknown` on all 815.
- **⚠ It only unblocks 9 of 87 accounts, and more inference will not help.**
  57 of the 68 titled contacts got a suggestion, but most belong to prospects
  and closed-lost accounts rather than scored customers. **747 of 815 contacts
  have no job title at all**, and no title means no suggestion — inventing roles
  for them would make the column untrustworthy far faster than leaving it empty.
  The remaining constraint is data entry in the CRM, not a model.
- Roles cannot be imported. NetSuite's `contactrole` is set on 22 of 949
  contacts and its values are built-in negative ids whose labels SuiteQL cannot
  resolve.

### One customer list, fetched once — `lib/use-customers.ts`

Four components fetched `/api/customers` independently on mount: `CrmView`,
`CustomersView`, `PMView`, `ProjectManagementView`. A session touching all four
paid for the same list four times, and each held a copy that could disagree
with the others.

`useCustomers()` for components, `fetchCustomers()` for imperative callers
(CrmView and CustomersView merge it with something else inside their own
`load`), both over one module-scope promise cache. Same pattern and same
reasoning as `lib/use-projects.ts`.

- **⚠ `/api/customers` is a LIVE SuiteQL query** over ~180 customers with
  several `BUILTIN.DF()` resolutions per row. It is not the index and it is not
  cheap.
- **⚠ It is deliberately NOT served from the `customers` table.** That table has
  the right shape and one indexed SELECT would be far faster — but it syncs
  nightly, and three of these four views are **pickers**. A customer created in
  NetSuite this morning must appear in the dropdown this morning; "it will be
  there tomorrow" is not an answer when someone is filing work against a new
  account. Freshness beats speed, and the cache buys back most of the cost.
- **A failure is never cached**, or one bad response leaves every consumer
  empty for the life of the page.
- **Only the NetSuite half is cached in CrmView.** Local prospects are re-read
  every time, because they change from inside that very view and a stale
  holding pen reads as "my prospect vanished". Same in `CustomersView`: health
  checks are re-read on every `load()` because it writes them.
- **Neither linking nor creating a prospect invalidates the cache**, and that is
  correct — linking targets a NetSuite account that already exists, and a
  prospect is local only. `invalidateCustomers()` exists for when that stops
  being true.

### The customer timeline — `pm_crm_activities` is the one feed

Anything this application does *with* a customer writes a row to
`pm_crm_activities`, whichever module did it. Before September 2026 only the CRM
wrote there, so a CS email that genuinely reached a customer, a health-check
call that was actually held and a meeting that was actually processed all left
no trace on that customer's own page — and the silence signals counted those
accounts as quiet. The CRM account page meanwhile claimed "anything from here on
is what gets logged or sent in this app", which was untrue for three paths.

| Writer | `kind` | `source` |
|---|---|---|
| `POST /api/crm/activities`, CRM email send | `email` · `note` · `call` · `meeting` | `app` |
| CS draft `approve_send` (`app/api/cs/drafts`) | `email` | `cs:<motion>` |
| Health check marked complete (`app/api/healthchecks/[id]`) | `call` | `healthcheck` |
| Meeting processed (`lib/meeting-processing.ts`) | `meeting` | `meeting:<firefliesId>` |

- **Every one of these writes is best-effort and returns a warning, never an
  error.** The email is already sent, the call already happened, the tasks
  already exist. Failing the request because the bookkeeping failed reports work
  that happened as work that did not — the worse of the two errors. The CS and
  health-check routes return `logWarning` alongside their success.
- **`source` carries the provenance and, where it matters, the identity.**
  `meeting:<firefliesId>` is what makes the meeting write idempotent: the wizard
  upserts three times (ClickUp, Slack, Doc) and each upsert reaches
  `recordMeetingActivity`, so it short-circuits on an existing row. **A failed
  existence read is not "no row" — it returns rather than inserting**, or you
  get three copies of one meeting.
- **A send also touches `pm_crm_contacts.last_seen_at`**, as the CRM path does.
  Without it the champion-silence rule counts someone as quiet on the day we
  emailed them, and that rule is one of the strongest churn signals here.
- **Meetings record a project, not a customer.** `recordMeetingActivity`
  resolves it with `customerOfProject()` and backfills
  `meeting_processing.customer_ns_id` — the column added for this join and NULL
  on every row until now. A meeting with no project writes nothing: guessing the
  account would put a wrong fact on a timeline, which is worse than a thin one.
- **A health check writes only on the transition to `completed`**, compared
  against the row as it was before the update. Re-saving a completed check must
  not add a second "call held" row. Its `occurred_at` is `completed_at`, and its
  body is topics + notes — the point of reading a timeline back is remembering
  what was said, not that a box was ticked.
- `kind` is a CHECK constraint (`email`, `note`, `call`, `meeting`,
  `stage_change`, `task_done`). Adding a row type means a migration, so prefer
  an existing kind with a distinguishing `source`.

### Meetings on the customer timeline

`lib/customer-meetings.ts` · `scripts/verify-customer-meetings.ts` ·
`scripts/backfill-meeting-activities.ts` · `supabase/activity-links.sql`

The Activity tab shows every meeting held with a customer, not only the ones
somebody filed. Measured 29 September 2026 over 120 days: **100 meetings, 7
processed**. A timeline built from `meeting_processing` alone showed 7% of the
calls, so an account with weekly cadence meetings read as quiet.

**Two kinds of row, and the difference is visible.**

| Row | Source | Stored? |
|---|---|---|
| A processed meeting | `meeting_processing` → `pm_crm_activities` | Yes — filing one is something the app DID |
| A matched meeting | Fireflies, matched by attendee domain | **No** — merged at read time, chipped `NOT PROCESSED` |

- **⚠ Derived rows are never written to `pm_crm_activities`.** That table is
  what the whole app trusts. A contact moving accounts would silently change
  which customer a stored inference belonged to, and the row would not know.
- **This does NOT contradict "the PM meetings list is processed only."** That
  rule is about matching a meeting to a **project** — one of several a customer
  may have running, with nothing in the meeting to say which. A **customer** is
  coarser and the evidence is direct.
- **`pm_crm_activities` gained `link_url` / `link_label`** (`activity-links.sql`)
  so a processed meeting links to the Google Doc the wizard filed. Two plain
  columns, not a jsonb bag: a timeline row has at most one thing worth opening.
  `recordMeetingActivity` reads `doc_url` off the `meeting_processing` row
  rather than the current step's patch, because **the Drive step usually runs
  last** — the first call through writes the row before any doc exists, and a
  later step fills the link in.

**The domain map needs three sources, and contacts alone are not enough.**

| Source | Strength |
|---|---|
| A processed meeting's external attendees | Strongest — a human picked that project in the wizard |
| `customer.url` in NetSuite | Maintained by whoever owns the record |
| `pm_crm_contacts.email` | An address a human filed |

- **Contacts alone matched 2 customers out of the book.** Oxide, Certified Waste
  Solutions and Strategic Telecom — the three accounts with the most meetings —
  were all absent, because none has a contact recorded with its own email
  domain. With all three sources: 187 domains, 44 meetings across 5 customers.
- **It is self-bootstrapping.** Processing one meeting for an account teaches
  the domain for every other meeting with that customer, past and future.
- **⚠ A domain claimed by two customers is DROPPED**, whichever source claimed
  it. A wrong timeline row gets believed; a missing one does not.
- **⚠ `PARTNER_DOMAINS` exists because of a real false positive.**
  `myersholum.com` was learned as Certified Waste Solutions: Myers-Holum is a
  NetSuite partner whose people attended three CWS meetings and nobody else's,
  so the ambiguity rule saw nothing wrong. **Nothing in the data tells a partner
  from a customer** — both are external people in the room — so it cannot be
  derived and has to be stated. `verify-customer-meetings.ts` prints every
  domain learned **only** from meetings (one today) for exactly this review.
- **Fireflies is rate-limited per DAY** (Free 50, Pro 500), so the meeting list
  is cached at module scope for 10 minutes and shared across every customer —
  a fetch per page view would burn the quota in an afternoon. Worst case ~144
  fetches a day.
- A Fireflies failure returns `unavailable` with a reason and the stored history
  still renders. "We could not look" and "there were none" must not look alike.

### Health checks on the customer record

`lib/healthchecks.ts` · `components/dashboard/CustomerHealthChecks.tsx`

A **Health checks** tab on the customer page, beside Tasks: every quarterly call
for that account, its status, who ran it and what was covered. The portfolio
grid in the Customers area answers "who is missing one"; this answers "what is
the story on this account", which is the question you have when you are already
looking at them.

- **⚠ NOT behind `cs_layer`, and it sits with Tasks rather than with Health.**
  `healthchecks` is call *scheduling*; `cs_health_*` is the CS layer's *scoring*.
  The names are unfortunate and the two tabs now sit near each other, so the
  distinction is restated at the call site. PMs and consultants run these calls
  — hiding the tab from them would hide their own work.
- **⚠ One definition of "overdue", in `lib/healthchecks.ts`.** It was inline in
  `CustomersView` and derived again in `buildCustomerIndex`; a per-customer tab
  would have made a third copy of a rule that must not drift — exactly how the
  allocation bands ended up reading "Normal" on a card and "Med" in the grid
  beneath it. `CustomersView` now imports `hcStatus`, `HC_STATUS_STYLE`,
  `quarterList` and `fmtHcDate` rather than keeping its own.
  **`overdue` is derived, never stored**: a stored flag is wrong the morning
  after the date passes and nobody re-saves the row.
- **A completed check wins over a scheduled one in the same quarter.** A call
  that happened is not made un-held by a second row someone left booked.
- **Marking a check held writes the customer's timeline** — the existing PUT
  inserts a `call` activity with the topics and notes, once, on the transition.
  The tab says so under the list, because what gets typed here is what shows up
  on Activity later.
- **A past quarter stays selectable when editing an old check.** Offering only
  future quarters would silently move a historical row into the current one on
  save.
- **`GET /api/healthchecks?customerNsId=` was added** for this tab; unscoped
  still returns everything, which the portfolio grid needs to build its matrix.
- The empty state says no check has been *recorded*, not that none happened —
  only what was booked or logged in this app appears.

### Contact names — first and last, with `name` still the display field

`pm_crm_contacts` has carried `first_name` / `last_name` since it was created,
and **nothing wrote them**: POST accepted `firstName`/`lastName` and derived
`name`, PATCH ignored both, and the form only ever showed one "Full name" box.
The fifth instance of this module's recurring bug — a capable route with no
caller. Both forms now have two fields and PATCH accepts them.

- **⚠ `name` AND ITS PARTS MOVE TOGETHER, ALWAYS.** `name` is what everything
  else reads: the list ordering, the search, the Loop-vs-customer split on the
  status report, the CSM agent's addressee. A PATCH that set `first_name`
  without recomputing `name` would leave the contact rendering, searching and
  being emailed under the old spelling — invisible until it matters. Sending
  parts recomputes `name`; sending `name` alone leaves the parts untouched
  rather than guessing where to split it.
- **A rename can never blank the display name.** If both parts are cleared the
  recomputation is skipped: a contact with no name is unfindable, and clearing
  both is far more likely a slip than an intention.
- **⚠ 815 contacts predate the columns and were NOT backfilled.** `splitName()`
  pre-fills the two boxes in the editor so a human sees the proposal and can
  fix it before saving — the same shape as the role suggestions. It is a
  suggestion, not a rule: "van der Berg" and anything with a suffix will split
  wrongly, which is exactly why it fills a form rather than writing to the
  database.
- **The API is camelCase** (`firstName`, `lastName`), matching `customerNsId`
  and `jobTitle` on the same route. The columns are snake_case; the boundary is
  the route.
- Search still matches on `name` only, which is correct now that the two are
  kept in step — a last name is inside it.

### UI corrections from a CSM's reading of it (October 2026)

- **⚠ "Health" and "Health checks" were adjacent tabs on the same customer
  page.** One is the quarterly customer call, the other a churn judgment. A code
  comment warned the names were unfortunate and they shipped side by side
  anyway — nobody gets that right from a label. The CS tab is now **Risk**, and
  **Profile folded into it**: both answered "what does the CS layer think", and
  neither filled a tab alone. Nine tabs became seven.
- **A customer opened from a worklist had no sense of place.** The bar
  deliberately highlights nothing during that jump (claiming "you are on Focus"
  while a customer page is open would be a lie), which left a full-page account
  view with no breadcrumb and no way back but Close. `backLabel` now renders a
  `← Focus` / `← Accounts` crumb, set by whichever screen opened it.
- **Focus's six "why" paragraphs are now conditional.** They started
  always-visible on the principle that a worklist nobody trusts is one that does
  not say why something is on it. True the first read, wrong every morning
  after: six justifications above six short lists is prose you scroll past.
  **An empty section keeps its sentence** — there it IS the content, the only
  thing explaining why you are looking at nothing — and a populated one hides it
  behind "why?".

- **Four labels meant different things at two levels.** `Contacts`, `Tasks`,
  `Projects` and `Health checks` each exist twice — across the whole book in the
  Customers bar, and as a tab on one account — at identical weight, with nothing
  saying which you were in. The bar now says **All contacts · All tasks · All
  projects · Health check grid**; the account tabs stay short, because the
  account is the context.
- **The Activity tab stacked four blocks before any history.** The commitments
  panel now collapses to its header when nothing is outstanding — the prompt to
  log one stays as a button rather than a paragraph explaining emptiness. And
  the `Process →` jump moved to the right of the row, beside the links: state
  belongs next to the title, actions on the right, and 38 of 46 rows had both
  competing for the same space.
- **"Mine" named nobody.** It now reads `Mine — Shai Aradais`, and a login with
  no matching NetSuite employee gets a line saying so instead of silently
  showing the whole book with the option absent.

Still open, and worth deciding before reorganising further: a customer page
with this many tabs is trying to be an entire application. Which three a CSM
actually lives in should come from a CSM, not from a guess.

### The morning digest — the first thing that leaves the app

`lib/digest.ts` · `app/api/cs/cron/digest` · `scripts/try-digest.ts`

Nothing in this application reached a person who was not already looking at it.
Two crons ran at 07:00, produced findings, and told nobody; assigning someone a
task did not notify them. Every surface was pull.

One message per person at **08:00 on weekdays** — after scoring and the agent,
so it reads what the night produced rather than racing it. Tasks due, promises
made, health checks to book, accounts gone quiet, drafts waiting.

- **⚠ It sends to NOBODY until `DIGEST_RECIPIENTS` is set, and that default is
  the feature.** A daily message that is wrong or noisy gets muted inside a
  week, and a muted channel is worse than none. Unset = a dry run reporting what
  it *would* send. One address to trial, `*` once it is trusted.
- **An empty digest is not sent.** "Nothing today", every day, is how people
  learn to ignore the one that matters. Silence is a valid and common output.
- **⚠ DMs need three scopes the token does not have.** Probed October 2026:
  `auth.test` succeeds, `users.lookupByEmail` and `conversations.list` both
  return `missing_scope`. Add `users:read`, `users:read.email` and `im:write`
  to the Slack app and reinstall. Until then each digest falls back to
  `DIGEST_SLACK_CHANNEL`, and the response says so rather than being quietly
  different from what was asked for.
- **⚠ Active staff only.** `getStaffRoster()` deliberately includes people who
  have left; the first real run built a digest for a consultant who left in
  April. Messaging someone who no longer works here ends a daily message's
  credibility on day one.
- **⚠ The annual never-held health-check tail is excluded.** The first run gave
  one consultant 19 items, 16 of them "never held (annual)" — a backlog nobody
  can act on, pushed daily. The digest carries accounts on a real clock
  (quarterly or twice-yearly, meaning contract value or a renewal); the annual
  tail stays on Focus, ranked, to be worked through by choice.
- Drafts are **cs_layer only** inside the digest: surfacing proposed outreach to
  the delivery team would put a risk judgment in front of exactly the people the
  boundary exists to keep it from.

After those two gates the real output is **3 people, 3–6 items each** — which is
the shape a morning message has to have to survive.

### Two non-negotiables from the spec

**Draft, never send.** Every outbound email is a draft awaiting human approval. This is a
permanent feature, not a v1 safety measure. It happens to be enforced by the architecture:
email sends through the *signed-in user's* Gmail token, so a cron job has no way to send
even if someone wired one up. Don't "fix" that by adding a service sender.

**Agent output never lands in system-of-record tables.** Health scores, flags, profiles and
drafts are opinions — always attributed, always timestamped, always reviewable. The `cs_`
prefix makes the seam visible at schema level.

### `customer_ns_id` is the join key — and `lib/cs-customers.ts` is what produces it

Everything joins on the NetSuite `customer` internal id, stored as **text, with no foreign
key**: the customer master is NetSuite, there is no `customers` table in Postgres. Eleven
tables already follow this (the five portal tables, `healthchecks`, and the `cs_*` tables).

The dashboard otherwise deals only in *projects*, so resolving a customer needs care:

| Trap | Reality |
|---|---|
| `job.companyname` | The **project** name in this account, not the client's. Never use it as a customer identifier |
| `BUILTIN.DF(customer)` | The customer's display *label*, not its id. `fetchActiveProjects()` selects both — use `customer_ns_id` for identity, `customer_name` for display |
| `timebill.customer` | A **job** id, not a customer id. Roll up `timebill.customer → job.id → job.customer` |
| `supportcase.company` | A customer id OR a job id. `/api/cases` returns it raw as `companyId` (the Tasks tab's Cases sub-tab matches it to a project) plus the resolved `customerNsId` |

`lib/cs-customers.ts` owns all of it: `fetchCsCustomers()` (the canonical list),
`fetchCustomerProjectIndex()` (job ↔ customer, both directions),
`fetchCustomerHours(days)`, `fetchCustomerLastActivity()`, `customerOfProject()`.

**The customer universe is `isinactive='F' AND entitystatus = 13`** — the same filter the
Customers tab uses, defined once in `fetchCsCustomers()` and re-exported by
`/api/customers`. Don't write that filter a second time anywhere. A customer with live work
but a different NetSuite status will not be scored; revisit once contracts are loaded.

### Setup (both steps are manual, and both are easy to forget)

1. Paste `supabase/cs-agent-schema.sql` into the Supabase SQL editor. Safe to re-run — every
   statement is `IF NOT EXISTS` / `OR REPLACE`. There is no migration runner in this repo.
2. Set `CRON_SECRET` in Vercel (Production, Preview, Development) and **redeploy**. Vercel
   sends it automatically as `Authorization: Bearer …` once the var exists.

Verify both at once: `GET /api/cs/cron/health` with that bearer token returns
`{"ok":true,"snapshotsExisting":N}`. A 500 naming the SQL file means the schema never ran;
a 503 means `CRON_SECRET` is unset; a 307 means the deploy predates the `proxy.ts` exemption.

### Gotchas

- **`timetype = 'A'` is mandatory on every timebill query here.** Unfiltered, 17,017 of
  32,308 rows are `'B'` (allocated) — a forward-dated forecast, not work done. The most
  recent "activity" for the largest bucket sits **104 days in the future**, so a silent
  account reads as busy: the exact state this module exists to detect. `/api/time-analysis`
  and `/api/msa` apply no timetype filter — **do not copy their queries.** Follow
  `fetchActualHours` in `lib/netsuite.ts`.
- **Exclude `LEAVE_PROJECT_IDS` from customer rollups**, or a consultant's PTO reads as
  customer engagement.
- **Most customers are quiet, and that is mostly fine** — 40 of 55 had no actual hours in
  90 days when measured 18 Sep 2026, because their implementation finished. The silence
  rules in `03-HEALTH-SCORING.md` would flag nearly all of them on day one. Only a contract
  distinguishes "delivered and done" from "going quiet", so **Phase 3 (contracts) must land
  before Phase 2 (rules engine)**, inverting the order in `07-BUILD-SEQUENCE.md`. If
  `/api/cs/customers` ever reports a *low* quiet count, the timetype filter has broken — it
  is a canary, not just a statistic.
- **⚠ The chosen universe covers barely half the accounts with delivery history.**
  `entitystatus = 13` yields **55** customers, but **111** have logged actual time at some
  point — so **60 customers with real history are never scored**. That is more than are
  scored. The Customers-tab filter was chosen for consistency with the existing UI, but an
  account going quiet outside it is invisible to the very module built to notice.
  Re-examine when contracts land. `npx tsx --env-file=.env.local scripts/verify-cs-customers.ts`
  prints the current numbers.
- **`supportcase.company` is often a JOB, not a customer — 596 of 1080 cases.** Joining it
  straight to `customer` loses over half the ticket history. Yield Engineering reads as
  having **zero** cases when it actually has 142, the most in the account, hung off its
  Managed Services Agreement job. Roll up the same way as timebill: `case.company` may be
  either a customer id or a job id, so query `IN (customerId, ...itsJobIds)`. The Cases tab
  itself is fine — it resolves through `entity`, whose `altname` renders as
  `"Customer : Job Name"`. It is the programmatic join that breaks.
- **`supportcasemessage` is NOT queryable in SuiteQL** ("Invalid search type"), so threaded
  replies are out of reach. `supportcase.incomingmessage` holds the opening message only —
  enough for a pain point, not a resolution. The REST Record API is the fallback if replies
  are ever needed.
- **Support Cases tab edits priority, status and assignee inline** (`EditableCell` in
  `CasesView.tsx` → `PATCH /api/cases/[id]` → `lib/support-case-edit.ts`). Any signed-in
  user can edit; the write goes through the integration user, so NetSuite's system notes
  show that user and the route logs the editor's email instead. Every PATCH is read back
  with SuiteQL and a field NetSuite silently ignored comes back as a 502, never as saved.
  Dropdowns come from `GET /api/cases/options`: `supportcasestatus` / `supportcasepriority`
  (falling back to the values existing cases use) and active employees with
  `issupportrep = 'T'`, the only people NetSuite accepts in `supportcase.assigned` (falling
  back to the roster). `/api/cases` returns the raw `statusId` / `priorityId` / `assignedId`
  the editors need. Setting a closed status drops the case off the open list immediately.
- **Case bodies are full Outlook HTML email and ~89% of the volume is disposable.** Yield
  Engineering's 142 cases carry **3,033,670** raw characters; stripping markup and quoted
  replies leaves 333k. Without that reduction a single customer's corpus does not fit a
  model call. `stripHtml` / `stripQuotedReply` in `lib/cs-profile-corpus.ts`.
- **Time-entry memos are the richest source of manual processes, and they repeat.** 3,732
  memos on one account reduce to ~1,100 unique lines; "CU" and "Updates" appear hundreds of
  times. `dedupeMemos` keeps the count, because a phrase written thirty times describes a
  routine activity — which is exactly what a cross-sell case is made of.
- **SuiteQL returns dates as M/D/YYYY, which does not sort lexicographically.**
  `"9/8/2026" > "10/1/2026"` as strings, so a JS string-max over raw NetSuite dates picks
  September over October. `fetchCustomerLastActivity` normalises with
  `TO_CHAR(MAX(trandate), 'YYYY-MM-DD')` so both the SQL max and any later comparison are
  correct. This was a live bug — it made three customers read as quieter than they were.
- **`cs_health_*` is not the `healthchecks` table.** `healthchecks` is quarterly call
  *scheduling* and unrelated to scoring. Its DDL lives only in a comment block at
  `app/api/healthchecks/route.ts:6-23` — there is no `.sql` file for it.
- **`lib/cs-permissions.ts` must never be imported by a client component.** It carries a
  runtime `window` guard for that reason. `lib/constants.ts` is client-imported, so
  `PTO_APPROVER_EMAILS` already ships in browser bundles — survivable for leave approval,
  not for "which customers we think are churning". Check with
  `grep -r CS_LAYER .next/static` after a build; it must return nothing.
- **Only `/api/cs/cron` is exempt from the login redirect in `proxy.ts`** — deliberately
  narrow. Every other CS route needs a session *and* `requireCsLayer()`. A CS route that
  307s to `/login` has been put under the cron path by mistake.
- **The spec's three-role matrix is not implemented.** `01-DATA-MODEL.md` defines
  Consultant / PM / CS-Owner tiers; `cs_layer` is a binary allow-list, because this app has
  no role model at all (three hardcoded email lists in three files). Conscious deviation —
  revisit when a second CS permission needs to exist.
- **RLS is deliberately off on `cs_*`.** They are reached only through the service-role
  client, which bypasses RLS, so it would be decorative. If a customer-facing surface is
  ever built on them, add RLS first and follow `supabase/portal-schema.sql`.
- **`cs_outreach_drafts.expires_at` and snapshot retention have columns but no enforcement.**
  Draft expiry belongs with the queue in Phase 4; the snapshot prune belongs in the nightly
  job once there is history to roll up.

### Health check motion (Phase 5)

`lib/cs-healthcheck.ts` · `app/api/cs/motions/health-check/route.ts`. Triggered from a flag
in Triage — "Draft health check" — and lands in the Drafts queue. Nothing sends.

**The no-fabrication rule is enforced by withholding, not by instruction.** `quotableFacts()`
filters the profile BEFORE the model sees it: high confidence is usable, medium only if the
profile is human-verified, anything inferred or low-confidence is withheld entirely. The
model cannot reference an unverified pain point because it is never told one exists. A
prompt instruction not to fabricate is a request; withholding the material is a guarantee.
The withheld count is reported so a thin draft is visibly thin *data*, not a weak model.

**Never let the email mention internal metrics.** The first real draft opened with "noticed
our logged hours have been pretty quiet lately" — which to the customer reads as "we noticed
we haven't billed you recently". The silence is *why we write*, not *what we write about*.
The flag and the hours are now passed to the model explicitly labelled internal-only, for
its rationale to the reviewer; the email itself talks about what happened on the customer's
side. Verified by re-running: the draft now opens on a manual process that got solved.

**`lintDraft()` catches the corporate filler the spec names** ("hope this email finds you
well", "circling back", "touching base"…). Surfaced to the reviewer rather than silently
rewritten — the draft is theirs to judge.

Try it without a database: `npx tsx --env-file=.env.local scripts/try-cs-healthcheck.ts "Oxide"`
(set `VERIFIED=1` to see what a human-verified profile unlocks).

### Release matching and per-customer PDFs (Phase 6)

`lib/cs-release.ts` · `app/api/cs/releases/route.ts` (ingest) ·
`app/api/cs/releases/match/route.ts` · `components/reports/ReleasePdf.tsx` ·
`components/dashboard/CsReleases.tsx` · `app/api/cs/motions/release/route.ts` (covering email).
The **Releases** toggle on the CS tab.

**Manual paste is a first-class path, not a fallback.** Release note formats change, and an
ingestion pipeline that breaks twice a year at exactly the moment you need it is worse than
a paste box. Re-pasting a version **replaces** its items so a corrected parse does not leave
the old one behind to be matched against.

**One model call per customer, deliberately.** Asking one call to reason about fifteen
customers produces fifteen versions of the same paragraph — the exact failure the spec warns
about. A single customer failing is collected into `warnings` and the rest of the run stands.

**The spec's validation test is computed, not left to judgement.** The match run reports the
highest overlap between any two customers' matched sets, and warns above 80%: *if the
documents read alike, the matching is not working and the profiles are too thin.* A generic
"personalised" document is worse than sending nothing.

**A match with no reasoning is discarded.** The reasoning text appears verbatim in the
customer's PDF and is the entire product; without it the item arrives as a bare bullet the
vendor already sent them.

**PDF caps at 7 items and states the overflow** — never truncates silently. A document with
thirty items *is* a release note, which is the thing they already ignore.

**`scripts/verify-release-pdf.tsx` needs `PDF_FONT_DIR` on the command line**
(`PDF_FONT_DIR=./public/fonts npx tsx …`), same as the status-report check. `Font.register`
runs at module load, so setting it inside the script is too late — imports are hoisted above
the assignment and fonts resolve to `C:\fonts`. It renders at three volumes (tidy, at the
cap, over it) because the original status-report check passed for months on a tidy fixture
and missed exactly the overflow cases.

### QBR packs (Phase 7)

`lib/cs-qbr.ts` · `app/api/cs/qbr/route.ts` · `components/dashboard/CsQbr.tsx`.
Appears at the bottom of a customer's profile panel.

**Two artefacts, separated at the TYPE level.** `CustomerFacingPack` has nowhere to put
consultant sentiment, a health score or a flag — the fields do not exist on it. The spec
says sentiment never appears in the customer-facing pack, and "remember not to render that
field" is not a safeguard. A renderer handed the customer pack cannot leak the briefing
because it was never given it.

**The internal briefing is shown first and given the most room**, because the spec is right
that it is the more valuable half: "what a good CSM would have in their head walking into
the room." It carries health, contract position, consultant sentiment, open commitments in
both directions, and what not to raise.

**Cadence is derived from contract value**, with one override: a notice deadline inside 180
days promotes an account to quarterly regardless of size. A QBR should always land
comfortably before the notice deadline, not after it.

**Missing kickoff goals are reported as a gap, never filled with prose.** No structured
success criteria exist anywhere in the account, so the outcomes-against-goals section says
so. The spec: that gap is itself a finding, and the fix is upstream — capture success
criteria at kickoff.

**`validateNextSteps()` rejects a pack where every step is chargeable.** "A pack where every
recommendation has a price tag reads as a sales document and the whole framing collapses."
At least one suggestion must cost the customer nothing.
