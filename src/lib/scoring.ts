import type { Activity, Board, Criterion, Decimals, Deduction, Entry, Judge, Score } from "./types";

/** What changes how results are shown: the scoring mode, how criteria totals are shown, and decimal places. */
export type DisplayRules = Pick<Activity, "scoringMode" | "criteriaDisplay" | "decimals" | "resultDecimals">;

export type ScoreRules = { min: number; max: number; decimals: Decimals };

export type Key = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "." | "back" | "clear";

export function formatScore(value: number, decimals: number): string {
  return value.toFixed(decimals);
}

/**
 * Scores are added and compared in thousandths, as whole numbers: judges enter up to three decimal places, and whole
 * numbers keep sums and averages exact whatever the float error.
 */
const THOUSANDTHS = 1000;
const thousandths = (value: number) => Math.round(value * THOUSANDTHS);

/** Show a range bound without trailing zeros, e.g. 1 or 9.5. */
export function formatBound(value: number): string {
  return String(Number(value.toFixed(3)));
}

function integerDigits(max: number): number {
  return String(Math.trunc(max)).length;
}

/** Apply one keypad press to the typed score. Keys that would make an impossible number are ignored. */
export function applyKey(buffer: string, key: Key, rules: ScoreRules): string {
  if (key === "clear") return "";
  if (key === "back") return buffer.slice(0, -1);

  if (key === ".") {
    if (rules.decimals === 0 || buffer.includes(".")) return buffer;
    return buffer === "" ? "0." : `${buffer}.`;
  }

  const [int, frac] = buffer.split(".");
  if (frac !== undefined) {
    return frac.length >= rules.decimals ? buffer : buffer + key;
  }
  const next = int === "0" ? key : int + key;
  return next.length > integerDigits(rules.max) ? buffer : next;
}

export type ParsedScore = { ok: true; value: number } | { ok: false; error: string };

/**
 * Whether a typed score is already above the max. More digits can only make it bigger, so judges are told
 * straight away instead of when they try to submit.
 */
export function overMax(input: string, rules: Pick<ScoreRules, "max">): boolean {
  const text = input.trim();
  return /^\d+(\.\d*)?$/.test(text) && thousandths(Number(text)) > thousandths(rules.max);
}

export function overMaxMessage(input: string, rules: Pick<ScoreRules, "max">): string {
  return `${input} is above the maximum of ${formatBound(rules.max)}.`;
}

export function rangeLabel(rules: ScoreRules): string {
  return `${formatBound(rules.min)} to ${formatBound(rules.max)}`;
}

/** Validate a typed score against the activity's range and decimal places. */
export function parseScore(input: string, rules: ScoreRules): ParsedScore {
  const text = input.trim();
  if (text === "" || text === ".") return { ok: false, error: "Enter a score first." };
  if (!/^\d+(\.\d*)?$/.test(text)) return { ok: false, error: "Scores can only contain digits and one decimal point." };

  const frac = text.split(".")[1] ?? "";
  if (frac.length > rules.decimals) {
    return {
      ok: false,
      error: rules.decimals === 0 ? "Use a whole number." : `Use at most ${rules.decimals} decimal place${rules.decimals > 1 ? "s" : ""}.`,
    };
  }

  const units = thousandths(Number(text));
  if (units < thousandths(rules.min) || units > thousandths(rules.max)) {
    return { ok: false, error: `Enter a score from ${rangeLabel(rules)}.` };
  }
  return { ok: true, value: units / THOUSANDTHS };
}

export type RankedRow = {
  entry: Entry;
  number: number;
  scores: Map<string, number>;
  count: number;
  /**
   * The average as the audience sees it: rounded to the results' decimal places, and for criteria shown
   * scaled to 10, already divided by 10. Ranks compare this, so ties match what is displayed.
   */
  average: number | null;
  rank: number | null;
  /** What an event's deductions took off the average, as shown (see eventDeductions); missing with none. */
  deducted?: number;
};

/** An event's deductions, for rankEntries. A pageant's come off its preliminary score instead (see standings). */
export const eventDeductions = (board: Pick<Board, "activity" | "deductions">) => (board.activity.kind === "event" ? board.deductions : undefined);

/** Criteria totals shown "scaled to 10" are the total out of 100 divided by 10. */
export function shownDivisor(rules: DisplayRules): number {
  return rules.scoringMode === "criteria" && rules.criteriaDisplay === "ten" ? 10 : 1;
}

/**
 * numerator ÷ denominator rounded half up to `places` decimals. Called with whole numbers (sums of scores in
 * thousandths), so a value exactly halfway between two results always rounds up, whatever the float error.
 */
function roundShown(numerator: number, denominator: number, places: number): number {
  return Math.round((numerator * 10 ** places) / denominator) / 10 ** places;
}

/** An entry the organizer marked withdrawn: not ranked, not waited for, not scored (see Entry.withdrawnAt). */
export const isWithdrawn = (entry: Pick<Entry, "withdrawnAt">) => !!entry.withdrawnAt;

/**
 * Rank entries by the average of the scores submitted so far.
 * Ties share a rank (1, 1, 3). Unscored entries go last, unranked, in entry order; withdrawn ones after them, with no
 * average, though their scores stay in `scores`. `deductions` (an event's, see eventDeductions) come off the scores
 * added up, or off each judge's (`perJudge`), before the average; it never goes below 0.
 */
export function rankEntries(entries: Entry[], judges: Judge[], scores: Score[], rules: DisplayRules, deductions?: readonly Deduction[]): RankedRow[] {
  const divisor = shownDivisor(rules);
  const judgeIds = new Set(judges.map((j) => j.id));
  const ordered = [...entries].sort((a, b) => a.position - b.position);

  const rows: RankedRow[] = ordered.map((entry, index) => {
    const mine = new Map<string, number>();
    let sum = 0;
    for (const s of scores) {
      if (s.entryId !== entry.id || !judgeIds.has(s.judgeId)) continue;
      mine.set(s.judgeId, s.value);
      sum += thousandths(s.value);
    }
    const count = mine.size;
    // In thousandths too, so the same deductions always take off the same: once off the total, or off each judge's score.
    const off = count ? (deductions ?? []).reduce((n, d) => (d.entryId === entry.id ? n + thousandths(d.points) * (d.perJudge ? count : 1) : n), 0) : 0;
    const taken = Math.min(off, sum);
    const counts = count > 0 && !isWithdrawn(entry);
    return {
      entry,
      number: entry.number ?? index + 1,
      scores: mine,
      count,
      average: counts ? roundShown(sum - taken, THOUSANDTHS * count * divisor, rules.resultDecimals) : null,
      rank: null,
      ...(counts && taken > 0 ? { deducted: roundShown(taken, THOUSANDTHS * count * divisor, rules.resultDecimals) } : {}),
    };
  });

  rows.sort((a, b) => {
    if (isWithdrawn(a.entry) !== isWithdrawn(b.entry)) return isWithdrawn(a.entry) ? 1 : -1;
    if (a.average === null || b.average === null) {
      if (a.average !== b.average) return a.average === null ? 1 : -1;
      return a.number - b.number;
    }
    return b.average - a.average || a.number - b.number;
  });

  rows.forEach((row, i) => {
    if (row.average === null) return;
    const prev = rows[i - 1];
    row.rank = prev && prev.average === row.average ? prev.rank : i + 1;
  });
  return rows;
}

/**
 * The live results' standings: averages every judge is in on first, ranked among themselves (ties share a rank, and the
 * order of `ranking`, tie breaks included, holds), then averages still waiting on judges, then entries with none. Only
 * a complete average has a rank: one on one judge of three can still fall, so it isn't shown as a place.
 */
export function liveStandings(ranking: RankedRow[], judgeCount: number): RankedRow[] {
  const complete = (r: RankedRow) => judgeCount > 0 && r.average !== null && r.count >= judgeCount;
  const done = ranking.filter(complete);
  let rank = 0;
  const ranked = done.map((row, i) => {
    if (i === 0 || done[i - 1].rank !== row.rank) rank = i + 1;
    return { ...row, rank };
  });
  return [...ranked, ...ranking.filter((r) => !complete(r) && r.average !== null).map((r) => ({ ...r, rank: null })), ...ranking.filter((r) => r.average === null)];
}

/** One row of a judge's score sheet: an entry in running order and what the judge gave it. */
export type JudgeSheetRow = {
  entry: Entry;
  number: number;
  /** Criteria scoring: the points for each criterion, in the activity's order (null where a score has no breakdown). */
  points: (number | null)[];
  /** The judge's score (with criteria, the total out of 100), or null when they haven't scored the entry. */
  value: number | null;
};

/** A judge's score sheet: every entry in running order, numbered as on the results sheet, with that judge's score. */
export function judgeSheet(board: Board, judgeId: string): JudgeSheetRow[] {
  const criteria = board.activity.scoringMode === "criteria" ? board.activity.criteria : [];
  const mine = new Map(board.scores.filter((s) => s.judgeId === judgeId).map((s) => [s.entryId, s]));
  return [...board.entries]
    .sort((a, b) => a.position - b.position)
    .map((entry, index) => {
      const score = mine.get(entry.id);
      return { entry, number: entry.number ?? index + 1, points: criteria.map((c) => score?.breakdown?.[c.id] ?? null), value: score?.value ?? null };
    });
}

/**
 * A board whose scores aren't to be seen yet (an event without live scoring, until the judges have deliberated and the
 * organizer has signed): which judge has scored which entry, without the scores. It's what the audience's screens and
 * the organizer's desk are sent, so the scores never reach a browser before then except through the private tally,
 * behind the organizer's password.
 */
export function withheldScores(board: Board): Board {
  return { ...board, scores: [], scored: board.scores.map((s) => ({ entryId: s.entryId, judgeId: s.judgeId, roundId: s.roundId ?? null })) };
}

/** How many of the expected scores (every judge × every entry still in, not withdrawn) are in. */
export function scoreProgress(board: Board): { submitted: number; possible: number; complete: boolean } {
  const judgeIds = new Set(board.judges.map((j) => j.id));
  const entryIds = new Set(board.entries.filter((e) => !isWithdrawn(e)).map((e) => e.id));
  const submitted = board.scores.filter((s) => judgeIds.has(s.judgeId) && entryIds.has(s.entryId)).length;
  const possible = judgeIds.size * entryIds.size;
  return { submitted, possible, complete: possible > 0 && submitted === possible };
}

// Display -------------------------------------------------------------------------------

const percentSign = (rules: DisplayRules) => (rules.scoringMode === "criteria" && rules.criteriaDisplay !== "ten" ? "%" : "");

/**
 * One judge's score as the audience sees it. Simple mode: the score exactly as the judge entered it.
 * Criteria mode: the total out of 100 with the results' decimal places, as a percentage ("87.50%") or
 * scaled to 10 ("8.75").
 */
export function scoreText(value: number, rules: DisplayRules): string {
  if (rules.scoringMode !== "criteria") return formatScore(value, rules.decimals);
  const shown = roundShown(thousandths(value), THOUSANDTHS * shownDivisor(rules), rules.resultDecimals);
  return `${shown.toFixed(rules.resultDecimals)}${percentSign(rules)}`;
}

/** An average from rankEntries as the audience sees it. */
export function averageText(average: number | null, rules: DisplayRules): string {
  return average === null ? "—" : `${average.toFixed(rules.resultDecimals)}${percentSign(rules)}`;
}

/** A ranking row's average as shown: "Withdrawn" for an entry that withdrew (it has none), otherwise as averageText. */
export const rowAverageText = (row: Pick<RankedRow, "entry" | "average">, rules: DisplayRules) =>
  isWithdrawn(row.entry) ? "Withdrawn" : averageText(row.average, rules);

/** One line describing how the activity is scored, for headers and the PDF. */
export function rulesSummary(activity: Pick<Activity, "scoringMode" | "criteria" | "criteriaDisplay" | "min" | "max" | "decimals">): string {
  if (activity.scoringMode !== "criteria") {
    const places = activity.decimals === 0 ? "whole numbers" : `${activity.decimals} decimal place${activity.decimals > 1 ? "s" : ""}`;
    return `Scores from ${rangeLabel(activity)}, ${places}.`;
  }
  const list = activity.criteria.map((c) => `${c.name} ${c.min ? `${formatBound(c.min)} to ` : ""}${formatBound(c.max)}`).join(", ");
  const shown = activity.criteriaDisplay === "ten" ? "scaled to 10" : "as a percentage";
  return `Criteria: ${list}. Totals out of 100, shown ${shown}.`;
}

/** What a judge can give one criterion: from its lowest score (or 0) to its points. */
export const criterionRules = (c: Criterion, decimals: Decimals): ScoreRules => ({ min: c.min ?? 0, max: c.max, decimals });

/** Criteria mode: points per criterion → total, or an error. Each value is checked against its criterion's max. */
export function parseBreakdown(
  typed: Record<string, string>,
  criteria: Criterion[],
  decimals: Decimals,
): { ok: true; total: number; breakdown: Record<string, number> } | { ok: false; error: string } {
  const breakdown: Record<string, number> = {};
  let units = 0;
  for (const c of criteria) {
    const parsed = parseScore(typed[c.id] ?? "", criterionRules(c, decimals));
    if (!parsed.ok) return { ok: false, error: `${c.name}: ${parsed.error}` };
    breakdown[c.id] = parsed.value;
    units += thousandths(parsed.value);
  }
  return { ok: true, total: units / THOUSANDTHS, breakdown };
}

/** A running total of typed criteria points, ignoring any that don't parse yet: what the keypad shows as judges type. */
export function typedTotal(typed: Record<string, string>, criteria: Criterion[], decimals: Decimals): number {
  let units = 0;
  for (const c of criteria) {
    const parsed = parseScore(typed[c.id] ?? "", criterionRules(c, decimals));
    if (parsed.ok) units += thousandths(parsed.value);
  }
  return units / THOUSANDTHS;
}
