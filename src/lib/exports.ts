import "server-only";
import { correctionView, type Correction, type CorrectionView } from "./corrections";
import { getActivityNotes, getActivitySignatories, getAdmin, getCorrections, getEntryDetails, getRoundSignatures, getSignatures, withBreakdowns } from "./data";
import { awaitingSignoff, cutChair, cutPlan, finalCutRound, judgesForRounds, partsOf, partWeights, programOrder, roundBoard, roundLabel, roundPool, roundProgress, roundReleased, standings, standingsBy, type StandingRow } from "./pageant";
// Drawn on a worker thread, so a big PDF doesn't hold up other requests to this server (see pdf.ts).
import { pdfDrawnOn, renderJudgeSheetsPdf, renderNotesPdf, renderOverallPdf, renderResultsPdf, renderStandingsPdf } from "./pdf";
import type { OverallSheet, ReportOrganizer, StandingsSheet } from "./results-pdf";
import { formatBound, scoreProgress } from "./scoring";
import { asSigned, signedOffOf } from "./withdrawn";
import { combinedBoard, eventParts, judgeTotals, partPoints } from "./event-parts";
import { awardStandings } from "./awards";
import { PRELIMINARY, type Activity, type Board, type Deduction, type Round, type Signatory } from "./types";

/**
 * An activity's downloads: its results, judges' score sheets and notes, as PDFs only. Each sheet is worked out (see
 * sheetFor), then drawn.
 */

function slug(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase();
}

const base = (...parts: string[]) => parts.map(slug).filter(Boolean).join("-") || "activity";

/** "finals-results.pdf". */
const resultsFiles = (...parts: string[]) => ({ pdf: `${base(...parts)}-results.pdf` });

/** The judges' score sheets that go with a results sheet: "finals-judges-score-sheets.pdf". */
const sheetsFiles = (...parts: string[]) => ({ pdf: `${base(...parts)}-judges-score-sheets.pdf` });

/** ?sheet=judges: each judge's score sheet rather than the results. */
const wantsJudgeSheets = (search: URLSearchParams) => search.get("sheet") === "judges";

/** The applied corrections to a sheet's scores (one pageant sub-activity's, or an event's): null before migration 019. */
const appliedTo = (board: Board, corrections: Correction[] | null, roundId: string | null): CorrectionView[] | null =>
  corrections && corrections.filter((c) => c.status === "approved" && c.roundId === roundId).map((c) => correctionView(board, c));

const notYet = (message: string) => new Response(message, { status: 409 });

/** The deductions a standings sheet counts: its candidates', when its totals take any off. */
const countedDeductions = (board: Board, rows: StandingRow[]): Deduction[] | undefined => {
  if (!rows.some((r) => r.hasDeduction)) return undefined;
  const ids = new Set(rows.map((r) => r.entry.id));
  return board.deductions?.filter((d) => ids.has(d.entryId));
};

/** A standings sheet is signed by the judges of what it counts: the preliminary can have its own panel. */
const signedBy = (board: Board, rounds: Round[]): Board => ({ ...board, judges: judgesForRounds(board, rounds) });

/** The activity's organizer for the sheet's header. A photo that won't load is left out, not fatal. */
async function reportOrganizer(ownerId: string | null): Promise<ReportOrganizer | null> {
  if (!ownerId) return null;
  const admin = await getAdmin(ownerId);
  if (!admin) return null;
  let photo: Buffer | null = null;
  if (admin.photoUrl) {
    try {
      const response = await fetch(admin.photoUrl, { signal: AbortSignal.timeout(5000) });
      if (response.ok) photo = Buffer.from(await response.arrayBuffer());
    } catch {
      photo = null;
    }
  }
  return { name: admin.name, photo };
}

/** Who a results sheet is from and who signs it: the organizer, in the header, and the activity's signatories. */
async function reportPeople(activity: Activity): Promise<{ organizer: ReportOrganizer | null; signatories: Signatory[] }> {
  const [organizer, signatories] = await Promise.all([reportOrganizer(activity.ownerId), getActivitySignatories(activity.id)]);
  return { organizer, signatories: signatories ?? [] };
}

/** One download, worked out: what it's called, and how to draw it as a PDF. */
type Sheet = {
  files: { pdf: string };
  pdf: (timeZone: string | undefined) => Promise<Buffer>;
};

/** A pageant's sheets (see sheetFor): a sub-activity's results, a part's, a cut's, the final results, the preliminary's standings. */
function pageantSheet(board: Board, search: URLSearchParams, corrections: Correction[] | null): Sheet | Response {
  const { activity } = board;
  const people = () => reportPeople(activity);
  const order = programOrder(board.rounds);

  const roundId = search.get("round");
  if (roundId) {
    const round = board.rounds.find((r) => r.id === roundId);
    if (!round) return new Response("Sub-activity not found.", { status: 404 });
    const label = roundLabel(board.rounds, round);
    const progress = roundProgress(board, round);
    if (!progress.complete) return notYet(`${label} results can be exported once all scores are in (${progress.submitted} of ${progress.possible} so far).`);
    // One that deliberates is official once it's signed off, with its judges' signatures on it.
    const judged = partsOf(board.rounds, round.id).length ? partsOf(board.rounds, round.id) : [round];
    if (judged.some((r) => !roundReleased(r))) return notYet(`${label} results are ready once its deliberation is signed off.`);
    // Signed off, its sheets stay as its judges signed them: a candidate withdrawn since is ranked as they were then.
    board = asSigned(board, signedOffOf(judged));
    const signed = async () => (round.liveScoring ? null : ((await getRoundSignatures(round.id))?.signatures ?? null));

    // A sub-activity in parts: each judge's sheets for every part, in one PDF.
    if (wantsJudgeSheets(search) && partsOf(board.rounds, round.id).length) {
      const pieces = partsOf(board.rounds, round.id);
      return {
        files: { pdf: sheetsFiles(activity.name, label).pdf },
        pdf: async (timeZone) => {
          const full = await withBreakdowns(board);
          const parts = await Promise.all(
            pieces.map(async (p) => ({
              board: roundBoard(full, p),
              part: roundLabel(board.rounds, p),
              corrections: appliedTo(board, corrections, p.id) ?? [],
              signatures: p.liveScoring ? null : ((await getRoundSignatures(p.id))?.signatures ?? null),
            })),
          );
          return renderJudgeSheetsPdf(full, { timeZone, ...(await people()), part: label, parts });
        },
      };
    }

    if (wantsJudgeSheets(search)) {
      const part = async () => roundBoard(await withBreakdowns(board), round);
      return {
        files: sheetsFiles(activity.name, label),
        pdf: async (timeZone) =>
          renderJudgeSheetsPdf(await part(), {
            timeZone,
            ...(await people()),
            part: label,
            corrections: appliedTo(board, corrections, round.id) ?? [],
            signatures: await signed(),
          }),
      };
    }

    // A sub-activity in parts: its standings, each part a column with its share.
    if (partsOf(board.rounds, round.id).length) {
      const weights = partWeights(board.rounds, round);
      const { rows } = standingsBy(board, roundPool(board, round.id).entries, weights);
      const sheet: StandingsSheet = { kind: "subactivity", title: `${round.name} results`, weights, rows, placed: null, tieBroken: [], deductions: [] };
      return {
        files: resultsFiles(activity.name, round.name),
        pdf: async (timeZone) => renderStandingsPdf(signedBy(board, [round]), sheet, { timeZone, ...(await people()) }),
      };
    }

    // One sub-activity's results: deductions come off the preliminary as a whole, not here.
    const part: Board = { ...roundBoard(board, round), deductions: undefined };
    return {
      files: resultsFiles(activity.name, label),
      pdf: async (timeZone) => {
        const [who, details, signatures] = await Promise.all([people(), getEntryDetails(activity.id), signed()]);
        return renderResultsPdf(part, { timeZone, ...who, part: label, corrections: appliedTo(board, corrections, round.id), details, signatures });
      },
    };
  }

  if (wantsJudgeSheets(search)) return new Response("Judges’ score sheets come with each sub-activity’s results.", { status: 400 });

  const cutId = search.get("cut") ?? (search.get("segment") ? null : finalCutRound(board.rounds)?.id);
  if (cutId) {
    const round = order.find((r) => r.id === cutId && r.cutSize !== null);
    if (!round) return new Response("Cut not found.", { status: 404 });
    if (round.cutEntryIds === null) return notYet(`Confirm the ${round.name} cut on the Session tab first.`);
    const plan = cutPlan(board, round);
    const title = plan.final ? "Final results" : `Top ${round.cutEntryIds.length} after ${round.name}`;
    const chair = cutChair(board, round);
    const sheet: StandingsSheet = {
      kind: plan.final ? "final" : "cut",
      title,
      weights: plan.weights,
      rows: plan.rows,
      placed: round.cutEntryIds,
      tieBroken: plan.ties.flatMap((t) => t.rows.map((r) => r.entry.id)),
      // The chair breaks a cut's ties (cut_ties); one confirmed before that had the organizer break them.
      ...(round.cutTies && { tieDecidedBy: chair ? `${chair.name}, the chair of the board of judges,` : "the chair of the board of judges" }),
      deductions: countedDeductions(board, plan.rows) ?? [],
    };
    return {
      files: resultsFiles(activity.name, plan.final ? "final" : `top ${round.cutEntryIds.length}`),
      pdf: async (timeZone) => renderStandingsPdf(signedBy(board, plan.weights.map((w) => w.round)), sheet, { timeZone, ...(await people()) }),
    };
  }

  if (search.get("segment") === "preliminary") {
    const prelim = order.filter((r) => r.segment === "preliminary");
    const missing = prelim.find((r) => !roundProgress(board, r).complete);
    if (!prelim.length) return new Response("This pageant has no preliminary.", { status: 404 });
    if (missing) return notYet(`The preliminary results can be exported once every score is in, including ${missing.name}.`);
    const unsigned = awaitingSignoff(board, prelim);
    if (unsigned.length) return notYet(`The preliminary results are ready once the deliberation of ${roundLabel(board.rounds, unsigned[0])} is signed off.`);
    const entries = roundPool(board, prelim[0].id).entries;
    const { weights, rows } = standings(board, entries, [PRELIMINARY]);
    const sheet: StandingsSheet = { kind: "preliminary", title: "Preliminary results", weights, rows, placed: null, tieBroken: [], deductions: countedDeductions(board, rows) ?? [] };
    return {
      files: resultsFiles(activity.name, "preliminary"),
      pdf: async (timeZone) => renderStandingsPdf(signedBy(board, prelim), sheet, { timeZone, ...(await people()) }),
    };
  }

  return new Response("Choose which results to download from the Session tab.", { status: 400 });
}

/**
 * Which sheet a download asks for, once it's ready, or why not yet: the results (only once every judge has scored
 * every entry, and without live scoring once every judge has signed), ?sheet=judges each judge's score sheet,
 * ?sheet=notes the judges' notes (at any time), or a pageant's (see pageantSheet). `corrections`: the activity's.
 */
async function sheetFor(board: Board, search: URLSearchParams, corrections: Correction[] | null): Promise<Sheet | Response> {
  const { activity } = board;
  // The judges' notes aren't results: they download whenever there are any, whatever the scores.
  if (search.get("sheet") === "notes") {
    const notes = await getActivityNotes(activity.id);
    if (!notes) return new Response("Judges’ notes need a database update. Run supabase/migrations/018_judge_notes.sql.", { status: 409 });
    return {
      files: { pdf: `${base(activity.name)}-judges-notes.pdf` },
      pdf: async (timeZone) => renderNotesPdf(board, notes, { timeZone, organizer: await reportOrganizer(activity.ownerId) }),
    };
  }
  // A correction still being voted on may change a score: nothing is printed until it's settled.
  if (corrections?.some((c) => c.status === "open")) {
    return notYet("A score correction is waiting for the judges’ votes. The results can be downloaded once it’s settled, since it may change a score.");
  }
  if (activity.kind === "pageant") return pageantSheet(board, search, corrections);

  // An event judged in parts: its results rank the totals over every part (see combinedBoard), and its judges' sheets
  // give each part.
  const parts = eventParts(board);
  const ranked = combinedBoard(board);
  // The corrections that changed a score: an event's own, or (in parts) any part's.
  const applied = parts.length ? parts.flatMap((p) => appliedTo(board, corrections, p.id) ?? []) : appliedTo(board, corrections, null);
  const progress = scoreProgress(ranked);
  if (!progress.complete) return notYet(`Results can be exported once all scores are in (${progress.submitted} of ${progress.possible} so far).`);
  // Without live scoring the results are official once every judge has signed, at the end of the deliberation.
  if (!activity.liveScoring && !activity.signedOffAt) return notYet("The results PDF is ready once every judge has signed, at the end of the deliberation.");
  // Signed in the deliberation, by every judge (each drawn or "(Sgd.)").
  const signed = async () => (activity.liveScoring ? null : await getSignatures(activity.id));
  if (wantsJudgeSheets(search)) {
    return {
      files: sheetsFiles(activity.name),
      pdf: async (timeZone) => {
        const [signatures, full] = await Promise.all([signed(), withBreakdowns(board)]);
        const people = await reportPeople(activity);
        if (parts.length) {
          return renderJudgeSheetsPdf(full, {
            timeZone,
            ...people,
            // Each part's sheet says its share; then each judge's totals over every part.
            parts: parts.map((p) => ({
              board: roundBoard(full, p),
              part: `${p.name} (${formatBound(Math.round(p.weight * 100) / 100)}%)`,
              corrections: appliedTo(board, corrections, p.id) ?? [],
              signatures,
            })),
            totals: judgeTotals(board),
          });
        }
        return renderJudgeSheetsPdf(full, { timeZone, ...people, signatures, corrections: applied ?? [] });
      },
    };
  }
  return {
    files: resultsFiles(activity.name),
    pdf: async (timeZone) => {
      // Its special awards, ranked on the points behind the scores (see awards.ts): a page each after the results.
      const [signatures, details, awards] = await Promise.all([
        signed(),
        getEntryDetails(activity.id),
        activity.specialAwards.length ? withBreakdowns(board).then(awardStandings) : [],
      ]);
      return renderResultsPdf(ranked, {
        timeZone,
        ...(await reportPeople(activity)),
        signatures,
        corrections: applied,
        details,
        awards,
        // In parts, a column each, its points of its share, before the total.
        parts: partPoints(board),
      });
    },
  };
}

/** A download for the export route: the sheet the query asks for, as a PDF, or why not. */
export async function exportResponse(board: Board, search: URLSearchParams): Promise<Response> {
  const timeZone = search.get("tz") ?? undefined;
  const corrections = search.get("sheet") === "notes" ? null : await getCorrections(board.activity.id);
  const sheet = await sheetFor(board, search, corrections);
  if (sheet instanceof Response) return sheet;

  const pdf = await sheet.pdf(timeZone);
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${sheet.files.pdf}"`,
      "Cache-Control": "no-store",
      // Where it was drawn, for a browser's developer tools and the tests: on the worker, as it should be.
      "Server-Timing": `pdf;desc=${pdfDrawnOn()}`,
    },
  });
}


/** An overall's standings as a PDF (see overall.ts): provisional until every quest is final, and says so. */
export async function overallResponse(sheet: OverallSheet, ownerId: string | null, search: URLSearchParams): Promise<Response> {
  const pdf = await renderOverallPdf(sheet, { timeZone: search.get("tz") ?? undefined, organizer: await reportOrganizer(ownerId) });
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${base(sheet.name)}-overall-standings.pdf"`,
      "Cache-Control": "no-store",
      "Server-Timing": `pdf;desc=${pdfDrawnOn()}`,
    },
  });
}
