import { judgesFor, partsOf, partWeights, standingsBy, type StandingRow, type Weight } from "./pageant";
import { eventDeductions, isWithdrawn, rankEntries } from "./scoring";
import type { Board, Round, Score } from "./types";

/**
 * An event judged in parts (e.g. Presentation 80%, Other matter 20%), each part with its own scoring: kept as a pageant
 * sub-activity in parts is, one container round with the parts under it. An event judged as a whole has no rounds, and
 * a pageant's rounds are its program, so neither has parts here.
 */
export const hasEventParts = (board: Pick<Board, "activity" | "rounds">) => board.activity.kind === "event" && board.rounds.length > 0;

/** An event's parts, in order (none for one judged as a whole, or a pageant). */
export function eventParts(board: Pick<Board, "activity" | "rounds">): Round[] {
  if (!hasEventParts(board)) return [];
  const container = board.rounds.find((r) => r.parentId === null);
  return container ? partsOf(board.rounds, container.id) : [];
}

/**
 * Whether an event's parts have their own judges: some judge scores only some of its parts (Judge.parts, see onPanel),
 * so no judge has a total of their own and its total is each part's average over its own judges. Only after a
 * deliberation (see setJudgeParts).
 */
export const ownJudges = (board: Pick<Board, "activity" | "rounds" | "judges">) => hasEventParts(board) && board.judges.some((j) => !!j.parts);

/** Why an event's parts can't be judged yet: one with nobody to judge it (see ownJudges). Null when each has a judge. */
export function partGap(board: Pick<Board, "activity" | "rounds" | "judges">): string | null {
  const empty = eventParts(board).find((p) => judgesFor(board, p).length === 0);
  return empty ? `Nobody judges ${empty.name}. Choose its judges on the Judges tab.` : null;
}

/** An event's part that holds the others: what's on judges' screens when they're judged entry by entry. */
export const partsContainer = (board: Pick<Board, "activity" | "rounds">): Round | null =>
  hasEventParts(board) ? (board.rounds.find((r) => r.parentId === null) ?? null) : null;

/**
 * An event judged in parts as its results rank it: each judge's score for an entry is their total over every part,
 * each part counting for its share (its score as a share of its highest, times its weight), out of 100. A judge counts
 * for an entry only once they've scored it on every part. The average of these is the parts' averages weighted, so
 * the ranking, its ties, the deliberation and every results sheet work on it as they do for an event judged as a
 * whole. Its rounds are left out, so it's worked out once; an event judged as a whole comes back as it is. Parts with
 * their own judges: see panelTotals.
 */
export function combinedBoard(board: Board): Board {
  const parts = eventParts(board);
  if (!parts.length) return board;
  const activity = { ...board.activity, scoringMode: "simple" as const, criteria: [], min: 0, max: 100 };
  if (ownJudges(board)) return { ...board, activity, rounds: [], ...panelTotals(board, parts) };
  const byPart = new Map(parts.map((p) => [p.id, p]));
  const given = new Map<string, Map<string, number>>();
  for (const s of board.scores) {
    if (!s.roundId || !byPart.has(s.roundId)) continue;
    const key = `${s.entryId}|${s.judgeId}`;
    const of = given.get(key) ?? new Map<string, number>();
    of.set(s.roundId, s.value);
    given.set(key, of);
  }
  const scores: Score[] = [];
  for (const [key, of] of given) {
    if (of.size < parts.length) continue;
    const [entryId, judgeId] = key.split("|");
    let total = 0;
    for (const p of parts) total += (p.weight * of.get(p.id)!) / (p.max > 0 ? p.max : 1);
    // Rounded past any decimals shown, so the same scores always add up to the same total.
    scores.push({ entryId, judgeId, value: Math.round(total * 1e6) / 1e6, roundId: null });
  }
  // Held back (see withheldScores): a judge counts as having scored once they've scored every part.
  const scored = board.scored ? combinedMarks(board.scored, parts) : undefined;
  return { ...board, activity, rounds: [], scores, ...(scored ? { scored } : {}) };
}

/**
 * Parts with their own judges (see ownJudges): an entry's total once every part's judges have all scored it, each part
 * its average over its own judges at its share, out of 100. Every judge carries that total, so their average is it and
 * an entry counts as every judge's at once; held back, a mark for every judge then. Before that, nothing.
 */
function panelTotals(board: Board, parts: Round[]): Pick<Board, "scores" | "scored"> {
  const panels = parts.map((part) => ({ part, judges: judgesFor(board, part).map((j) => j.id) }));
  const key = (roundId: string | null | undefined, entryId: string, judgeId: string) => `${roundId}|${entryId}|${judgeId}`;
  const values = new Map(board.scores.map((s) => [key(s.roundId, s.entryId, s.judgeId), s.value]));
  const marked = new Set([...(board.scored ?? []), ...board.scores].map((s) => key(s.roundId, s.entryId, s.judgeId)));
  const complete = (entryId: string, has: (k: string) => boolean) =>
    panels.every(({ part, judges }) => judges.length > 0 && judges.every((j) => has(key(part.id, entryId, j))));
  const scores = board.entries.flatMap((entry) => {
    if (!complete(entry.id, (k) => values.has(k))) return [];
    let total = 0;
    for (const { part, judges } of panels) {
      const average = judges.reduce((n, j) => n + values.get(key(part.id, entry.id, j))!, 0) / judges.length;
      total += (part.weight * average) / (part.max > 0 ? part.max : 1);
    }
    // Rounded past any decimals shown, as combinedBoard's are.
    const value = Math.round(total * 1e6) / 1e6;
    return board.judges.map((j) => ({ entryId: entry.id, judgeId: j.id, value, roundId: null }));
  });
  if (!board.scored) return { scores };
  const scored = board.entries
    .filter((e) => complete(e.id, (k) => marked.has(k)))
    .flatMap((e) => board.judges.map((j) => ({ entryId: e.id, judgeId: j.id, roundId: null })));
  return { scores, scored };
}

/**
 * An event's parts as its results show them beside the total: each entry's average on each part, as points of its
 * share (87.5% on a 60% part is 52.5), in `rows[].points`, rounded to the results' places. Once an entry has a total,
 * its parts count the same judges as its total (those who've scored it on every part: see combinedBoard), so they add up
 * to it but for rounding; until then, each part counts whoever has scored it, so the parts fill in as judging goes. The
 * rows, their totals and their ranks are the results' own (rankEntries on combinedBoard), so every sheet ranks alike.
 * Nothing for an event judged as a whole.
 */
export function partPoints(board: Board): { weights: Weight[]; rows: StandingRow[] } | null {
  const container = partsContainer(board);
  if (!container) return null;
  const combined = combinedBoard(board);
  const counted = new Set(combined.scores.map((s) => `${s.entryId}|${s.judgeId}`));
  const totalled = new Set(combined.scores.map((s) => s.entryId));
  const scores = board.scores.filter((s) => !totalled.has(s.entryId) || counted.has(`${s.entryId}|${s.judgeId}`));
  const { weights, rows } = standingsBy({ ...board, scores }, board.entries, partWeights(board.rounds, container));
  const byEntry = new Map(rows.map((r) => [r.entry.id, r]));
  const ranked = rankEntries(combined.entries, combined.judges, combined.scores, combined.activity, eventDeductions(combined));
  return { weights, rows: ranked.map((r) => ({ ...byEntry.get(r.entry.id)!, total: r.average, rank: r.rank })) };
}

/** Said wherever an event's parts show beside its total: each part is rounded on its own. */
/**
 * Each judge's own points on each part and their total out of 100 (their column in the results), every entry in running
 * order: the last of a judge's score sheets for an event judged in parts. A part they haven't scored is null.
 */
export function judgeTotals(board: Board): { weights: Weight[]; byJudge: Map<string, StandingRow[]> } | null {
  const container = partsContainer(board);
  // Parts with their own judges: no judge has a total (see ownJudges).
  if (!container || ownJudges(board)) return null;
  const weights = partWeights(board.rounds, container);
  const byJudge = new Map<string, StandingRow[]>();
  for (const judge of board.judges) {
    const mine: Board = { ...board, judges: [judge], scores: board.scores.filter((s) => s.judgeId === judge.id), scored: undefined };
    const totals = new Map(combinedBoard(mine).scores.map((s) => [s.entryId, s.value]));
    const { rows } = standingsBy(mine, board.entries, weights);
    byJudge.set(judge.id, rows.map((r) => ({ ...r, total: totals.get(r.entry.id) ?? null })).sort((x, y) => x.number - y.number));
  }
  return { weights, byJudge };
}

export const PARTS_ROUNDING_NOTE = "Each part is rounded on its own, so a row’s parts may not add up exactly to its total.";

/** Whether every total shown is its parts' sum as shown, to the results' places: when not, PARTS_ROUNDING_NOTE says why. */
export function partsAddUp(rows: StandingRow[], places: number): boolean {
  const scale = 10 ** places;
  return rows.every((r) => r.total === null || Math.round([...r.points.values()].reduce<number>((sum, v) => sum + (v ?? 0), 0) * scale) === Math.round(r.total * scale));
}

/**
 * How many of an event's part scores are in, out of each part's judges' on it for every entry still in: a count that
 * moves with each score, where combinedBoard's counts an entry only once a judge has scored it on every part. Held
 * back, the marks of who has scored. Nothing for an event judged as a whole.
 */
export function partProgress(board: Board): { submitted: number; possible: number } | null {
  const parts = eventParts(board);
  if (!parts.length) return null;
  // Each part's own judges (see onPanel): every judge's, unless the parts have their own.
  const panels = new Map(parts.map((p) => [p.id, new Set(judgesFor(board, p).map((j) => j.id))]));
  const still = new Set(board.entries.filter((e) => !isWithdrawn(e)).map((e) => e.id));
  const given = (board.scored ?? board.scores).filter((s) => !!s.roundId && !!panels.get(s.roundId)?.has(s.judgeId) && still.has(s.entryId));
  return { submitted: given.length, possible: [...panels.values()].reduce((n, judges) => n + judges.size * still.size, 0) };
}

function combinedMarks(marks: NonNullable<Board["scored"]>, parts: Round[]): NonNullable<Board["scored"]> {
  const ids = new Set(parts.map((p) => p.id));
  const count = new Map<string, number>();
  for (const m of marks) if (m.roundId && ids.has(m.roundId)) count.set(`${m.entryId}|${m.judgeId}`, (count.get(`${m.entryId}|${m.judgeId}`) ?? 0) + 1);
  return [...count]
    .filter(([, n]) => n === parts.length)
    .map(([key]) => {
      const [entryId, judgeId] = key.split("|");
      return { entryId, judgeId, roundId: null };
    });
}
