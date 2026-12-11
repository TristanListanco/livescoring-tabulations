import { partsOf, partWeights, standingsBy, type StandingRow, type Weight } from "./pageant";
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

/** An event's part that holds the others: what's on judges' screens when they're judged entry by entry. */
export const partsContainer = (board: Pick<Board, "activity" | "rounds">): Round | null =>
  hasEventParts(board) ? (board.rounds.find((r) => r.parentId === null) ?? null) : null;

/**
 * An event judged in parts as its results rank it: each judge's score for an entry is their total over every part,
 * each part counting for its share (its score as a share of its highest, times its weight), out of 100. A judge counts
 * for an entry only once they've scored it on every part. The average of these is the parts' averages weighted, so
 * the ranking, its ties, the deliberation and every results sheet work on it as they do for an event judged as a
 * whole. Its rounds are left out, so it's worked out once; an event judged as a whole comes back as it is.
 */
export function combinedBoard(board: Board): Board {
  const parts = eventParts(board);
  if (!parts.length) return board;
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
  return {
    ...board,
    activity: { ...board.activity, scoringMode: "simple", criteria: [], min: 0, max: 100 },
    rounds: [],
    scores,
    ...(scored ? { scored } : {}),
  };
}

/**
 * An event's parts as its results show them beside the total: each entry's average on each part, as points of its
 * share (87.5% on a 60% part is 52.5), in `rows[].points`, rounded to the results' places. Only the scores of judges
 * who've scored the entry on every part count, as for its total (see combinedBoard), so the parts add up to the total
 * but for rounding. Nothing for an event judged as a whole.
 */
export function partPoints(board: Board): { weights: Weight[]; rows: StandingRow[] } | null {
  const container = partsContainer(board);
  if (!container) return null;
  const counted = new Set(combinedBoard(board).scores.map((s) => `${s.entryId}|${s.judgeId}`));
  const scores = board.scores.filter((s) => counted.has(`${s.entryId}|${s.judgeId}`));
  return standingsBy({ ...board, scores }, board.entries, partWeights(board.rounds, container));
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
