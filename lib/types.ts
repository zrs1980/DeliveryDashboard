// ─── NetSuite Project ─────────────────────────────────────────────────────────

export interface NSProject {
  id: number;
  entityid: string;           // project number e.g. "406"
  companyname: string;        // client name
  startdate: string | null;
  golive_date: string | null; // custentity_project_golive_date
  entitystatus: number;
  jobtype: number;            // 1 = Implementation, 2 = Service
  clickup_url: string | null; // custentity20
  budget_hours: number;       // custentity_ceba_project_budget_hours
  remaining_hours: number;    // custentity_project_remaining_hours
}

// ─── Project Note ─────────────────────────────────────────────────────────────

export interface ProjectNote {
  id: string;       // timestamp-based unique id
  text: string;
  author: string;
  ts: string;       // ISO datetime string
}

// ─── ClickUp Task ─────────────────────────────────────────────────────────────

export interface CUTask {
  id: string;
  name: string;
  status: { status: string; color: string };
  due_date: string | null;    // Unix ms timestamp as string
  assignees: { id: number; username: string; color: string }[];
  tags: { name: string }[];
  time_estimate: number | null; // ms
  time_spent: number | null;    // ms
  url: string;
  list: { id: string; name: string };
  parent?: string | null;
  // Unix ms timestamps as strings. Returned by ClickUp on every task fetch and used
  // by the weekly status report to work out what actually closed inside the week.
  date_closed?: string | null;
  date_done?: string | null;
  /** When the task was created — the Metrics/KPIs cycle time starts here. */
  date_created?: string | null;
  date_updated?: string | null;
  dependencies?: Array<{ task_id: string; depends_on: string; type: number }>;
  // ClickUp's own priority: "urgent" | "high" | "normal" | "low", with orderindex
  // "1"–"4" (1 = urgent). Null when the task has no priority set.
  priority?: { id: string; priority: string; color: string; orderindex: string } | null;
  // Plain-text description. ClickUp returns both on the list fetch; text_content
  // is the cleaner of the two, description the fallback.
  description?: string | null;
  text_content?: string | null;
  // ClickUp task type. null = ordinary task; 1 = ClickUp's built-in Milestone
  // type (what "Set as Milestone" / converting a task to a milestone sets).
  custom_item_id?: number | null;
  /** Set server-side by fetchListTasks: custom_item_id is one of the
   *  workspace's milestone task types (built-in or custom-named). */
  is_milestone?: boolean;
}

// ─── Derived Project (enriched with ClickUp + health) ────────────────────────

export type ProjectHealth = "green" | "yellow" | "red" | "hold" | "unset";

/** What the Support projects tab shows beyond the shared Project fields. */
export interface SupportFields {
  /** custentity9 — contracted hours per month. Null when the field is empty. */
  monthlyHours: number | null;
  /** Actual time (timetype 'A') logged against the project in the current month. */
  monthActual: number;
  /** custentity_renewal_date, as YYYY-MM-DD. */
  renewalDate: string | null;
  /** Days from today to renewalDate; negative once it has passed. */
  renewalDaysLeft: number | null;
}

export interface Project {
  id: number;
  entityid: string;
  projectName: string;        // NetSuite job name e.g. "NetSuite Implementation"
  label: string;              // "Client — Project Name"
  client: string;
  /**
   * NetSuite `customer` internal id — the key the CS agent layer joins on.
   * Null on the handful of jobs with no customer set. `client` above is the
   * display name; this is the identity.
   */
  customerNsId: string | null;
  /**
   * "Implementation" | "Service" for the delivery list. Support projects
   * (/api/projects?scope=support) carry NetSuite's jobtype name instead, e.g.
   * "Managed Services Agreement".
   */
  projectType: string;
  /** Support projects only (/api/projects?scope=support). */
  support?: SupportFields;
  pm: string;
  goliveDate: string | null;
  /** custentity_loop_kickoff_date, YYYY-MM-DD. Implementation and Service projects. */
  kickoffDate?: string | null;
  daysLeft: number | null;
  isOverdue: boolean;
  budget_hours: number;
  actual: number;             // hours consumed = budget - remaining
  billableHours: number;      // billable-flagged timebill hours (isbillable='T', timetype='A')
  rem: number;                // remaining hours
  pct: number;                // 0–1 completion from ClickUp tasks
  burnRate: number;
  spi: number;
  budgetGap: number;
  /** Set by hand on the Projects tab (NetSuite custentity_loop_internal_status); "unset" until a PM picks one. */
  health: ProjectHealth;
  nsUrl: string;
  clickupUrl: string | null;
  clickupListId: string | null;
  tasks: CUTask[];
  blocked: CUTask[];
  clientPending: CUTask[];
  milestones: CUTask[];
  timebillWarning: boolean;   // remaining_hours drift flag
  notes: ProjectNote[];
  clickupError: string | null;
  isInternal?: boolean;        // true for standalone ClickUp lists with no NS project
  slackCanvasId: string | null;
  /** Google Drive folder for the project — custentity_project_folder on the NS job.
   *  Meeting transcripts are filed into a Transcripts subfolder beneath it. */
  projectFolderUrl: string | null;
}

// ─── Phase (projecttask) ─────────────────────────────────────────────────────

export interface ProjectPhase {
  phaseId: number;
  projectId: number;
  projectNumber: string;
  client: string;
  phaseName: string;
  phaseStart: string | null;
  phaseEnd: string | null;
  budgetedHours: number;
  actualHours: number;
  remainingHours: number;
  pctComplete: number;
  phaseStatus: string;
  /** The task's full NetSuite title; phaseName is the canonical short form ("Phase 1"). */
  phaseTitle?: string;
  /** Parent project task; null on a top-level (parent) task. Optional: not every source sets it. */
  parentId?: number | null;
  timelineRAG: "green" | "yellow" | "red" | "grey";
  budgetRAG: "green" | "yellow" | "red" | "grey";
}

// ─── Resource Allocation ──────────────────────────────────────────────────────

export interface TimebillRow {
  employee: number;
  project_id: number;
  total_hours: number;
}

export interface WeeklyAllocation {
  consultant: string;
  employeeId: number;
  weeks: Record<string, number>; // ISO week start (Mon) → hours
  byProject: Record<number, Record<string, number>>;
}

export interface ConsultantRosterEntry {
  employeeId:        number;
  name:              string;
  targetUtilization: number;
}

export interface NSAllocation {
  id: string;
  employeeId: number;
  employeeName: string;
  projectId: number;
  projectName: string;
  /**
   * Raw NetSuite jobtype display name — BUILTIN.DF(job.jobtype), e.g. "Implementation",
   * "Service", "Managed Services Agreement", "Technical Services", "Internal".
   *
   * Deliberately NOT a collapsed enum. It used to be "Implementation" | "Service" |
   * "Internal", which silently bucketed every other NetSuite type (Managed Services
   * Agreement included) into "Internal". Matches the convention already used by
   * /api/manager-review and TimeAnalysis. Says nothing about billable/utilized/
   * productive — read the classify* flags for that.
   */
  projectType: string;
  startDate: string;        // e.g. "3/16/2026"
  endDate: string;
  allocationUnit: string;   // "H" = hours, "P" = percentage
  percentOfMax: number;     // percentOfTime from NS (e.g. 32.5 = 32.5% of 40h/wk)
  hoursPerDay: number;      // fallback if percentOfMax is 0
  companyName: string;            // from job.companyname
  /**
   * The PM's allocation commentary for the PROJECT — the User Note on the NetSuite
   * job (Communication → User Notes) whose title is exactly "Resource Allocation Note".
   *
   * Project-level, not per-allocation, so it is identical across every allocation row
   * of a project. On the capacity-planning placeholder (419) it is what names the
   * prospects the held hours are for ("Yaffe/Phoenix/A-line"); elsewhere it carries
   * things like "On hold".
   *
   * NOT `resourceallocation.notes` — that field is empty on all 499 allocation records
   * in the account and is not where PMs write this.
   */
  resourceNote: string | null;
  /**
   * The NetSuite project TASK this allocation is booked against
   * (resourceallocation.projectTask), if any.
   *
   * Per-allocation, unlike [resourceNote] which is project-level. This is what
   * lets one project carry several independent streams of work: on 419
   * "Placeholder Project for Capacity Planning" each unsold deal is a task
   * (e.g. "Yaffe"), so hours can be held per prospect without inventing a
   * NetSuite project for a deal that has not closed.
   *
   * Sparse — 3 of 521 allocations carried one in August 2026. Null is the
   * normal case and must render as an ordinary project row.
   */
  taskId: string | null;
  taskName: string | null;
  /**
   * Remaining budget, DERIVED as budgetHours − consumedHours — not read from
   * job.custentity_project_remaining_hours, which is hand-maintained and drifts.
   * Null when the project has no budget set, so "unknown" stays distinguishable
   * from "nothing left".
   */
  remainingHours: number | null;
  budgetHours: number | null;     // from job.custentity_ceba_project_budget_hours
  /** Billable actual time: timetype='A' AND isbillable='T'. */
  billableHours: number;
  /** All actual time: timetype='A', billable or not. */
  actualHours: number;
  /** What was actually subtracted from budget — actualHours if fixed fee, else billableHours. */
  consumedHours: number;
  /** Monthly hour cap from job.custentity9 (MSA projects). Null when unset or unparseable. */
  monthlyCapHours?: number | null;
  /** Actual time (timetype='A') logged on the project in the current calendar month. */
  monthActualHours?: number;
  /**
   * Fixed fee, so time is logged non-billable by design and ALL actual time
   * counts against budget. From job.jobbillingtype, or the override list in
   * lib/constants.ts where that field isn't maintained.
   */
  isFixedFee: boolean;
  targetUtilization?: number;     // from employee.targetutilization (0–1 decimal, default 0.75)
  // Time classification — read straight off the NetSuite project (job) record.
  classifyAsUtilized?:   boolean;  // from job.isutilizedtime
  classifyAsProductive?: boolean;  // from job.isproductivetime
  classifyAsBillable?:   boolean;  // from job.custentity_ceba_is_billable
}
