import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { fetchActiveProjects } from "@/lib/netsuite";
import { extractDriveFolderId } from "@/lib/google-drive";
import { SLACK_CHANNEL_ID } from "@/lib/slack";

export const revalidate = 0;
export const maxDuration = 30;

/**
 * GET /api/projects/folders
 *
 * Slim list of active NetSuite projects with the per-project destinations the
 * "Process meeting" wizard writes to: the Drive folder, the ClickUp list and the
 * Slack channel. Deliberately not /api/projects — that one also fans out to
 * ClickUp for every project, which is far too heavy to populate a dropdown.
 */
export async function GET(req: Request) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    // ?include=msaTasks adds the MSA projects opted into the Tasks tab. The Tasks
    // tab's week-end report needs their Slack channel; without them an MSA project
    // is simply absent here and reads as "no Slack channel" however the field is set.
    // Opt-in, so the Process meeting dropdown keeps its delivery-only list.
    const includeMsa = new URL(req.url).searchParams.get("include") === "msaTasks";
    const [delivery, msa] = await Promise.all([
      fetchActiveProjects(),
      includeMsa ? fetchActiveProjects("msaTasks") : Promise.resolve([]),
    ]);
    const seen = new Set(delivery.map(p => p.id));
    const rows = [...delivery, ...msa.filter(p => !seen.has(p.id))];

    const projects = rows.map(p => {
      const client      = p.customer_name || p.companyname || "";
      const projectName = p.companyname || p.entityid || "";
      const folderId    = extractDriveFolderId(p.project_folder);

      // Stored bare in NetSuite ("oxide"), but chat.postMessage is happy with
      // either form and a leading # is what a PM expects to see.
      const rawChannel   = (p.slack_channel ?? "").trim();
      // A channel ID ("C0123ABCD") is left bare — "#C0123ABCD" would be posted as a name.
      const slackChannel = !rawChannel ? null
        : rawChannel.startsWith("#") || SLACK_CHANNEL_ID.test(rawChannel) ? rawChannel : `#${rawChannel}`;

      return {
        id:          p.id,
        entityId:    p.entityid,
        // The wizard records commitments against the CUSTOMER, not the project:
        // "we owe them the revised SOW" outlives the project it was said on, and
        // cs_commitments keys on customer_ns_id like everything else in the CS
        // layer.
        customerNsId: p.customer_ns_id ?? null,
        client,
        projectName,
        // The concatenation shown in the dropdown.
        label:       [client, projectName].filter(Boolean).join(" — ") || `Project ${p.entityid}`,
        folderUrl:   p.project_folder ?? null,
        folderId,
        // Lets the UI grey out and explain projects that can't be filed to yet.
        hasFolder:   !!folderId,

        // Wizard destinations. Each is independently missing-able, and the wizard
        // reports which ones are unset rather than silently skipping the step.
        clickupUrl:     p.clickup_url ?? null,
        hasClickUp:     !!(p.clickup_url ?? "").trim(),
        slackChannel,
        slackCanvasId:  p.slack_canvas_id ?? null,
        hasSlack:       !!slackChannel,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));

    return NextResponse.json({
      projects,
      withFolder:    projects.filter(p => p.hasFolder).length,
      withoutFolder: projects.filter(p => !p.hasFolder).length,
      withClickUp:   projects.filter(p => p.hasClickUp).length,
      withSlack:     projects.filter(p => p.hasSlack).length,
    });
  } catch (err) {
    console.error("[/api/projects/folders]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}
