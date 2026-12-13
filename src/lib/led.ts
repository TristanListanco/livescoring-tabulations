import { firstNames } from "./names";
import {
  aloneWeights,
  cutPlan,
  finalCutRound,
  judgesFor,
  judgingOrder,
  partsOf,
  programOrder,
  roundLabel,
  roundPool,
  segmentScores,
  showingBoard,
  standings,
  standingsBy,
  type StandingRow,
  type Weight,
} from "./pageant";
import { combinedBoard, partsContainer } from "./event-parts";
import { eventDeductions, isWithdrawn, rankEntries, type DisplayRules } from "./scoring";
import { PRELIMINARY, type Activity, type AwardStanding, type Board, type Entry, type Judge, type Round } from "./types";

/** The green screen overlay is drawn on a fixed 1920×1080 stage and scaled to fit the screen. */
export const STAGE_W = 1920;
export const STAGE_H = 1080;
/** Pure chroma green: the video switcher keys this out. Nothing in the graphic uses it. */
export const KEY_GREEN = "#00ff00";
/** Session storage: which kind of wall this tab last showed ("full" or "key"), for its error screen to match. */
export const LED_MODE = "livescoring:led-mode";

/**
 * waiting: the judge hasn't scored yet. submitted: they have, but scores are held back until
 * every judge is in. shown: the score is visible.
 */
export type TileState = "waiting" | "submitted" | "shown";

export type LedScene =
  | { kind: "empty" }
  | {
      kind: "entry";
      entry: Entry;
      number: number;
      /**
       * label: what the wall calls the judge, their first name (see firstNames); null when the activity keeps
       * judges anonymous, and the wall shows a "?" instead of their name and photo.
       */
      tiles: { judge: Judge; label: string | null; state: TileState; value: number | null }[];
      /** hidden while held back; running while judges are still scoring; final once all have. value: as shown (see rankEntries). */
      average: { state: "none" | "hidden" | "running" | "final"; value: number | null; count: number; total: number };
    };

/**
 * What the LED wall should show right now for the entry the admin put on air. A pageant sub-activity that deliberates
 * (its board's activity isn't live, see showingBoard) shows only that each judge has scored, until it's signed off:
 * from the marks the public board carries instead of scores, or from the scores themselves in the organizer's preview.
 */
export function ledScene(board: Board): LedScene {
  const { activity, judges } = board;
  const row = rankEntries(board.entries, judges, board.scores, activity, eventDeductions(board)).find((r) => r.entry.id === activity.ledEntryId);
  if (!row) return { kind: "empty" };

  const held = !activity.liveScoring && !activity.signedOffAt;
  const marked = new Set((board.scored ?? board.scores).filter((s) => s.entryId === row.entry.id).map((s) => s.judgeId));
  const count = held ? judges.filter((j) => marked.has(j.id)).length : row.count;
  const complete = judges.length > 0 && count === judges.length;
  const hold = held || (activity.ledHoldScores && !complete);
  const labels = firstNames(judges);
  const tiles = judges.map((judge) => {
    const label = activity.ledAnonymous ? null : (labels.get(judge.id) ?? judge.name);
    const value = row.scores.get(judge.id);
    if (held) return marked.has(judge.id) ? { judge, label, state: "submitted" as const, value: null } : { judge, label, state: "waiting" as const, value: null };
    if (value === undefined) return { judge, label, state: "waiting" as const, value: null };
    return hold ? { judge, label, state: "submitted" as const, value: null } : { judge, label, state: "shown" as const, value };
  });

  const state = held ? (count === 0 ? "none" : "hidden") : complete ? "final" : hold ? "hidden" : row.count === 0 ? "none" : "running";
  return {
    kind: "entry",
    entry: row.entry,
    number: row.number,
    tiles,
    average: { state, value: state === "final" || state === "running" ? row.average : null, count, total: judges.length },
  };
}

/**
 * What the LED wall shows: the sub-activity being judged, as the judges and the live results do (see showingBoard), with
 * its criteria totals out of 10 when it asks for that on the wall alone (Round.ledOutOfTen): 87.5% shows as 8.75. The
 * live results, the tally and the PDFs keep the percentages.
 */
export function wallBoard(full: Board): { board: Board; round: Round | null } {
  // An event judged in parts entry by entry: each judge's total over every part, once they've scored them all (see
  // combinedBoard). Part by part, the part in hand, as a pageant's.
  if (partsContainer(full)?.candidateOrder) return { board: combinedBoard(full), round: null };
  const { board, round } = showingBoard(full);
  if (!round?.ledOutOfTen || board.activity.scoringMode !== "criteria") return { board, round };
  return { board: { ...board, activity: { ...board.activity, criteriaDisplay: "ten" } }, round };
}

/**
 * The special award the wall shows in place of the entry on air (see awards.ts): the one the organizer chose, once the
 * results are out (the public board carries the standings then) and every judge has given the points it counts.
 */
export function wallAward(board: Pick<Board, "activity" | "awards">): AwardStanding | null {
  const id = board.activity.ledAwardId;
  return (id && board.awards?.find((a) => a.id === id && a.complete)) || null;
}

/**
 * The rules an average on the wall is printed by: to the organizer's own places for the wall (ledAverageDecimals, e.g.
 * 2 while the results show 1), or as the results.
 */
export const wallAverageRules = <A extends Pick<Activity, "resultDecimals" | "ledAverageDecimals">>(activity: A): A => ({
  ...activity,
  resultDecimals: activity.ledAverageDecimals ?? activity.resultDecimals,
});

/**
 * A score or average as the wall prints it (from scoreText or averageText): scaled to 10, a perfect one is plain "10",
 * however many decimal places the results keep ("10.000" elsewhere).
 */
export function wallText(text: string, rules: DisplayRules): string {
  return rules.scoringMode === "criteria" && rules.criteriaDisplay === "ten" && Number(text) === 10 ? "10" : text;
}

/**
 * The part the LED tab's sample plays on before a pageant's show: pageant proper's first scored live (the wall's busiest
 * part), else the preliminary's. Null when every part's results come after a deliberation, when the wall would show only
 * a tick for each score: nothing worth playing.
 */
export function sampleRound(rounds: Round[]): Round | null {
  const live = judgingOrder(rounds).filter((r) => r.liveScoring);
  return live.find((r) => r.segment === "proper") ?? live[0] ?? null;
}

// A pageant's standings ------------------------------------------------------------

/** A sub-activity's (or a part's) own standings, as Activity.ledStandings keeps them: this, then its id. */
const ALONE = "alone:";

/**
 * The standings a pageant's wall can show in place of the candidate on air (Activity.ledStandings): the preliminary's,
 * then in program order each sub-activity's own, each of its parts', and its cut's. `value` is what's kept; `label`
 * names it in the LED tab's list; `title` heads it on the wall.
 */
export function standingsChoices(rounds: Round[]): { value: string; label: string; title: string }[] {
  const order = programOrder(rounds);
  const final = finalCutRound(rounds);
  return [
    ...(order.some((r) => r.segment === "preliminary") ? [{ value: PRELIMINARY, label: "Preliminary standings", title: "Preliminary standings" }] : []),
    ...order.flatMap((r) => {
      const own = [r, ...partsOf(rounds, r.id)].map((s) => ({ value: `${ALONE}${s.id}`, label: `${roundLabel(rounds, s)} standings`, title: `${roundLabel(rounds, s)} standings` }));
      if (r.cutSize === null) return own;
      const cut = `Top ${r.cutSize} after ${r.name}`;
      return [...own, r.id === final?.id ? { value: r.id, label: `Final standings: ${cut}`, title: "Final standings" } : { value: r.id, label: `Standings: ${cut}`, title: cut }];
    }),
  ];
}

/**
 * A segment the wall's standings count, and its share in percent: a column per judge on its panel (label: their first
 * name, null when the activity keeps judges anonymous), then, with two segments, its average.
 */
export type WallGroup = { segment: Round["segment"]; name: string; weight: number; judges: { judge: Judge; label: string | null }[] };

export type WallStandingsRow = {
  entry: Entry;
  rank: number | null;
  /** Per group: each judge's percentage, and the average the total counts, as shown (see segmentScores), or null before their scores. */
  segments: { judges: (number | null)[]; average: number | null }[];
  /** Points off for deductions, as shown, and whether there are any (see StandingRow). */
  deducted: number;
  hasDeduction: boolean;
  /** Out of 100, or null before every score (or withdrawn). */
  total: number | null;
  /** The cut is confirmed and they didn't go through. */
  out: boolean;
  withdrawn: boolean;
};

export type WallStandings = { title: string; groups: WallGroup[]; rows: WallStandingsRow[]; deducting: boolean };

/**
 * The standings the organizer put on a pageant's wall, as a summary table: each candidate's score from each judge of the
 * preliminary and of pageant proper (the sub-activities the cut counts, weighted as it weighs them), each segment's
 * average, and the total, ranked as the desk ranks the cut (cutPlan). The preliminary's own standings, and a
 * sub-activity's or a part's, have their own judges alone; a sub-activity's (or part's) ranks those it judges by it
 * alone, with no deductions (they come off the preliminary as a whole). Once a cut is
 * confirmed, those who didn't go through are `out`, below anyone who did on the same total. Null when nothing (or
 * nothing this pageant has) is chosen.
 */
export function wallStandings(board: Board): WallStandings | null {
  const view = board.activity.kind === "pageant" ? board.activity.ledStandings : null;
  const choice = view ? standingsChoices(board.rounds).find((c) => c.value === view) : undefined;
  if (!choice) return null;
  if (choice.value === PRELIMINARY) {
    const first = programOrder(board.rounds).find((r) => r.segment === "preliminary")!;
    const { weights, rows } = standings(board, roundPool(board, first.id).entries, [PRELIMINARY]);
    return table(board, choice.title, weights, rows, null);
  }
  if (choice.value.startsWith(ALONE)) {
    const id = choice.value.slice(ALONE.length);
    const { weights, rows } = standingsBy(board, roundPool(board, id).entries, aloneWeights(board.rounds.find((r) => r.id === id)!));
    return table(board, choice.title, weights, rows, null);
  }
  const round = board.rounds.find((r) => r.id === choice.value)!;
  const plan = cutPlan(board, round);
  return table(board, choice.title, plan.weights, plan.rows, round.cutEntryIds);
}

/** The table's rows from ranked standings: `through`, a confirmed cut's (in any order), or null before it. */
function table(board: Board, title: string, weights: Weight[], ranked: StandingRow[], through: string[] | null): WallStandings {
  const labels = firstNames(board.judges);
  const groups = (["preliminary", "proper"] as const).flatMap((segment): WallGroup[] => {
    const counted = weights.filter((w) => w.round.segment === segment);
    if (counted.length === 0) return [];
    return [
      {
        segment,
        name: segment === "preliminary" ? "Preliminary" : "Pageant proper",
        weight: Math.round(counted.reduce((n, w) => n + w.weight, 0) * 100) / 100,
        judges: judgesFor(board, { segment }).map((judge) => ({ judge, label: board.activity.ledAnonymous ? null : (labels.get(judge.id) ?? judge.name) })),
      },
    ];
  });
  const passed = through ? new Set(through) : null;
  const out = (r: StandingRow) => (passed && !passed.has(r.entry.id) ? 1 : 0);
  const index = new Map(ranked.map((r, i) => [r.entry.id, i]));
  // Ranked rows on the same total stand together: within them, whoever went through first. Otherwise as ranked.
  const rows = [...ranked].sort((a, b) => (a.rank !== null && a.rank === b.rank ? out(a) - out(b) : 0) || index.get(a.entry.id)! - index.get(b.entry.id)!);
  return {
    title,
    groups,
    deducting: rows.some((r) => r.hasDeduction),
    rows: rows.map((r) => ({
      entry: r.entry,
      rank: r.rank,
      segments: segmentScores(board, r.entry.id, weights).map((s, i) => ({ judges: groups[i].judges.map((j) => s.judges.get(j.judge.id) ?? null), average: s.average })),
      deducted: r.deducted,
      hasDeduction: r.hasDeduction,
      total: r.total,
      out: out(r) === 1,
      withdrawn: isWithdrawn(r.entry),
    })),
  };
}
