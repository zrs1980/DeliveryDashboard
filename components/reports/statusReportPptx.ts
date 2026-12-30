// ─── Weekly Project Status Report — editable PowerPoint export ───────────────
//
// The same 8 slides as StatusReportPdf, as a .pptx built in the browser with
// pptxgenjs. Everything is a native text box, shape or table, so the PM can edit
// any word or number in PowerPoint / Google Slides / Keynote.
//
// Same brand as the PDF: `D` palette from lib/status-report.ts, the logo, the
// teal top band and footer (a slide master, so continuation slides get them too).
//
// ⚠ DIFFERENCES FROM THE PDF, ON PURPOSE:
// - Font is Arial, not Inter. A .pptx can't carry its font, and Inter isn't
//   installed on most machines; PowerPoint's substitute would reflow every
//   slide. Arial is everywhere and close enough in width.
// - Long tables CONTINUE on extra "(cont.)" slides instead of "+N more" — in a
//   deck the PM edits, nothing should be silently left out. Rows are chunked
//   here rather than with pptxgenjs autoPage, whose page-break maths doesn't
//   know about our footer.
//
// Coordinates mirror the PDF: it is 960×540 pt, and 72 pt = 1 in, so the
// LAYOUT_WIDE 13.333×7.5 in slide is the same page. `p()` converts.
//
// Loaded on demand (dynamic import) — pptxgenjs is ~400 kB and only needed on click.

import PptxGenJS from "pptxgenjs";
import {
  D, DELIVERABLE_META, MILESTONE_META, SEVERITY_META, STATUS_META,
  budgetTotals, fmtHrs, fmtLong, fmtNum, fmtShort,
  type Bullet, type StatusReport,
} from "@/lib/status-report";

type Slide = PptxGenJS.Slide;
type Run = PptxGenJS.TextProps;
type Cell = PptxGenJS.TableCell;

const FONT = "Arial";
const W = 13.333, H = 7.5;
const p = (pt: number) => pt / 72;
const PAD = p(44);
const CW = W - 2 * PAD;                 // content width
const c = (hex: string) => hex.replace("#", "");
const LOGO_RATIO = 2000 / 700;          // public/loop-services-logo.png

const AGENDA = [
  "Quick recap of project status", "Loop deliverables vs customer", "Milestones",
  "What's next", "Risk review", "Budget overview", "Recap & action items",
];

async function logoDataUrl(src: string): Promise<string | null> {
  if (src.startsWith("data:")) return src;   // already embedded (the Node check passes one)
  try {
    const blob = await (await fetch(src)).blob();
    return await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  } catch {
    return null;   // the deck is still useful without the logo
  }
}

const chunk = <T,>(xs: T[], first: number, rest: number): T[][] => {
  if (xs.length <= first) return [xs];
  const out = [xs.slice(0, first)];
  for (let i = first; i < xs.length; i += rest) out.push(xs.slice(i, i + rest));
  return out;
};

// ─── Building blocks ──────────────────────────────────────────────────────────

function header(slide: Slide, eyebrow: string, title: string, week?: string) {
  slide.addText(eyebrow, {
    x: PAD, y: p(30), w: 8, h: p(14), fontFace: FONT, fontSize: 9, bold: true,
    color: c(D.accentSoft), charSpacing: 1.6, margin: 0,
  });
  slide.addText(title, {
    x: PAD, y: p(44), w: 8.5, h: p(32), fontFace: FONT, fontSize: 23, bold: true,
    color: c(D.textOn), margin: 0,
  });
  if (week) {
    slide.addText(week, {
      x: PAD, y: p(78), w: 8, h: p(16), fontFace: FONT, fontSize: 10, color: c(D.textDim), margin: 0,
    });
  }
}

function statusBadge(slide: Slide, report: StatusReport, x: number, y: number) {
  const m = STATUS_META[report.recap.overallStatus];
  slide.addText(m.label, {
    shape: "roundRect", rectRadius: 0.5, x, y, w: p(118), h: p(32),
    fill: { color: c(m.bg) }, line: { color: c(m.color), width: 1.2 },
    fontFace: FONT, fontSize: 13, bold: true, color: c(m.color), align: "center", valign: "middle",
    charSpacing: 1,
  });
}

/** Big figure + caption, right-aligned, for the header strip. */
function figures(slide: Slide, items: Array<{ v: string; l: string; color: string }>) {
  const each = p(86);
  items.forEach((it, i) => {
    const x = W - PAD - each * (items.length - i);
    slide.addText([
      { text: it.v, options: { fontSize: 17, bold: true, color: c(it.color), breakLine: true } },
      { text: it.l, options: { fontSize: 7.5, color: c(D.textDim), charSpacing: 0.7 } },
    ], { x, y: p(30), w: each, h: p(40), fontFace: FONT, align: "right", valign: "top", margin: 0 });
  });
}

function card(slide: Slide, x: number, y: number, w: number, h: number, accentLeft?: string) {
  slide.addShape("roundRect", {
    x, y, w, h, rectRadius: 0.08, fill: { color: c(D.card) }, line: { color: c(D.cardLine), width: 0.75 },
  });
  if (accentLeft) slide.addShape("rect", { x, y: y + 0.04, w: p(3), h: h - 0.08, fill: { color: c(accentLeft) }, line: { type: "none" } });
}

const cardTitle = (t: string): Run =>
  ({ text: t, options: { fontSize: 12, bold: true, color: c(D.accentSoft), charSpacing: 0.8, breakLine: true, paraSpaceAfter: 6 } });

function bulletRuns(items: Bullet[], empty: string): Run[] {
  if (!items.length) return [{ text: empty, options: { fontSize: 9.5, color: c(D.textDim) } }];
  const runs: Run[] = [];
  items.forEach((b, i) => {
    runs.push({ text: `${i + 1}   `, options: { fontSize: 11, bold: true, color: c(D.accentSoft) } });
    runs.push({ text: b.lead, options: { fontSize: 10.5, bold: true, color: c(D.textOn), breakLine: true } });
    if (b.detail) runs.push({ text: `      ${b.detail}`, options: { fontSize: 10, color: c(D.textMut), breakLine: true } });
    runs.push({ text: " ", options: { fontSize: 5, breakLine: true } });
  });
  return runs;
}

/** Table header/body cells in the deck style. */
const th = (t: string, align: "left" | "right" = "left"): Cell => ({
  text: t,
  options: { bold: true, fontSize: 8.5, color: c(D.textFaint), fill: { color: c(D.cardAlt) }, align },
});
const td = (t: string, o: Partial<PptxGenJS.TableCellProps> = {}): Cell => ({
  text: t, options: { fontSize: 9.5, color: c(D.textFaint), ...o },
});

function table(slide: Slide, rows: Cell[][], y: number, colFlex: number[]) {
  const total = colFlex.reduce((a, b) => a + b, 0);
  slide.addTable(rows, {
    x: PAD, y, w: CW, colW: colFlex.map(f => (f / total) * CW),
    fontFace: FONT, valign: "top", margin: [p(6), p(8), p(6), p(8)],
    border: { type: "solid", pt: 0.75, color: c(D.cardLine) },
  });
}

/** One slide, or several "(cont.)" ones, for a table. */
function tableSlides(
  pptx: PptxGenJS, header_: (s: Slide, cont: boolean) => number,
  head: Cell[], body: Cell[][], colFlex: number[], first: number, rest: number, tail?: Cell[],
): Slide[] {
  const pages = chunk(body, first, rest);
  return pages.map((rows, i) => {
    const slide = pptx.addSlide({ masterName: "LOOP" });
    const y = header_(slide, i > 0);
    const last = i === pages.length - 1;
    table(slide, [head, ...rows, ...(last && tail ? [tail] : [])], y, colFlex);
    return slide;
  });
}

// ─── Slides ───────────────────────────────────────────────────────────────────

function cover(pptx: PptxGenJS, r: StatusReport, logo: string | null) {
  const m = r.meta;
  const slide = pptx.addSlide({ masterName: "COVER" });
  if (logo) slide.addImage({ data: logo, x: PAD - p(6), y: p(36), w: p(200), h: p(200) / LOGO_RATIO });

  const lx = PAD, lw = 6.9;
  slide.addText(`${m.projectType.toUpperCase()} · PROJECT DELIVERY`, {
    x: lx, y: 1.95, w: lw, h: 0.25, fontFace: FONT, fontSize: 10, bold: true, color: c(D.accentSoft), charSpacing: 2, margin: 0,
  });
  slide.addText("Weekly Project\nStatus Report", {
    x: lx, y: 2.25, w: lw, h: 1.5, fontFace: FONT, fontSize: 44, bold: true, color: c(D.textOn), margin: 0, valign: "top",
  });
  slide.addShape("rect", { x: lx, y: 3.95, w: p(68), h: p(3), fill: { color: c(D.accent) }, line: { type: "none" } });
  slide.addText([
    { text: m.client, options: { fontSize: 17, color: c(D.textFaint), breakLine: true } },
    { text: m.projectName, options: { fontSize: 12, color: c(D.textDim) } },
  ], { x: lx, y: 4.15, w: lw, h: 0.6, fontFace: FONT, margin: 0, valign: "top" });

  [["PREPARED BY", m.preparedBy], ["PROJECT MANAGER", m.pm || "—"], ["WEEK ENDING", fmtLong(m.weekEnding)]]
    .forEach(([k, v], i) => slide.addText([
      { text: k, options: { fontSize: 7.5, color: c(D.textDim), charSpacing: 1, breakLine: true } },
      { text: v, options: { fontSize: 11, color: c(D.textFaint) } },
    ], { x: lx + i * 1.75, y: 5.1, w: 1.7, h: 0.45, fontFace: FONT, margin: 0, valign: "top" }));

  const rx = 8.0, rw = 4.4;
  statusBadge(slide, r, rx, 1.95);
  let y = 2.6;
  if (m.goLiveDate) {
    card(slide, rx, y, rw, 0.95);
    const days = m.daysToGoLive;
    slide.addText([
      { text: "GO-LIVE TARGET", options: { fontSize: 7.5, color: c(D.textDim), charSpacing: 1, breakLine: true } },
      { text: fmtLong(m.goLiveDate), options: { fontSize: 16, bold: true, color: c(D.textOn), breakLine: true } },
      ...(days != null ? [{
        text: days < 0 ? `${Math.abs(days)} days overdue` : `${days} days remaining`,
        options: { fontSize: 9.5, color: c(days < 0 ? D.red : D.textMut) },
      }] : []),
    ], { x: rx + 0.15, y: y + 0.08, w: rw - 0.3, h: 0.8, fontFace: FONT, margin: 0, valign: "top" });
    y += 1.15;
  }
  slide.addText([
    { text: "IN THIS REPORT", options: { fontSize: 8, bold: true, color: c(D.textDim), charSpacing: 1.2, breakLine: true, paraSpaceAfter: 6 } },
    ...AGENDA.flatMap((a, i): Run[] => [
      { text: `${i + 1}    `, options: { fontSize: 9.5, bold: true, color: c(D.accentSoft) } },
      { text: a, options: { fontSize: 10.5, color: c(D.textMut), breakLine: true, paraSpaceAfter: 3 } },
    ]),
  ], { x: rx, y, w: rw, h: 2.4, fontFace: FONT, margin: 0, valign: "top" });
}

function recap(pptx: PptxGenJS, r: StatusReport) {
  const slide = pptx.addSlide({ masterName: "LOOP" });
  header(slide, "1 · QUICK RECAP", "Project Status", `Week of ${fmtLong(r.meta.weekStarting)}`);
  statusBadge(slide, r, W - PAD - p(118), p(30));

  // Phase tracker
  const phases = r.recap.phaseTracker;
  const gap = p(8), pw = phases.length ? (CW - gap * (phases.length - 1)) / phases.length : CW;
  phases.forEach((ph, i) => {
    const cur = ph.state === "current", done = ph.state === "complete";
    const border = cur ? D.accentSoft : done ? D.green : D.cardLine;
    const bg = cur ? D.cardAlt : done ? D.greenDeep : D.card;
    const fg = cur ? D.textOn : done ? D.green : D.textDim;
    slide.addText([
      { text: `PHASE ${ph.number}${done ? " ✓" : cur ? " • CURRENT" : ""}`, options: { fontSize: 8, bold: true, color: c(cur ? D.accentSoft : fg), charSpacing: 0.9, breakLine: true } },
      { text: ph.name, options: { fontSize: 10, color: c(fg) } },
    ], {
      shape: "roundRect", rectRadius: 0.08, x: PAD + i * (pw + gap), y: p(104), w: pw, h: p(42),
      fill: { color: c(bg) }, line: { color: c(border), width: 1 }, fontFace: FONT, valign: "middle", margin: 6,   // text margins are in POINTS (table margins are inches)
    });
  });

  // Key message + accomplishments
  const top = p(160), h = H - top - p(50), half = (CW - p(14)) / 2;
  const rc = r.recap;
  const delta = rc.delta ? [
    `Since ${fmtShort(rc.delta.prevWeekEnding)}: `,
    rc.delta.hoursBurnedThisWeek != null ? `${fmtNum(rc.delta.hoursBurnedThisWeek)}h logged` : "hours unchanged",
    rc.delta.pctPointsGained != null ? `, ${rc.delta.pctPointsGained >= 0 ? "+" : ""}${rc.delta.pctPointsGained}pp progress` : "",
    rc.delta.prevOverallStatus && rc.delta.prevOverallStatus !== rc.overallStatus
      ? `, status moved from ${STATUS_META[rc.delta.prevOverallStatus].label}` : "",
  ].join("") : "";

  card(slide, PAD, top, half, h);
  slide.addText([
    cardTitle("KEY MESSAGE"),
    { text: rc.keyMessage || "No key message recorded.", options: { fontSize: 11.5, color: c(D.textFaint), breakLine: true, paraSpaceAfter: 10 } },
    ...(rc.statusReason ? [{ text: rc.statusReason, options: { fontSize: 9.5, color: c(D.textDim), breakLine: true, paraSpaceAfter: 6 } }] : []),
    ...(delta ? [{ text: delta, options: { fontSize: 9.5, color: c(D.textDim) } }] : []),
  ], { x: PAD + 0.2, y: top + 0.15, w: half - 0.4, h: h - 0.3, fontFace: FONT, margin: 0, valign: "top", lineSpacingMultiple: 1.15 });

  const ax = PAD + half + p(14);
  card(slide, ax, top, half, h);
  slide.addText([cardTitle("ACCOMPLISHMENTS THIS WEEK"), ...bulletRuns(rc.accomplishments, "Nothing recorded for this section.")],
    { x: ax + 0.2, y: top + 0.15, w: half - 0.4, h: h - 0.3, fontFace: FONT, margin: 0, valign: "top" });
}

function deliverables(pptx: PptxGenJS, r: StatusReport) {
  const { loop, customer } = r.deliverables;
  const done = (xs: typeof loop) => xs.filter(d => d.state === "done").length;
  const PER = 9;
  const pages = Math.max(1, Math.ceil(loop.length / PER), Math.ceil(customer.length / PER));

  for (let pg = 0; pg < pages; pg++) {
    const slide = pptx.addSlide({ masterName: "LOOP" });
    header(slide, "2 · DELIVERABLES", `Loop Services vs Customer${pg ? " (cont.)" : ""}`, `Week of ${fmtLong(r.meta.weekStarting)}`);
    figures(slide, [{ v: `${done(loop) + done(customer)}/${loop.length + customer.length}`, l: "DELIVERED", color: D.textOn }]);

    const half = (CW - p(14)) / 2;
    ([
      { items: loop, title: "Loop Services", sub: `${done(loop)} of ${loop.length} complete · our commitments`, accent: D.accent, x: PAD },
      { items: customer, title: r.meta.client, sub: `${done(customer)} of ${customer.length} complete · client commitments`, accent: D.amber, x: PAD + half + p(14) },
    ]).forEach(col => {
      const slice = col.items.slice(pg * PER, pg * PER + PER);
      const head: Cell[] = [{
        text: [
          { text: col.title, options: { fontSize: 12.5, bold: true, color: c(D.textOn), breakLine: true } },
          { text: col.sub, options: { fontSize: 8.5, color: c(D.textDim) } },
        ],
        options: { fill: { color: c(D.cardAlt) }, colspan: 2, border: [
          { type: "solid", pt: 0.75, color: c(D.cardLine) }, { type: "solid", pt: 0.75, color: c(D.cardLine) },
          { type: "solid", pt: 0.75, color: c(D.cardLine) }, { type: "solid", pt: 3, color: c(col.accent) },
        ] },
      }];
      const body: Cell[][] = slice.length ? slice.map(d => {
        const meta = DELIVERABLE_META[d.state];
        const detail = [d.owner, d.dueDate ? `due ${fmtShort(d.dueDate)}` : "", d.note].filter(Boolean).join(" · ");
        return [
          { text: [
            { text: d.title, options: { fontSize: 10, color: c(D.textFaint), breakLine: true } },
            { text: detail, options: { fontSize: 8.5, color: c(D.textDim) } },
          ] },
          td(meta.label, { bold: true, fontSize: 8, color: c(meta.color), align: "right" }),
        ];
      }) : [[td(pg ? "" : "No deliverables tracked for this side of the plan this week.", { colspan: 2, color: c(D.textDim) })]];

      slide.addTable([head, ...body], {
        x: col.x, y: p(104), w: half, colW: [half - 1.1, 1.1], fontFace: FONT, valign: "middle",
        margin: [p(6), p(10), p(6), p(10)], border: { type: "solid", pt: 0.75, color: c(D.cardLine) },
      });
    });
  }
}

function milestones(pptx: PptxGenJS, r: StatusReport) {
  const rows = r.milestones;
  const done = rows.filter(m => m.status === "complete").length;
  const head = [th("MILESTONE"), th("HIGHLIGHT"), th("EST. DUE", "right"), th("ORIG. DUE", "right"), th("STATUS", "right")];
  const body: Cell[][] = rows.map(m => {
    const meta = MILESTONE_META[m.status];
    return [
      td(m.name, { bold: true }),
      td(m.highlight || "—", { fontSize: 9, color: c(D.textDim) }),
      td(fmtShort(m.estDueDate), { align: "right" }),
      td(fmtShort(m.origDueDate), { align: "right", fontSize: 9, color: c(D.textDim) }),
      td(m.extended ? `${meta.label} (ext.)` : meta.label, { align: "right", bold: true, fontSize: 8.5, color: c(meta.color) }),
    ];
  });
  const hdr = (s: Slide, cont: boolean) => {
    header(s, "3 · MILESTONES", `Milestone Tracker${cont ? " (cont.)" : ""}`, `Week of ${fmtLong(r.meta.weekStarting)}`);
    figures(s, [{ v: `${done}/${rows.length}`, l: "COMPLETE", color: D.textOn }]);
    return p(104);
  };
  if (!body.length) {
    const s = pptx.addSlide({ masterName: "LOOP" });
    hdr(s, false);
    s.addText("No milestones recorded.", { x: PAD, y: p(110), w: CW, h: 0.3, fontFace: FONT, fontSize: 10, color: c(D.textDim) });
    return;
  }
  tableSlides(pptx, hdr, head, body, [3.1, 3.4, 1.15, 1.15, 1.3], 9, 9);
}

function whatsNext(pptx: PptxGenJS, r: StatusReport) {
  const w = r.whatsNext;
  const slide = pptx.addSlide({ masterName: "LOOP" });
  header(slide, "4 · WHAT'S NEXT", "The Week Ahead", `From ${fmtLong(r.meta.weekEnding)}`);

  card(slide, PAD, p(104), CW, p(78), D.accent);
  slide.addText([
    { text: "PHASE", options: { fontSize: 8, bold: true, color: c(D.textDim), charSpacing: 1.1, breakLine: true } },
    { text: w.phase, options: { fontSize: 15, bold: true, color: c(D.textOn), breakLine: true } },
    { text: w.focus, options: { fontSize: 11.5, color: c(D.textFaint) } },
  ], { x: PAD + 0.25, y: p(112), w: CW - 0.5, h: p(64), fontFace: FONT, margin: 0, valign: "top" });

  const top = p(196), h = H - top - p(50), half = (CW - p(14)) / 2;
  card(slide, PAD, top, half, h);
  slide.addText([cardTitle("UPCOMING DELIVERABLES"), ...bulletRuns(w.deliverables, "Nothing recorded for this section.")],
    { x: PAD + 0.2, y: top + 0.15, w: half - 0.4, h: h - 0.3, fontFace: FONT, margin: 0, valign: "top" });

  const mx = PAD + half + p(14);
  card(slide, mx, top, half, h);
  const meetingRuns: Run[] = w.meetings.length ? w.meetings.flatMap((mt): Run[] => [
    { text: `${fmtShort(mt.date)}    `, options: { fontSize: 10.5, bold: true, color: c(D.accentSoft) } },
    { text: mt.title, options: { fontSize: 10, color: c(D.textFaint), breakLine: true } },
    ...(mt.attendees ? [{ text: `              ${mt.attendees}`, options: { fontSize: 8.5, color: c(D.textDim), breakLine: true } }] : []),
    { text: " ", options: { fontSize: 5, breakLine: true } },
  ]) : [{ text: "No meetings scheduled.", options: { fontSize: 9.5, color: c(D.textDim) } }];
  slide.addText([cardTitle("SCHEDULED MEETINGS"), ...meetingRuns],
    { x: mx + 0.2, y: top + 0.15, w: half - 0.4, h: h - 0.3, fontFace: FONT, margin: 0, valign: "top" });
}

function risks(pptx: PptxGenJS, r: StatusReport) {
  const rows = r.risks.risks;
  const counts = { high: 0, medium: 0, low: 0 };
  rows.forEach(x => { counts[x.severity]++; });
  const head = [th("SEV"), th("RISK"), th("IMPACT"), th("MITIGATION"), th("OWNER")];
  const body: Cell[][] = rows.map(x => {
    const meta = SEVERITY_META[x.severity];
    return [
      td(meta.label, { bold: true, fontSize: 8, color: c(meta.color) }),
      td(x.title, { bold: true }),
      td(x.impact, { fontSize: 9, color: c(D.textMut) }),
      td(x.mitigation, { fontSize: 9, color: c(D.textMut) }),
      td(x.owner || "—"),
    ];
  });
  const hdr = (s: Slide, cont: boolean) => {
    header(s, "5 · RISK REVIEW", `Risks & Mitigations${cont ? " (cont.)" : ""}`, `Week of ${fmtLong(r.meta.weekStarting)}`);
    figures(s, (["high", "medium", "low"] as const).map(sev => ({ v: String(counts[sev]), l: SEVERITY_META[sev].label, color: SEVERITY_META[sev].color })));
    if (cont || !r.risks.assessment) return p(104);
    card(s, PAD, p(104), CW, p(46));
    s.addText(r.risks.assessment, { x: PAD + 0.2, y: p(108), w: CW - 0.4, h: p(38), fontFace: FONT, fontSize: 11.5, color: c(D.textFaint), margin: 0, valign: "middle" });
    return p(162);
  };
  if (!body.length) {
    const s = pptx.addSlide({ masterName: "LOOP" });
    const y = hdr(s, false);
    s.addText("No risks recorded for this reporting week.", { x: PAD, y, w: CW, h: 0.3, fontFace: FONT, fontSize: 10, color: c(D.textDim) });
    return;
  }
  tableSlides(pptx, hdr, head, body, [0.85, 2.5, 3.1, 3.1, 1.4], r.risks.assessment ? 5 : 6, 6);
}

function budget(pptx: PptxGenJS, r: StatusReport) {
  const b = r.budget;
  const t = budgetTotals(b.rows);
  const burn = t.allocated > 0 ? t.actual / t.allocated : 0;
  const head = [th("PHASE"), th("NAME"), th("ALLOCATED HRS", "right"), th("ACTUAL HRS", "right"), th("REMAINING", "right"), th("STATUS", "right")];
  const body: Cell[][] = b.rows.map(x => {
    const over = x.allocatedHours > 0 && x.actualHours / x.allocatedHours > 1.1;
    const phase = x.phaseNumber != null && x.phaseNumber > 0 ? `Phase ${x.phaseNumber}` : x.phaseNumber === 0 ? "PM" : "—";
    const statusColor = x.status === "Complete" ? D.green : x.status === "In Progress" ? D.accentSoft : D.textDim;
    return [
      td(phase, { color: c(D.textDim) }),
      td(x.name, { bold: true }),
      { text: [
        { text: fmtNum(x.allocatedHours), options: { fontSize: 9.5, color: c(D.textFaint) } },
        ...(x.originalAllocatedHours != null ? [{ text: ` (was ${fmtNum(x.originalAllocatedHours)})`, options: { fontSize: 8, color: c(D.textDim) } }] : []),
      ], options: { align: "right" } },
      td(fmtNum(x.actualHours), { align: "right", color: c(over ? D.red : D.textFaint) }),
      td(fmtNum(x.remainingHours), { align: "right" }),
      td(x.status, { align: "right", bold: true, fontSize: 8.5, color: c(statusColor) }),
    ];
  });
  const total = (s: string, align: "left" | "right" = "right"): Cell =>
    ({ text: s, options: { bold: true, fontSize: 10, color: c(D.textOn), fill: { color: c(D.cardAlt) }, align } });
  const tail = [total("TOTAL", "left"), total("", "left"), total(fmtNum(t.allocated)), total(fmtNum(t.actual)), total(fmtNum(t.remaining)), total("")];

  const hdr = (s: Slide, cont: boolean) => {
    header(s, "6 · BUDGET", `Project Budget Overview${cont ? " (cont.)" : ""}`, b.note);
    figures(s, [
      { v: fmtHrs(t.allocated), l: "ALLOCATED", color: D.textOn },
      { v: fmtHrs(t.actual), l: "ACTUAL", color: D.accentSoft },
      { v: fmtHrs(t.remaining), l: "REMAINING", color: t.remaining <= 0 ? D.red : D.green },
      { v: `${Math.round(burn * 100)}%`, l: "CONSUMED", color: burn > 1 ? D.red : burn > 0.9 ? D.amber : D.textOn },
    ]);
    return p(104);
  };
  // Room is left under the last page's table for the data-integrity note.
  const slides = tableSlides(pptx, hdr, head, body, [1.05, 3.2, 1.35, 1.2, 1.2, 1.35], b.dataWarning ? 6 : 8, 8, tail);
  if (b.dataWarning) {
    slides[slides.length - 1].addText([
      { text: "DATA INTEGRITY NOTE", options: { fontSize: 9, bold: true, color: c(D.amber), breakLine: true } },
      { text: b.dataWarning, options: { fontSize: 9, color: c(D.textFaint) } },
    ], {
      shape: "roundRect", rectRadius: 0.06, x: PAD, y: H - p(50) - 0.62, w: CW, h: 0.55,
      fill: { color: c(D.amberDeep) }, line: { color: c(D.amber), width: 1 }, fontFace: FONT, margin: 8, valign: "middle",
    });
  }
}

function actions(pptx: PptxGenJS, r: StatusReport) {
  const items = r.actions.items;
  const head = [th("ACTION"), th("OWNER"), th("DUE", "right"), th("STATUS", "right")];
  const body: Cell[][] = items.map(a => [
    td(a.action),
    { text: [
      { text: a.owner || "—", options: { fontSize: 9.5, color: c(D.textFaint), breakLine: true } },
      { text: a.ownerSide === "customer" ? r.meta.client.toUpperCase() : "LOOP SERVICES", options: { fontSize: 7.5, color: c(a.ownerSide === "customer" ? D.amber : D.accentSoft) } },
    ] },
    td(fmtShort(a.dueDate), { align: "right" }),
    td(a.status || "Open", { align: "right", bold: true, fontSize: 8.5, color: c(D.textDim) }),
  ]);
  const hdr = (s: Slide, cont: boolean) => {
    header(s, "7 · RECAP & ACTIONS", `Recap and Action Items${cont ? " (cont.)" : ""}`, `Week of ${fmtLong(r.meta.weekStarting)}`);
    statusBadge(s, r, W - PAD - p(118), p(30));
    if (cont || !r.actions.recap) return p(104);
    card(s, PAD, p(104), CW, p(66), D.accent);
    s.addText([cardTitle("WEEK IN SUMMARY"), { text: r.actions.recap, options: { fontSize: 11, color: c(D.textFaint) } }],
      { x: PAD + 0.25, y: p(110), w: CW - 0.5, h: p(56), fontFace: FONT, margin: 0, valign: "top" });
    return p(182);
  };
  if (!body.length) {
    const s = pptx.addSlide({ masterName: "LOOP" });
    const y = hdr(s, false);
    s.addText("No open action items.", { x: PAD, y, w: CW, h: 0.3, fontFace: FONT, fontSize: 10, color: c(D.textDim) });
    return;
  }
  tableSlides(pptx, hdr, head, body, [4.4, 1.9, 1.25, 1.25], r.actions.recap ? 6 : 8, 8);
}

// ─── Entry point ──────────────────────────────────────────────────────────────

export async function buildStatusReportPptx(report: StatusReport, logoSrc = "/loop-services-logo.png"): Promise<PptxGenJS> {
  const m = report.meta;
  const logo = await logoDataUrl(logoSrc);

  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";   // 13.333 × 7.5 in — the PDF's 960 × 540 pt
  pptx.author  = `Loop Services · ${m.preparedBy}`;
  pptx.company = "Loop Services";
  pptx.title   = `${m.client} — Weekly Status Report ${m.weekEnding}`;
  pptx.subject = `Weekly project status report for ${m.projectLabel}`;

  const band: PptxGenJS.SlideMasterProps["objects"] = [
    { rect: { x: 0, y: 0, w: W, h: p(6), fill: { color: c(D.accent) }, line: { type: "none" } } },
    { rect: { x: 0, y: p(6), w: W, h: p(2), fill: { color: c(D.tealLight) }, line: { type: "none" } } },
  ];
  const footY = H - p(30);
  pptx.defineSlideMaster({
    title: "LOOP",
    background: { color: c(D.navy) },
    objects: [
      ...band!,
      { line: { x: PAD, y: footY, w: CW, h: 0, line: { color: c(D.cardLine), width: 0.75 } } },
      ...(logo ? [{ image: { x: PAD, y: footY + p(6), w: p(46), h: p(46) / LOGO_RATIO, data: logo } }] : []),
      { text: { text: m.client, options: { x: PAD + p(54), y: footY + p(4), w: 4, h: p(20), fontFace: FONT, fontSize: 8, color: c(D.textDim), margin: 0, valign: "middle" } } },
      { text: { text: `Week ending ${fmtLong(m.weekEnding)}`, options: { x: W / 2 - 2, y: footY + p(4), w: 4, h: p(20), fontFace: FONT, fontSize: 8, color: c(D.textDim), align: "center", margin: 0, valign: "middle" } } },
    ],
    slideNumber: { x: W - PAD - 0.6, y: footY + p(4), w: 0.6, h: p(20), fontFace: FONT, fontSize: 8, bold: true, color: c(D.accentSoft), align: "right" },
  });
  pptx.defineSlideMaster({
    title: "COVER",
    background: { color: c(D.navyDeep) },
    objects: [
      ...band!,
      { rect: { x: W - p(18), y: 0, w: p(18), h: H, fill: { color: c(D.accent) }, line: { type: "none" } } },
      { rect: { x: W - p(22), y: 0, w: p(4), h: H, fill: { color: c(D.tealLight) }, line: { type: "none" } } },
    ],
  });

  cover(pptx, report, logo);
  recap(pptx, report);
  deliverables(pptx, report);
  milestones(pptx, report);
  whatsNext(pptx, report);
  risks(pptx, report);
  budget(pptx, report);
  actions(pptx, report);
  return pptx;
}

/** Build and download the deck. */
export async function downloadStatusReportPptx(report: StatusReport, fileName: string): Promise<void> {
  const pptx = await buildStatusReportPptx(report);
  await pptx.writeFile({ fileName });
}
