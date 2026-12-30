import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { deleteRecord, patchRecord, postRecord, runSuiteQLAll } from "@/lib/netsuite";
import { IDEA_FIELDS as F, IDEA_RECORD, IDEA_STATUSES, REJECTED_STATUS, cleanIdea, priorityOf, statusFields, type IntakeIdea } from "@/lib/intake-ideas";
import { sendAsUser } from "@/lib/gmail-send";

export const revalidate = 0;

/**
 * Who hears about every NEW idea (not edits). Here rather than in
 * lib/intake-ideas.ts because that module ships to the browser.
 */
const NEW_IDEA_RECIPIENTS = ["rodrigo@loopservices.co", "andrea@looperp.ai"];

/**
 * Email the recipients about a new idea, from the submitter's own Gmail (this
 * app has no service sender — see lib/gmail-send.ts). Never throws and never
 * fails the save: the idea already exists in NetSuite. Returns a warning to
 * show, or null when sent.
 */
async function notifyNewIdea(senderEmail: string, idea: IntakeIdea): Promise<string | null> {
  const base = String(process.env.AUTH_URL ?? "").replace(/\/$/, "");
  const lines = [
    `A new intake idea was submitted${idea.submittedBy ? ` by ${idea.submittedBy}` : ""}.`,
    "",
    `Idea:      ${idea.name}`,
    `Customer:  ${idea.customerName || "Internal (delivery team)"}`,
    `Priority:  ${idea.priority}`,
    `Date:      ${idea.date}`,
    "",
    "Business case:",
    idea.userStory || "—",
    "",
    "Definition of done:",
    idea.dod || "—",
  ];
  if (base) lines.push("", `Review it: ${base}/?tab=intake-ideas`);

  try {
    const res = await sendAsUser(senderEmail, {
      to:      NEW_IDEA_RECIPIENTS.join(", "),
      subject: `New intake idea: ${idea.name}`,
      body:    lines.join("\n"),
    });
    if (res.ok) return null;
    console.error(`[/api/intake-ideas] new-idea email failed for ${senderEmail}: ${res.error}`);
    return `Idea saved, but the notification email wasn't sent: ${res.error}`;
  } catch (err) {
    console.error("[/api/intake-ideas] new-idea email threw:", err);
    return "Idea saved, but the notification email wasn't sent.";
  }
}

interface Row {
  id: string;
  name: string | null;
  isinactive?: string;
  idea_date: string | null;
  customer_id: string | null;
  customer_name: string | null;
  submitted_by: string | null;
  user_story: string | null;
  dod: string | null;
  priority: string | null;
  status: string | null;
  jira_link: string | null;
  rejection: string | null;
}

async function readIdeas(id?: number): Promise<IntakeIdea[]> {
  const rows = await runSuiteQLAll<Row>(`
    SELECT r.id, r.name, r.isinactive,
           TO_CHAR(r.${F.date}, 'YYYY-MM-DD') AS idea_date,
           r.${F.customer}                    AS customer_id,
           BUILTIN.DF(r.${F.customer})        AS customer_name,
           r.${F.submittedBy}                 AS submitted_by,
           r.${F.userStory}                   AS user_story,
           r.${F.dod}                         AS dod,
           r.${F.priority}                    AS priority,
           r.${F.status}                      AS status,
           r.${F.jiraLink}                    AS jira_link,
           r.${F.rejection}                   AS rejection
    FROM ${IDEA_RECORD} r
    ${id ? `WHERE r.id = ${id}` : ""}
    ORDER BY r.id DESC
  `);
  return rows
    // Checkbox gotcha: a never-set isinactive is omitted, so only "T" means inactive.
    .filter(r => r.isinactive !== "T")
    .map(r => ({
      id:           Number(r.id),
      date:         r.idea_date ?? "",
      customerId:   r.customer_id ? Number(r.customer_id) : null,
      customerName: r.customer_name ?? "",
      submittedBy:  r.submitted_by ?? "",
      name:         r.name ?? "",
      userStory:    r.user_story ?? "",
      dod:          r.dod ?? "",
      priority:     priorityOf(r.priority),
      ...statusFields(r.status, r.jira_link, r.rejection),
    }));
}

const fail = (where: string, err: unknown) => {
  console.error(`[/api/intake-ideas ${where}]`, err);
  const msg = err instanceof Error ? err.message : "Unknown error";
  // Checked first: NetSuite's permission text also says "custom record type",
  // which would otherwise read as "the record doesn't exist".
  if (/INSUFFICIENT_PERMISSION|Permission Violation/i.test(msg)) {
    return NextResponse.json(
      {
        error: "NetSuite refused: the dashboard's integration role doesn't have enough permission on the Intake Ideas " +
          "record type. Give that role Full access to it (the record type's Permissions subtab, or the role's " +
          `Permissions → Custom Record subtab). (${msg})`,
      },
      { status: 403 },
    );
  }
  return NextResponse.json(
    {
      error: /record type|field|column|unknown identifier|invalid|not found|INVALID_SEARCH/i.test(msg)
        ? `Can't use the NetSuite record ${IDEA_RECORD} — has the custom record type (and its fields) been created? (${msg})`
        : msg,
    },
    { status: 500 },
  );
};

/** GET /api/intake-ideas → { ideas } — every active idea, newest first. */
export async function GET() {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    return NextResponse.json({ ideas: await readIdeas() });
  } catch (err) {
    return fail("GET", err);
  }
}

/**
 * POST /api/intake-ideas  { idea }
 *
 * Creates the idea (id 0) or updates the custom record with that id, then
 * returns it as NetSuite now holds it.
 */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = (await req.json()) as { idea?: unknown };
    const idea = cleanIdea(body.idea);
    if (!idea) return NextResponse.json({ error: "Give the idea a name." }, { status: 400 });
    if (!idea.date) idea.date = new Date().toISOString().slice(0, 10);
    // A new idea always starts at To Review, whatever the browser sent.
    if (!(idea.id > 0)) Object.assign(idea, { status: IDEA_STATUSES[0], jiraLink: "", rejection: "" });
    if (idea.status === REJECTED_STATUS && !idea.rejection) {
      return NextResponse.json({ error: "Give the rejection reason." }, { status: 400 });
    }

    const fields: Record<string, unknown> = {
      name:            idea.name,
      [F.date]:        idea.date,
      [F.submittedBy]: idea.submittedBy,
      [F.userStory]:   idea.userStory,
      [F.dod]:         idea.dod,
      [F.priority]:    idea.priority,
      [F.status]:      idea.status,
      // Blank clears a link or reason left over from an earlier status.
      [F.jiraLink]:    idea.jiraLink,
      [F.rejection]:   idea.rejection,
    };

    let id = idea.id;
    const isNew = !(id > 0);
    if (id > 0) {
      // null clears the customer when the idea is switched to internal.
      fields[F.customer] = idea.customerId ? { id: String(idea.customerId) } : null;
      await patchRecord(IDEA_RECORD, id, fields);
    } else {
      if (idea.customerId) fields[F.customer] = { id: String(idea.customerId) };
      id = Number(await postRecord(IDEA_RECORD, fields));
    }
    console.log(`[/api/intake-ideas] idea ${id} saved by ${session.user.email}`);

    const [saved] = await readIdeas(id);
    const result = saved ?? { ...idea, id };
    const warning = isNew && session.user.email ? await notifyNewIdea(session.user.email, result) : null;
    return NextResponse.json({ idea: result, ...(warning ? { warning } : {}) });
  } catch (err) {
    return fail("POST", err);
  }
}

/** DELETE /api/intake-ideas  { id } — removes an idea logged by mistake. */
export async function DELETE(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { id } = (await req.json()) as { id?: unknown };
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: "Invalid idea id" }, { status: 400 });
    }
    await deleteRecord(IDEA_RECORD, id);
    console.log(`[/api/intake-ideas] idea ${id} deleted by ${session.user.email}`);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return fail("DELETE", err);
  }
}
