import crypto from "crypto";

const ACCOUNT_ID      = process.env.NETSUITE_ACCOUNT_ID!;
const CONSUMER_KEY    = process.env.NETSUITE_CONSUMER_KEY!;
const CONSUMER_SECRET = process.env.NETSUITE_CONSUMER_SECRET!;
const TOKEN_ID        = process.env.NETSUITE_TOKEN_ID!;
const TOKEN_SECRET    = process.env.NETSUITE_TOKEN_SECRET!;

const BASE_URL    = `https://${ACCOUNT_ID}.suitetalk.api.netsuite.com`;
const SUITEQL_URL = `${BASE_URL}/services/rest/query/v1/suiteql`;

// ─── OAuth 1.0a (manual — NetSuite TBA, HMAC-SHA256) ─────────────────────────

function pct(s: string): string {
  return encodeURIComponent(s)
    .replace(/!/g, "%21").replace(/'/g, "%27")
    .replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\*/g, "%2A");
}

function buildOAuthHeader(method: string, fullUrl: string): string {
  const ts  = String(Math.floor(Date.now() / 1000));
  const nc  = crypto.randomBytes(16).toString("hex");

  // Separate base URL from query params — both go into the signature
  const urlObj  = new URL(fullUrl);
  const baseUrl = `${urlObj.protocol}//${urlObj.host}${urlObj.pathname}`;

  // Collect params: URL query params + OAuth params (NO realm, NO oauth_signature)
  const params: Array<[string, string]> = [];
  urlObj.searchParams.forEach((v, k) => params.push([k, v]));
  params.push(["oauth_consumer_key",     CONSUMER_KEY]);
  params.push(["oauth_nonce",            nc]);
  params.push(["oauth_signature_method", "HMAC-SHA256"]);
  params.push(["oauth_timestamp",        ts]);
  params.push(["oauth_token",            TOKEN_ID]);
  params.push(["oauth_version",          "1.0"]);

  // Sort by encoded key, then encoded value
  const normalized = params
    .map(([k, v]): [string, string] => [pct(k), pct(v)])
    .sort(([ak, av], [bk, bv]) => ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : 1)
    .map(([k, v]) => `${k}=${v}`)
    .join("&");

  const baseString   = `${method.toUpperCase()}&${pct(baseUrl)}&${pct(normalized)}`;
  const signingKey   = `${pct(CONSUMER_SECRET)}&${pct(TOKEN_SECRET)}`;
  const signature    = crypto.createHmac("sha256", signingKey).update(baseString).digest("base64");

  return [
    `OAuth realm="${ACCOUNT_ID}"`,
    `oauth_consumer_key="${pct(CONSUMER_KEY)}"`,
    `oauth_nonce="${nc}"`,
    `oauth_signature="${pct(signature)}"`,
    `oauth_signature_method="HMAC-SHA256"`,
    `oauth_timestamp="${ts}"`,
    `oauth_token="${pct(TOKEN_ID)}"`,
    `oauth_version="1.0"`,
  ].join(", ");
}

// ─── SuiteQL executor ─────────────────────────────────────────────────────────

// Shared fetch with retry on 429 (concurrency-limit exceeded). Waits 1 s, 2 s, 4 s.
async function suiteqlFetch(fullUrl: string, body: string): Promise<Response> {
  const method = "POST";
  const MAX_RETRIES = 3;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const auth = buildOAuthHeader(method, fullUrl); // fresh nonce + timestamp each attempt

    let res: Response;
    try {
      res = await fetch(fullUrl, {
        method,
        headers: {
          "Authorization": auth,
          "Content-Type":  "application/json",
          "Prefer":        "transient",
        },
        body,
      });
    } catch (err: unknown) {
      const cause = err instanceof Error ? err.cause : err;
      throw new Error(`SuiteQL fetch failed (network): ${String(err)} | cause: ${JSON.stringify(cause)}`);
    }

    if (res.status === 429 && attempt < MAX_RETRIES) {
      const wait = Math.min(1000 * Math.pow(2, attempt), 4000); // 1 s, 2 s, 4 s
      console.warn(`[SuiteQL] 429 concurrency limit — retrying in ${wait}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
      await new Promise(r => setTimeout(r, wait));
      continue;
    }

    return res;
  }

  throw new Error("SuiteQL retry loop exited unexpectedly");
}

export async function runSuiteQL<T = Record<string, string>>(
  query: string,
  params: (string | number)[] = []
): Promise<T[]> {
  let q = query;
  for (const p of params) {
    const safe = typeof p === "number" ? String(p) : `'${String(p).replace(/'/g, "''")}'`;
    q = q.replace("?", safe);
  }

  const fullUrl = `${SUITEQL_URL}?limit=1000`;
  const res = await suiteqlFetch(fullUrl, JSON.stringify({ q }));

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`SuiteQL error ${res.status}: ${text}`);
  }

  const data = await res.json();
  return (data.items ?? []) as T[];
}

// Paginating variant — fetches all pages (use for queries that may exceed 1000 rows)
export async function runSuiteQLAll<T = Record<string, string>>(
  query: string,
  params: (string | number)[] = []
): Promise<T[]> {
  const PAGE = 1000;
  const all: T[] = [];
  let offset = 0;

  while (true) {
    let q = query;
    for (const p of params) {
      const safe = typeof p === "number" ? String(p) : `'${String(p).replace(/'/g, "''")}'`;
      q = q.replace("?", safe);
    }

    const fullUrl = `${SUITEQL_URL}?limit=${PAGE}&offset=${offset}`;
    const res = await suiteqlFetch(fullUrl, JSON.stringify({ q }));

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`SuiteQL error ${res.status}: ${text}`);
    }

    const data = await res.json();
    const items = (data.items ?? []) as T[];
    all.push(...items);

    if (items.length < PAGE) break;
    offset += PAGE;
  }

  return all;
}

// ─── NetSuite REST metadata catalog ───────────────────────────────────────────

export async function fetchFieldSelectOptions(
  recordType: string,
  fieldId: string,
): Promise<{ id: string; label: string }[]> {
  const url    = `${BASE_URL}/services/rest/record/v1/metadata-catalog/${recordType}`;
  const method = "GET";
  const auth   = buildOAuthHeader(method, url);

  const res = await fetch(url, {
    method,
    headers: { "Authorization": auth, "Content-Type": "application/json" },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`NS metadata error ${res.status}: ${text}`);
  }

  const meta = await res.json();
  const fields: Record<string, unknown>[] = meta?.properties ?? [];
  const field = fields.find((f: any) => f.name === fieldId || f.id === fieldId) as any;
  if (!field?.enum) return [];

  return (field.enum as string[]).map((val: string, i: number) => ({
    id:    val,
    label: (field.enumNames?.[i] as string) ?? val,
  }));
}

// ─── NetSuite REST Record API (for projecttask dates) ─────────────────────────

export async function fetchRecord<T = Record<string, unknown>>(
  recordType: string,
  id: number
): Promise<T> {
  const url    = `${BASE_URL}/services/rest/record/v1/${recordType}/${id}`;
  const method = "GET";
  const auth   = buildOAuthHeader(method, url);

  const res = await fetch(url, {
    method,
    headers: {
      "Authorization": auth,
      "Content-Type":  "application/json",
    },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`NS REST error ${res.status}: ${text}`);
  }

  return res.json() as Promise<T>;
}

export async function searchRecords<T = Record<string, unknown>>(
  recordType: string,
  query: string,
  limit = 5,
): Promise<T[]> {
  const url    = `${BASE_URL}/services/rest/record/v1/${recordType}?q=${encodeURIComponent(query)}&limit=${limit}`;
  const method = "GET";
  const auth   = buildOAuthHeader(method, url);

  const res = await fetch(url, {
    method,
    headers: { "Authorization": auth, "Content-Type": "application/json" },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`NS search error ${res.status}: ${text}`);
  }

  const data = await res.json();
  // REST list responses wrap items in { items: [...] }
  return (data.items ?? []) as T[];
}

export async function postRecord(
  recordType: string,
  fields: Record<string, unknown>,
): Promise<string> {
  const url    = `${BASE_URL}/services/rest/record/v1/${recordType}`;
  const method = "POST";
  const auth   = buildOAuthHeader(method, url);

  const res = await fetch(url, {
    method,
    headers: { "Authorization": auth, "Content-Type": "application/json" },
    body: JSON.stringify(fields),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`NS POST error ${res.status}: ${text}`);
  }

  const location = res.headers.get("Location") ?? "";
  const idMatch  = location.match(/\/(\d+)$/);
  if (!idMatch) throw new Error("Could not extract new record ID from NetSuite response");
  return idMatch[1];
}

export async function patchRecord(
  recordType: string,
  id: number,
  fields: Record<string, unknown>
): Promise<void> {
  const url    = `${BASE_URL}/services/rest/record/v1/${recordType}/${id}`;
  const method = "PATCH";
  const auth   = buildOAuthHeader(method, url);

  const res = await fetch(url, {
    method,
    headers: {
      "Authorization": auth,
      "Content-Type":  "application/json",
    },
    body: JSON.stringify(fields),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`NS PATCH error ${res.status}: ${text}`);
  }
}

export async function deleteRecord(recordType: string, id: number): Promise<void> {
  const url    = `${BASE_URL}/services/rest/record/v1/${recordType}/${id}`;
  const method = "DELETE";
  const auth   = buildOAuthHeader(method, url);

  const res = await fetch(url, { method, headers: { "Authorization": auth } });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`NS DELETE error ${res.status}: ${text}`);
  }
}


// ─── Queries ─────────────────────────────────────────────────────────────────

/**
 * "delivery" — Implementation/Service jobs (jobtype 1, 2), the Projects tab's
 * main list and every other caller.
 * "support" — Managed Services Agreement, General Consulting and the
 * Standard/Premium/Platinum Support types, for the Support projects tab.
 * Matched on the jobtype NAME, like /api/msa and /api/consulting-projects, so a
 * renumbered or newly added type still resolves.
 */
export type ProjectScope = "delivery" | "support" | "msaTasks";

const SCOPE_FILTER: Record<ProjectScope, string> = {
  delivery: "jobtype IN (1, 2)",
  support: `(
         LOWER(BUILTIN.DF(jobtype)) LIKE '%managed service%'
      OR LOWER(BUILTIN.DF(jobtype)) LIKE '%general consulting%'
      OR LOWER(BUILTIN.DF(jobtype)) LIKE '%support%'
    )`,
  // Tasks tab only: MSA projects a PM has opted in with the
  // custentity_loop_msa_show_in_pm_dash_task checkbox. Tested = 'T' because
  // SuiteQL omits a never-ticked checkbox rather than returning 'F'.
  msaTasks: `LOWER(BUILTIN.DF(jobtype)) LIKE '%managed service%'
      AND custentity_loop_msa_show_in_pm_dash_task = 'T'`,
};

// Support-only fields, selected only for that scope so a field missing on the
// account can't break the delivery list every other feature reads:
//   custentity9            — contracted hours per month
//   custentity_renewal_date — when the agreement renews
// custentity9 is a List field: the raw value is the option's internal id (the
// "20" option reads back as 2), so take the display text and parse that.
const SCOPE_EXTRA_COLUMNS: Record<ProjectScope, string> = {
  delivery: "",
  msaTasks: "",
  support: `,
      BUILTIN.DF(custentity9)              AS monthly_hours,
      custentity_renewal_date              AS renewal_date`,
};

export async function fetchActiveProjects(scope: ProjectScope = "delivery") {
  return runSuiteQL<{
    id: string;
    entityid: string;
    companyname: string;
    customer_name: string | null;
    customer_ns_id: string | null;
    startdate: string | null;
    golive_date: string | null;
    entitystatus: string;
    jobtype: string;
    jobtype_name: string | null;
    project_manager_id: string | null;
    clickup_url: string | null;
    budget_hours: string;
    remaining_hours: string;
    user_notes: string | null;
    slack_canvas_id: string | null;
    slack_channel: string | null;
    project_folder: string | null;
    /** Support scope only. */
    monthly_hours?: string | null;
    renewal_date?: string | null;
  }>(`
    SELECT
      id,
      entityid,
      companyname,
      -- customer_name is the display label; customer_ns_id is the raw id, and the
      -- key everything in the CS layer joins on (see lib/cs-customers.ts). Note
      -- companyname above is the PROJECT name in this account, not the client's.
      BUILTIN.DF(customer)                 AS customer_name,
      customer                             AS customer_ns_id,
      startdate,
      custentity_project_golive_date       AS golive_date,
      entitystatus,
      jobtype,
      BUILTIN.DF(jobtype)                  AS jobtype_name,
      projectmanager                       AS project_manager_id,
      custentity20                         AS clickup_url,
      custentity_ceba_project_budget_hours AS budget_hours,
      custentity_project_remaining_hours   AS remaining_hours,
      custentity_user_notes                AS user_notes,
      custentity_slack_canvas_id           AS slack_canvas_id,
      custentity_slack_channel             AS slack_channel,
      custentity_project_folder            AS project_folder${SCOPE_EXTRA_COLUMNS[scope]}
    FROM job
    WHERE entitystatus = 2
      -- An inactivated project can still sit at In Progress; it must not show.
      AND isinactive = 'F'
      AND ${SCOPE_FILTER[scope]}
    ORDER BY custentity_project_golive_date ASC
  `);
}

// ─── Manually set project status ─────────────────────────────────────────────
//
// custentity_loop_internal_status is a List/Record field on the project (job)
// pointing at customlist_project_internal_statuses: On Track / At Risk / Critical /
// Not set. The PM sets it from the Projects tab dropdown.
//
// Values are matched by NAME, never by internal id, so reordering or re-creating
// the list values in NetSuite doesn't break the mapping. Read separately from
// fetchActiveProjects so a missing field degrades to "Not set" instead of
// failing the whole Projects tab.

export const PROJECT_STATUS_FIELD = "custentity_loop_internal_status";
export const PROJECT_STATUS_LIST  = "customlist_project_internal_statuses";

export const PROJECT_STATUS_NAMES: Record<"green" | "yellow" | "red" | "hold" | "unset", string> = {
  green:  "On Track",
  yellow: "At Risk",
  red:    "Critical",
  hold:   "On Hold",
  unset:  "Not set",
};

export async function fetchProjectStatuses(projectIds: number[]) {
  if (projectIds.length === 0) return [];
  const placeholders = projectIds.map(() => "?").join(", ");
  return runSuiteQL<{ id: string; status: string | null }>(`
    SELECT id, BUILTIN.DF(${PROJECT_STATUS_FIELD}) AS status
    FROM job
    WHERE id IN (${placeholders})
  `, projectIds);
}

/**
 * Kick-off date (custentity_loop_kickoff_date) for Implementation and Service projects.
 * Its own query, like the status, so a missing field can't fail the Projects tab.
 */
export async function fetchKickoffDates(projectIds: number[]) {
  if (projectIds.length === 0) return [];
  const placeholders = projectIds.map(() => "?").join(", ");
  return runSuiteQL<{ id: string; kickoff_date: string | null }>(`
    SELECT id, custentity_loop_kickoff_date AS kickoff_date
    FROM job
    WHERE id IN (${placeholders})
  `, projectIds);
}

/** List value name → internal id, e.g. { "On Track": "1", ... }. */
export async function fetchProjectStatusOptions(): Promise<Record<string, string>> {
  const rows = await runSuiteQL<{ id: string; name: string }>(
    `SELECT id, name FROM ${PROJECT_STATUS_LIST} WHERE isinactive = 'F'`
  );
  const out: Record<string, string> = {};
  for (const r of rows) out[r.name.trim()] = String(r.id);
  return out;
}

export async function fetchProjectHours(projectId: number) {
  const rows = await runSuiteQL<{
    id: string;
    entityid: string;
    budget_hours: string;
    remaining_hours: string;
    hours_consumed: string;
  }>(`
    SELECT
      id,
      entityid,
      custentity_ceba_project_budget_hours                                      AS budget_hours,
      custentity_project_remaining_hours                                        AS remaining_hours,
      custentity_ceba_project_budget_hours - custentity_project_remaining_hours AS hours_consumed
    FROM job
    WHERE id = ?
  `, [projectId]);
  return rows[0] ?? null;
}

// Worked hours per employee per project.
//
// timetype='A' (actual) ONLY — allocated time must not be counted as work done.
// Without this filter the sums were roughly 2–5x too high on most projects: an
// unfiltered query returned 784h for Oxide against 313h actually logged, the
// rest being 'B' (allocated) rows. That drove a false "remaining hours look out
// of date" warning on 7 of 11 active projects. With the filter, logged actual
// hours match NetSuite's own consumed figure exactly on every active project.
//
// Same rule as fetchBillableHours; 'P' (planned) is excluded for the same reason.
export async function fetchTimebillHours(projectIds: number[]) {
  if (projectIds.length === 0) return [];
  const placeholders = projectIds.map(() => "?").join(", ");
  return runSuiteQL<{ employee: string; project_id: string; total_hours: string }>(`
    SELECT tb.employee, tb.customer AS project_id, SUM(tb.hours) AS total_hours
    FROM timebill tb
    WHERE tb.customer IN (${placeholders})
      AND tb.timetype = 'A'
    GROUP BY tb.customer, tb.employee
    ORDER BY tb.customer, total_hours DESC
  `, projectIds);
}

// Project-level billable hours: sum of billable-flagged actual time entries.
// timetype='A' = actual worked time (excludes billing-schedule 'B' rows);
// isbillable='T' = client-billable. Grouped by project (tb.customer).
export async function fetchBillableHours(projectIds: number[]) {
  if (projectIds.length === 0) return [];
  const placeholders = projectIds.map(() => "?").join(", ");
  return runSuiteQL<{ project_id: string; billable_hours: string }>(`
    SELECT tb.customer AS project_id, SUM(tb.hours) AS billable_hours
    FROM timebill tb
    WHERE tb.customer IN (${placeholders})
      AND tb.timetype = 'A'
      AND tb.isbillable = 'T'
    GROUP BY tb.customer
  `, projectIds);
}

/**
 * Project-level ACTUAL hours: all worked time regardless of billable flag.
 *
 * The counterpart to fetchBillableHours, for fixed-fee projects where time is
 * logged non-billable by design and billable-only sums would report nothing
 * consumed. Still timetype='A' — allocated ('B') and planned ('P') time is not
 * work done.
 */
export async function fetchActualHours(projectIds: number[]) {
  if (projectIds.length === 0) return [];
  const placeholders = projectIds.map(() => "?").join(", ");
  return runSuiteQL<{ project_id: string; actual_hours: string }>(`
    SELECT tb.customer AS project_id, SUM(tb.hours) AS actual_hours
    FROM timebill tb
    WHERE tb.customer IN (${placeholders})
      AND tb.timetype = 'A'
    GROUP BY tb.customer
  `, projectIds);
}

/**
 * Actual hours (timetype 'A') per project between two dates, inclusive — the
 * Support projects tab's "this month" figure against custentity9.
 */
export async function fetchActualHoursBetween(projectIds: number[], from: Date, to: Date) {
  if (projectIds.length === 0) return [];
  const placeholders = projectIds.map(() => "?").join(", ");
  const ns = (d: Date) =>
    `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
  return runSuiteQL<{ project_id: string; actual_hours: string }>(`
    SELECT tb.customer AS project_id, SUM(tb.hours) AS actual_hours
    FROM timebill tb
    WHERE tb.customer IN (${placeholders})
      AND tb.timetype = 'A'
      AND tb.trandate >= TO_DATE('${ns(from)}', 'MM/DD/YYYY')
      AND tb.trandate <= TO_DATE('${ns(to)}', 'MM/DD/YYYY')
    GROUP BY tb.customer
  `, projectIds);
}

// NOTE: pt.parent is selected so callers can tell real phase rows (top-level,
// parent IS NULL) from the individual task rows nested beneath them. Title
// matching alone is not enough — isPhaseRow() matches loosely on words like
// "planning" and "design", so a project's task list produces far more "phase"
// rows than it has phases.
export async function fetchProjectPhases(projectId: number) {
  return runSuiteQL<{
    phase_id: string;
    project_id: string;
    project_number: string;
    client: string;
    phase_name: string;
    budgeted_hours: string;
    actual_hours: string;
    phase_status: string;
    parent_id: string | null;
  }>(`
    SELECT
      pt.id                          AS phase_id,
      pt.project                     AS project_id,
      j.entityid                     AS project_number,
      j.companyname                  AS client,
      pt.title                       AS phase_name,
      pt.custeventceba_budget_hours  AS budgeted_hours,
      pt.actualwork                  AS actual_hours,
      pt.status                      AS phase_status,
      pt.parent                      AS parent_id
    FROM projecttask pt
    JOIN job j ON j.id = pt.project
    WHERE pt.project = ?
    ORDER BY pt.id ASC
  `, [projectId]);
}

export async function fetchAllPhases() {
  return runSuiteQL<{
    phase_id: string;
    project_id: string;
    project_number: string;
    client: string;
    phase_name: string;
    budgeted_hours: string;
    actual_hours: string;
    phase_status: string;
    parent_id: string | null;
  }>(`
    SELECT
      pt.id                          AS phase_id,
      pt.project                     AS project_id,
      j.entityid                     AS project_number,
      j.companyname                  AS client,
      pt.title                       AS phase_name,
      pt.custeventceba_budget_hours  AS budgeted_hours,
      pt.actualwork                  AS actual_hours,
      pt.status                      AS phase_status,
      pt.parent                      AS parent_id
    FROM projecttask pt
    JOIN job j ON j.id = pt.project
    WHERE j.entitystatus = 2
      AND j.isinactive = 'F'
      AND j.jobtype IN (1, 2)
    ORDER BY j.id, pt.id ASC
  `);
}

export interface JobResource { name: string; employeeType: string; department: string; targetUtilization: number; hireDate: string | null; }

/** Returns all active employees: { id → { name, employeeType, department, targetUtilization } }
 *  targetUtilization comes from the NS employee record (0-1 decimal). Defaults to 0.75 if unset. */
export async function getActiveJobResources(): Promise<Record<number, JobResource>> {
  const rows = await runSuiteQLAll<{
    id: string; firstname: string; lastname: string;
    employee_type: string; department: string | null;
    targetutilization: string | null; hiredate: string | null;
  }>(
    `SELECT id, firstname, lastname, BUILTIN.DF(employeetype) AS employee_type, BUILTIN.DF(custentity10) AS department, targetutilization, hiredate FROM employee WHERE isinactive = 'F' ORDER BY lastname, firstname`
  );
  const map: Record<number, JobResource> = {};
  for (const r of rows) {
    const name = `${r.firstname ?? ""} ${r.lastname ?? ""}`.trim();
    if (!name) continue;
    const raw = r.targetutilization !== null && r.targetutilization !== "" ? parseFloat(r.targetutilization) : NaN;
    // NS stores as 0-1 decimal (e.g. 0.75). Normalise if stored as 0-100.
    const targetUtilization = !isNaN(raw) ? (raw > 1 ? raw / 100 : raw) : 0.75;
    map[parseInt(r.id)] = { name, employeeType: r.employee_type ?? "", department: r.department ?? "", targetUtilization, hireDate: r.hiredate ?? null };
  }
  return map;
}
