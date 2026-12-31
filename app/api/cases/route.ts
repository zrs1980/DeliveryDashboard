import { NextResponse } from "next/server";
import { runSuiteQL, runSuiteQLAll } from "@/lib/netsuite";
import { getStaffRoster, nameFor } from "@/lib/roster";
import { fetchCustomerProjectIndex } from "@/lib/cs-customers";

export const revalidate = 0;

// SuiteQL (Oracle underneath) rejects an IN list over 1000 values, and this
// account has more cases than that — split every id list before it reaches IN.
const IN_BATCH = 900;
function batches<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += IN_BATCH) out.push(items.slice(i, i + IN_BATCH));
  return out;
}

export async function GET() {
  try {
    // JOIN customer table for company name (BUILTIN.DF on company/assigned returns raw IDs in SuiteQL).
    // assigned_id is the raw employee FK — mapped server-side via the live roster.
    // runSuiteQLAll, not runSuiteQL: one page is capped at 1000 rows and the
    // account has more cases than that, so the list stopped at exactly 1000.
    const rows = await runSuiteQLAll<{
      id: string;
      casenumber: string;
      title: string;
      status: string;
      priority: string;
      cust_name: string;
      company_id: string | null;
      assigned_id: string;
      createddate: string;
      lastmodifieddate: string;
    }>(`
      SELECT
        sc.id,
        sc.casenumber,
        sc.title,
        BUILTIN.DF(sc.status)   AS status,
        BUILTIN.DF(sc.priority) AS priority,
        e.altname               AS cust_name,
        -- The id, not just the label. sc.company is a customer id OR a job id
        -- (596 of 1080 are jobs), and dropping it meant a case could never be
        -- attributed to an account programmatically — entity.altname renders
        -- as "Customer : Job Name", which reads fine and joins to nothing.
        sc.company              AS company_id,
        sc.assigned             AS assigned_id,
        sc.createddate,
        sc.lastmodifieddate
      FROM supportcase sc
      LEFT JOIN entity e ON e.id = sc.company
      WHERE sc.isinactive = 'F'
      ORDER BY sc.lastmodifieddate DESC
    `);

    // Fetch latest message per case (best-effort — silently skip if table unavailable)
    let lastNoteMap: Record<string, string> = {};
    try {
      if (rows.length > 0) {
        const msgs: { supportcase: string; note: string; notedate: string }[] = [];
        for (const ids of batches(rows.map(r => r.id))) {
          msgs.push(...await runSuiteQL<{
            supportcase: string;
            note: string;
            notedate: string;
          }>(`
            SELECT scm.supportcase, scm.note, scm.notedate
            FROM supportcasemessage scm
            WHERE scm.supportcase IN (${ids.join(", ")})
            ORDER BY scm.supportcase, scm.notedate DESC
          `));
        }

        // Keep only the first (most recent) message per case
        for (const m of msgs) {
          if (!lastNoteMap[m.supportcase]) {
            lastNoteMap[m.supportcase] = m.note ?? "";
          }
        }
      }
    } catch {
      // supportcasemessage unavailable — continue without last notes
    }

    // Authorized contact (custevent_authorized_contact, a checkbox on the case):
    // ticked = submitted by an authorized contact. Read on its own so a missing
    // field costs the Support list's Non-authorized cases column, not the Cases tab.
    // Tested = 'T': SuiteQL omits a never-ticked checkbox entirely, and an
    // unticked box means not authorized — so every case NOT returned here is.
    let authorizedIds: Set<string> | null = null;
    let authorizedError: string | null = null;
    if (rows.length > 0) {
      try {
        const auth: { id: string }[] = [];
        for (const ids of batches(rows.map(r => r.id))) {
          auth.push(...await runSuiteQLAll<{ id: string }>(`
            SELECT id FROM supportcase
            WHERE id IN (${ids.join(", ")}) AND custevent_authorized_contact = 'T'
          `));
        }
        authorizedIds = new Set(auth.map(a => String(a.id)));
      } catch (e) {
        authorizedError = `Can't read custevent_authorized_contact on the case record: ${e instanceof Error ? e.message : String(e)}`;
        console.error("[/api/cases] authorized contact", e);
      }
    }

    // Cases can be assigned to anyone, not only consultants, so this is the full roster.
    const roster = await getStaffRoster();

    // sc.company resolves to a customer two ways: it IS a customer id, or it is
    // one of that customer's jobs. Without the second path more than half the
    // cases in this account attribute to nobody — Yield Engineering's 142 all
    // hang off its Managed Services Agreement job.
    //
    // Non-fatal: if the index cannot be built the tab still renders with names,
    // exactly as it did before, just without the id.
    let projectIndex: Awaited<ReturnType<typeof fetchCustomerProjectIndex>> | null = null;
    try { projectIndex = await fetchCustomerProjectIndex(); }
    catch { projectIndex = null; }

    const customerOf = (companyId: string | null): string | null => {
      if (!companyId) return null;
      const key = String(companyId);
      return projectIndex?.byProject[key]?.customerNsId ?? key;
    };

    const cases = rows.map(r => {
      const empId    = parseInt(r.assigned_id);
      const assigned = r.assigned_id ? nameFor(roster, empId) : "Unassigned";

      return {
        id:           r.id,
        caseNumber:   r.casenumber || r.id,
        title:        r.title || "(No title)",
        status:       r.status  || "Unknown",
        priority:     r.priority || "—",
        stage:        "",
        company:      r.cust_name || "—",
        // Raw supportcase.company (customer OR job) — lets the Tasks tab match a
        // case to a project, which customerNsId alone can't do for job-level cases.
        companyId:    r.company_id != null ? String(r.company_id) : null,
        customerNsId: customerOf(r.company_id),
        assigned,
        // null when the field couldn't be read — unknown, not "unauthorized".
        authorizedContact: authorizedIds ? authorizedIds.has(String(r.id)) : null,
        createdDate:  r.createddate,
        lastModified: r.lastmodifieddate,
        lastNote:     lastNoteMap[r.id] || "",
      };
    });

    return NextResponse.json({ cases, authorizedError, updatedAt: new Date().toISOString() });
  } catch (err) {
    console.error("[/api/cases]", err);
    return NextResponse.json({
      cases: [],
      error: err instanceof Error ? err.message : "Unknown error",
      updatedAt: new Date().toISOString(),
    });
  }
}
