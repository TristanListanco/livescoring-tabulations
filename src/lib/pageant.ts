import { editable, runningSegment, segmentPhase } from "./lifecycle";
import { listNames } from "./names";
import { isWithdrawn, withheldScores } from "./scoring";
import { ordinal, tieKey } from "./ties";
import { PRELIMINARY, type Activity, type Board, type CutTie, type Deduction, type Entry, type Judge, type Round, type Score } from "./types";

/**
 * Pageant mode. Candidates (the activity's entries) go through the preliminary segment's sub-activities, then
 * pageant proper's, where cuts narrow the field (Top 10, Top 5, Top 3). Each sub-activity is scored like an
 * activity of its own, so the judges' keypads, the LED wall and the live results reuse what events use: they're
 * handed a board narrowed to one sub-activity (see roundBoard).
 */

/**
 * Sub-activities in program order, the preliminary segment first, then pageant proper. Not their parts: segments,
 * shares, cuts and what a cut counts are all made of sub-activities.
 */
export function programOrder(rounds: Round[]): Round[] {
  const segment = (r: Round) => (r.segment === "preliminary" ? 0 : 1);
  return rounds.filter((r) => r.parentId === null).sort((a, b) => segment(a) - segment(b) || a.position - b.position);
}

/** A sub-activity's parts in order, or none when judges score the sub-activity itself. */
export function partsOf(rounds: Round[], roundId: string): Round[] {
  return rounds.filter((r) => r.parentId === roundId).sort((a, b) => a.position - b.position);
}

/** A sub-activity whose parts' results were set each on its own, and differ: some live, some after a deliberation. */
export function resultsByPart(rounds: Round[], round: Round): boolean {
  const parts = partsOf(rounds, round.id);
  return parts.some((p) => p.liveScoring) && parts.some((p) => !p.liveScoring);
}

/** What judges score, in program order: each sub-activity, or its parts in its place. */
export function judgingOrder(rounds: Round[]): Round[] {
  return programOrder(rounds).flatMap((r) => {
    const parts = partsOf(rounds, r.id);
    return parts.length ? parts : [r];
  });
}

/**
 * A preliminary sub-activity judged candidate by candidate: it goes on judges' screens as a whole, and each candidate is
 * scored on every part before the next is shown, each judge going through the parts on their own (see partFor).
 */
export const byCandidate = (rounds: Round[], round: Round) => round.candidateOrder && partsOf(rounds, round.id).length > 0;

/**
 * What goes on judges' screens, in program order: each sub-activity, or its parts in its place, except one judged
 * candidate by candidate, which goes on as a whole.
 */
export function screenOrder(rounds: Round[]): Round[] {
  return programOrder(rounds).flatMap((r) => {
    const parts = partsOf(rounds, r.id);
    return parts.length && !r.candidateOrder ? parts : [r];
  });
}

/** The sub-activity a part belongs to, or the sub-activity itself. */
export function unitOf(rounds: Round[], round: Round): Round {
  return (round.parentId && rounds.find((r) => r.id === round.parentId)) || round;
}

/** A part's name with its sub-activity's, as judges and screens see it: "Closed-door interview · Q&A". */
export function roundLabel(rounds: Round[], round: Round): string {
  const unit = unitOf(rounds, round);
  return unit === round ? round.name : `${unit.name} · ${round.name}`;
}

/** Every candidate with their number in the full running order, which they keep through every cut. */
function numbered(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) => a.position - b.position).map((e, i) => ({ ...e, number: i + 1 }));
}

/**
 * The candidates a sub-activity judges: everyone, or those who went through the last cut before it.
 * blockedBy: an earlier cut the organizer hasn't confirmed yet, so this sub-activity can't start.
 */
export function roundPool(board: Pick<Board, "entries" | "rounds">, roundId: string): { entries: Entry[]; blockedBy: Round | null } {
  const order = programOrder(board.rounds);
  // A part judges the same candidates as its sub-activity.
  const round = board.rounds.find((r) => r.id === roundId);
  const unitId = round ? unitOf(board.rounds, round).id : roundId;
  const index = order.findIndex((r) => r.id === unitId);
  const all = numbered(board.entries);
  for (let i = index - 1; i >= 0; i--) {
    const earlier = order[i];
    if (earlier.cutSize === null) continue;
    if (earlier.cutEntryIds === null) return { entries: roundPool(board, earlier.id).entries, blockedBy: earlier };
    const through = new Set(earlier.cutEntryIds);
    return { entries: all.filter((e) => through.has(e.id)), blockedBy: null };
  }
  return { entries: all, blockedBy: null };
}

/**
 * Whether a judge judges this sub-activity (or part): their panel is both segments, or its segment; and in an event whose
 * parts have their own judges, it's one of their parts (the parts' container, with no parent, is everyone's).
 */
type PanelOf = Pick<Round, "segment"> & Partial<Pick<Round, "id" | "parentId">>;
export const onPanel = (judge: Pick<Judge, "panel" | "parts">, round: PanelOf) =>
  (judge.panel === "all" || judge.panel === round.segment) && (!judge.parts || !round.parentId || judge.parts.includes(round.id ?? ""));

/**
 * The judges of a sub-activity (or part): every judge for an event, and for a pageant those on its segment's panel,
 * since the preliminary can have its own set of judges.
 */
export function judgesFor(board: Pick<Board, "activity" | "judges">, round: PanelOf): Judge[] {
  return board.judges.filter((j) => onPanel(j, round));
}

/** The judges of any of these sub-activities, in panel order: who signs a standings sheet that counts them. */
export function judgesForRounds(board: Pick<Board, "activity" | "judges">, rounds: PanelOf[]): Judge[] {
  return board.judges.filter((j) => rounds.some((r) => judgesFor(board, r).includes(j)));
}

/** A sub-activity's scoring in the shape of an activity, so keypads, scoreboards and the LED wall use it unchanged. */
export function withRoundRules(activity: Activity, round: Round): Activity {
  return {
    ...activity,
    scoringMode: round.scoringMode,
    criteria: round.criteria,
    criteriaDisplay: round.criteriaDisplay,
    min: round.min,
    max: round.max,
    decimals: round.decimals,
  };
}

/** One sub-activity as a board of its own: its rules, its judges, its candidates, and only the scores given in it. */
export function roundBoard(board: Board, round: Round): Board {
  return {
    ...board,
    activity: withRoundRules(board.activity, round),
    judges: judgesFor(board, round),
    entries: roundPool(board, round.id).entries,
    scores: board.scores.filter((s) => s.roundId === round.id),
    // Held back from the audience (see loadPublicBoard): which judge has scored which candidate in it.
    ...(board.scored ? { scored: board.scored.filter((s) => s.roundId === round.id) } : {}),
  };
}

// Deliberation per sub-activity ---------------------------------------------------------

/**
 * Whether judges score a sub-activity (or part) at their own pace: it deliberates, the organizer chose it, and its
 * deliberation hasn't started. A part follows its sub-activity (its row carries the same setting).
 */
export const roundAtOwnPace = (round: Pick<Round, "liveScoring" | "independentScoring" | "deliberationStartedAt">) =>
  !round.liveScoring && round.independentScoring && round.deliberationStartedAt === null;

/**
 * Whether a sub-activity's (or part's) scores are out for the audience: it scores live, or its judges have deliberated
 * and signed, and the organizer has signed it off. A part follows its sub-activity's setting, and deliberates on its own.
 */
export const roundReleased = (round: Pick<Round, "liveScoring" | "signedOffAt">) => round.liveScoring || round.signedOffAt !== null;

/**
 * A pageant's board with the scores of each sub-activity (or part) still held back (see roundReleased) taken out: which
 * judge has scored which candidate in it stays, as marks in `scored`. What the audience's screens and the organizer's
 * desk are sent, so a held score reaches no browser before it's released, except through the private tally.
 */
export function withheldRounds(board: Board): Board {
  const held = new Set(board.rounds.filter((r) => !roundReleased(r)).map((r) => r.id));
  const isHeld = (s: Score) => s.roundId != null && held.has(s.roundId);
  if (!board.scores.some(isHeld)) return board;
  const { scored } = withheldScores({ ...board, scores: board.scores.filter(isHeld) });
  return { ...board, scores: board.scores.filter((s) => !isHeld(s)), scored };
}

/**
 * A pageant's sub-activities as the audience's screens get them. The chair's picks for a tie at a cut stay off (they're
 * the organizer's to confirm), and a confirmed cut is who went through, not in what order. The final cut's placements
 * aren't sent at all, since the organizer announces them, unless a sub-activity follows it and needs to know who's in,
 * or the organizer has put its standings on the LED wall (`onWall`, see wallStandings): that's announcing who placed,
 * though still not in what order.
 */
export function publicRounds(rounds: Round[], onWall: string | null = null): Round[] {
  const order = programOrder(rounds);
  const last = finalCutRound(rounds);
  const sendFinal = last !== null && (order[order.length - 1]?.id !== last.id || last.id === onWall);
  return rounds.map((r) => ({
    ...r,
    cutTies: r.cutTies === undefined ? undefined : null,
    cutEntryIds: r.cutEntryIds === null || (!sendFinal && r.id === last?.id) ? null : [...r.cutEntryIds].sort(),
  }));
}

/** Whether a sub-activity's (or part's) judges are deliberating it now: started, and not yet signed off. */
export const roundDeliberating = (round: Pick<Round, "liveScoring" | "deliberationStartedAt" | "signedOffAt">) =>
  !round.liveScoring && round.deliberationStartedAt !== null && round.signedOffAt === null;

/** The sub-activity (or part) being deliberated, if one is: only one at a time. */
export const deliberatingRound = (board: Pick<Board, "rounds">): Round | null => judgingOrder(board.rounds).find(roundDeliberating) ?? null;

/** What judges score in these sub-activities: each one's parts, or the sub-activity itself. */
const judgedIn = (rounds: Round[], units: Round[]) => units.flatMap((u) => (partsOf(rounds, u.id).length ? partsOf(rounds, u.id) : [u]));

/**
 * The sub-activities (or parts) among these whose deliberation isn't signed off yet: their scores aren't final, so a
 * cut that counts them, or the end of their segment, waits for them.
 */
export const awaitingSignoff = (board: Pick<Board, "rounds">, units: Round[]): Round[] => judgedIn(board.rounds, units).filter((r) => !roundReleased(r));

/**
 * Why a sub-activity's (or part's) deliberation can't start now, or null when it can: it deliberates rather than
 * scoring live, every judge on its panel has scored every candidate in it, and no other one is being deliberated.
 */
export function roundDeliberationGap(board: Board, round: Round): string | null {
  const name = roundLabel(board.rounds, round);
  if (round.liveScoring) return `${name} scores live, so it has no deliberation.`;
  if (round.signedOffAt) return `${name} is signed off.`;
  if (round.deliberationStartedAt) return `The judges are deliberating ${name}.`;
  const progress = roundProgress(board, round);
  if (!progress.complete) {
    const left = progress.possible - progress.submitted;
    return `${name} has ${left} ${left === 1 ? "score" : "scores"} to come. Its deliberation starts once every judge has scored every candidate.`;
  }
  const other = deliberatingRound(board);
  if (other) return `The judges are deliberating ${roundLabel(board.rounds, other)}. Sign it off first.`;
  return null;
}

/**
 * Which judge has scored which candidate in what. On the public pages the scores of a sub-activity held back are
 * marks in `scored`, and the released ones are still in `scores` (see loadPublicBoard): both count.
 */
const scoreMarks = (board: Board) => [...(board.scored ?? []), ...board.scores];

/**
 * The part of a sub-activity judged candidate by candidate that is in hand for the candidate on screen. A judge's
 * (`judgeId`): the first part they haven't scored them in, or the last once they've scored them all. Everyone else's
 * (null), the LED wall's and the live results': the last part every judge on its panel has finished, held up while
 * they score the next, or the first while none is finished. With no candidate shown, the first.
 */
export function partFor(board: Board, unit: Round, judgeId: string | null): Round {
  // A judge's own parts, where the parts have their own judges (see onPanel).
  const judge = judgeId ? board.judges.find((j) => j.id === judgeId) : undefined;
  const all = partsOf(board.rounds, unit.id);
  const own = judge ? all.filter((p) => onPanel(judge, p)) : all;
  const parts = own.length ? own : all;
  const entryId = board.activity.currentEntryId;
  if (!entryId) return parts[0];
  const marks = scoreMarks(board);
  // Each part done by its own judges: the judge's, or (for the audience) everyone on it.
  const done = (part: Round) =>
    (judgeId ? [judgeId] : judgesFor(board, part).map((j) => j.id)).every((j) => marks.some((s) => s.roundId === part.id && s.entryId === entryId && s.judgeId === j));
  const next = parts.findIndex((p) => !done(p));
  if (next === -1) return parts[parts.length - 1];
  return judgeId ? parts[next] : parts[Math.max(next - 1, 0)];
}

/**
 * In a sub-activity judged candidate by candidate (or an event in parts): a mark for each judge and candidate once that
 * judge has scored them on every part they judge (see onPanel). What the desk counts as "scored".
 */
export function candidateMarks(board: Board, unit: Round): { entryId: string; judgeId: string }[] {
  const parts = partsOf(board.rounds, unit.id);
  const ids = new Set(parts.map((p) => p.id));
  // How many parts each judge scores in it.
  const owed = new Map(board.judges.map((j) => [j.id, parts.filter((p) => onPanel(j, p)).length]));
  const counts = new Map<string, { entryId: string; judgeId: string; n: number }>();
  for (const s of scoreMarks(board)) {
    if (!s.roundId || !ids.has(s.roundId)) continue;
    const key = `${s.judgeId}:${s.entryId}`;
    const mark = counts.get(key) ?? { entryId: s.entryId, judgeId: s.judgeId, n: 0 };
    mark.n++;
    counts.set(key, mark);
  }
  return [...counts.values()].filter((m) => m.n === (owed.get(m.judgeId) ?? parts.length)).map(({ entryId, judgeId }) => ({ entryId, judgeId }));
}

/**
 * The judges on the panel being shown who haven't scored the entry on screen yet: in a sub-activity judged candidate
 * by candidate, on every part. None with nothing on screen. The chair moves judges on only once there are none.
 */
export function stillToScore(board: Board): Judge[] {
  const entryId = board.activity.currentEntryId;
  if (!entryId) return [];
  const { board: showing, onScreen } = showingBoard(board);
  const whole = onScreen && byCandidate(board.rounds, onScreen) ? onScreen : null;
  const marks = whole ? candidateMarks(board, whole) : scoreMarks(showing);
  // Candidate by candidate, everyone on it: its parts can have their own judges (see onPanel).
  return (whole ? judgesFor(board, whole) : showing.judges).filter((j) => !marks.some((m) => m.judgeId === j.id && m.entryId === entryId));
}

/**
 * What the judges, the LED wall and the live results follow. An event as it is; a pageant, the sub-activity
 * being judged, or no candidates at all between sub-activities. One judged candidate by candidate shows the part in
 * hand (see partFor): a judge's own (`judgeId`), or `pinned`, one of its parts the judge went back to; the audience's,
 * the last part every judge has finished, held up while they score the next. `onScreen`: the
 * row judges' screens are on, the sub-activity itself in that case.
 */
export function showingBoard(board: Board, judgeId: string | null = null, pinned: string | null = null): { board: Board; round: Round | null; onScreen: Round | null } {
  // An event judged as a whole is all on screen; one judged in parts (see event-parts.ts) shows a part, as a pageant does.
  if (board.rounds.length === 0) return { board, round: null, onScreen: null };
  const onScreen = board.rounds.find((r) => r.id === board.activity.currentRoundId) ?? null;
  const round =
    onScreen && byCandidate(board.rounds, onScreen)
      ? (partsOf(board.rounds, onScreen.id).find((p) => p.id === pinned) ?? partFor(board, onScreen, judgeId))
      : onScreen;
  // A part goes by its full name ("Closed-door interview · Q&A") wherever it's shown. One that deliberates holds its
  // scores back like an event without live scoring (see roundReleased): a tick for each, until it's signed off.
  if (round) {
    const shown = roundBoard(board, round);
    return {
      board: { ...shown, activity: { ...shown.activity, liveScoring: roundReleased(round), independentScoring: roundAtOwnPace(round) } },
      // An event's part goes by its own name: its container ("Parts") is the event itself.
      round: { ...round, name: board.activity.kind === "pageant" ? roundLabel(board.rounds, round) : round.name },
      onScreen,
    };
  }
  return { board: { ...board, activity: { ...board.activity, currentEntryId: null, ledEntryId: null }, entries: [], scores: [] }, round: null, onScreen: null };
}

/**
 * What comes after the sub-activity (or part) being judged, in the segment running now: its cut, once its last part
 * is judged and the cut is still to confirm, or the next thing to judge. Null once the segment is all judged (the
 * desk then offers its end). A part comes back with its full name ("Interview · Q&A"). One judged candidate by
 * candidate is a single step (see screenOrder) whose parts are deliberated one after another once it's all scored.
 */
export function nextUp(board: Board, round: Round | null): { kind: "cut" | "round" | "deliberate"; round: Round } | null {
  const segment = runningSegment(board.activity);
  const order = screenOrder(board.rounds).filter((r) => r.segment === segment);
  const labelled = (r: Round) => ({ ...r, name: roundLabel(board.rounds, r) });
  // A fully scored one whose results wait for a deliberation not started yet: that comes first. Its first such part,
  // for one judged candidate by candidate, once the part before is signed off.
  const toDeliberate = (r: Round) => {
    const judged = byCandidate(board.rounds, r) ? partsOf(board.rounds, r.id) : [r];
    if (!roundProgress(board, r).complete || judged.some(roundDeliberating)) return null;
    return judged.find((p) => !roundReleased(p) && !p.deliberationStartedAt) ?? null;
  };
  // The cut that comes right after this step, if it's still to confirm: after a sub-activity's last part, or after it.
  const cutAfter = (r: Round) => {
    const unit = unitOf(board.rounds, r);
    const parts = partsOf(board.rounds, unit.id);
    const last = parts.length && !byCandidate(board.rounds, unit) ? parts[parts.length - 1] : unit;
    return last.id === r.id && unit.cutSize !== null && unit.cutEntryIds === null ? unit : null;
  };
  if (!round) {
    // Between sub-activities: the first one not done yet, or the cut holding it back.
    for (const r of order) {
      if (roundProgress(board, r).complete) {
        const deliberate = toDeliberate(r);
        if (deliberate) return { kind: "deliberate", round: labelled(deliberate) };
        const cut = cutAfter(r);
        if (cut) return { kind: "cut", round: cut };
        continue;
      }
      const { blockedBy } = roundPool(board, r.id);
      return blockedBy ? { kind: "cut", round: blockedBy } : { kind: "round", round: labelled(r) };
    }
    return null;
  }
  const now = board.rounds.find((r) => r.id === round.id) ?? round;
  // The step it's part of: itself, or (a part being deliberated) the sub-activity judged candidate by candidate.
  const step = order.find((r) => r.id === now.id || r.id === now.parentId) ?? now;
  const deliberate = toDeliberate(step);
  if (deliberate) return { kind: "deliberate", round: labelled(deliberate) };
  const cut = cutAfter(step);
  if (cut) return { kind: "cut", round: cut };
  const next = order[order.indexOf(step) + 1];
  if (next) return { kind: "round", round: labelled(next) };
  // The segment's last: whatever of it was skipped and still has scores to come.
  const open = order.find((r) => r.id !== step.id && !roundProgress(board, r).complete && !roundPool(board, r.id).blockedBy);
  if (open) return { kind: "round", round: labelled(open) };
  // Every score in, and one judged before (say a deliberated part, then a live one after it) still waits for its
  // deliberation: the segment can't end until it's signed off.
  for (const r of order) {
    const waiting = toDeliberate(r);
    if (waiting) return { kind: "deliberate", round: labelled(waiting) };
  }
  return null;
}

/**
 * How far a sub-activity's (or a part's) judging has got: scores in from every judge for every candidate in it.
 * A sub-activity with parts counts all of its parts.
 */
export function roundProgress(board: Board, round: Round): { submitted: number; possible: number; complete: boolean; blockedBy: Round | null } {
  const parts = partsOf(board.rounds, round.id);
  if (parts.length) {
    const each = parts.map((p) => roundProgress(board, p));
    const submitted = each.reduce((n, p) => n + p.submitted, 0);
    const possible = each.reduce((n, p) => n + p.possible, 0);
    return { submitted, possible, complete: each.every((p) => p.complete), blockedBy: each[0].blockedBy };
  }
  const { entries, blockedBy } = roundPool(board, round.id);
  const judgeIds = new Set(judgesFor(board, round).map((j) => j.id));
  // A withdrawn candidate isn't waited for (the scores they had are still on record).
  const entryIds = new Set(entries.filter((e) => !isWithdrawn(e)).map((e) => e.id));
  // Held back or not (see withheldRounds): a mark counts as a score.
  const submitted = scoreMarks(board).filter((s) => s.roundId === round.id && judgeIds.has(s.judgeId) && entryIds.has(s.entryId)).length;
  const possible = judgeIds.size * entryIds.size;
  return { submitted, possible, complete: possible > 0 && submitted === possible, blockedBy };
}

/** A whole pageant's progress: every sub-activity's scores in, out of every judge scoring every candidate in it. */
export function programProgress(board: Board): { submitted: number; possible: number; complete: boolean } {
  let submitted = 0;
  let possible = 0;
  for (const round of judgingOrder(board.rounds)) {
    const p = roundProgress(board, round);
    submitted += p.submitted;
    // A sub-activity after an unconfirmed cut will judge at most the cut's size.
    const panel = judgesFor(board, round).length;
    possible += p.blockedBy ? Math.min(p.blockedBy.cutSize ?? 0, p.possible / Math.max(1, panel)) * panel : p.possible;
  }
  return { submitted, possible, complete: possible > 0 && submitted === possible };
}

/** Every preliminary sub-activity (and part) has all its scores in, so pageant proper can start. */
export function preliminaryComplete(board: Board): boolean {
  return judgingOrder(board.rounds)
    .filter((r) => r.segment === "preliminary")
    .every((r) => roundProgress(board, r).complete);
}

/**
 * Why the preliminary can't end yet, or null when it can: every score in it is in (pageant proper's first cut can count
 * it, and its judges won't be back), and its deliberated sub-activities are signed off (their judges won't be back to sign).
 */
export function preliminaryEndGap(board: Board): string | null {
  const open = judgingOrder(board.rounds).find((r) => r.segment === "preliminary" && !roundProgress(board, r).complete);
  if (open) return `${roundLabel(board.rounds, open)} still has scores to come. The preliminary ends once every score in it is in.`;
  const unsigned = awaitingSignoff(board, programOrder(board.rounds).filter((r) => r.segment === "preliminary"));
  if (unsigned.length) return `Sign off the deliberation of ${roundLabel(board.rounds, unsigned[0])} first.`;
  return null;
}

/**
 * Why a sub-activity (or part) can't go on judges' screens because of its segment, or null when it can: only the
 * segment running now is judged (see segmentPhase), the preliminary first, then pageant proper.
 */
export function segmentClosed(activity: Pick<Activity, "sessionState" | "preliminaryEndedAt" | "properStartedAt">, round: Pick<Round, "segment">): string | null {
  const phase = segmentPhase(activity, round.segment);
  if (phase === "live") return null;
  if (round.segment === "preliminary") return phase === "ended" ? "The preliminary has ended." : "The preliminary hasn’t started.";
  if (phase === "ended") return "Pageant proper has ended.";
  return segmentPhase(activity, "preliminary") === "live" ? "Pageant proper starts once the preliminary has ended." : "Pageant proper hasn’t started.";
}

/**
 * How many scores a judge gives in the whole pageant: one per candidate in each sub-activity (or part) on their panel.
 * A sub-activity after an unconfirmed cut counts the cut's size.
 */
export function expectedScores(board: Board, judge: Judge): number {
  return judgingOrder(board.rounds)
    .filter((r) => onPanel(judge, r))
    .reduce((n, r) => {
      const { entries, blockedBy } = roundPool(board, r.id);
      const still = entries.filter((e) => !isWithdrawn(e)).length;
      return n + (blockedBy ? Math.min(blockedBy.cutSize ?? 0, still) : still);
    }, 0);
}

// Cuts and standings ---------------------------------------------------------------------

// Exact fractions ----------------------------------------------------------------------------

/**
 * A standings total is a sum of averages as percentages, weighted by shares like 13.33 of 40: in floating point a total
 * that should round up at the last place can round down, and two candidates on exactly the same total can come out
 * 0.01 apart, one ranked above the other with no tie for the organizer to break. So standings work in exact fractions
 * (n / d, d > 0) and round once, half up, as events do with whole thousandths.
 */
export type Fraction = { n: bigint; d: bigint };
const gcd = (a: bigint, b: bigint): bigint => (b === BigInt(0) ? (a < BigInt(0) ? -a : a) : gcd(b, a % b));
function fraction(n: bigint, d: bigint = BigInt(1)): Fraction {
  const g = gcd(n, d) || BigInt(1);
  return d < BigInt(0) ? { n: -n / g, d: -d / g } : { n: n / g, d: d / g };
}
const ZERO = fraction(BigInt(0));
const plus = (a: Fraction, b: Fraction) => fraction(a.n * b.d + b.n * a.d, a.d * b.d);
const minus = (a: Fraction, b: Fraction) => fraction(a.n * b.d - b.n * a.d, a.d * b.d);
const times = (a: Fraction, b: Fraction) => fraction(a.n * b.n, a.d * b.d);
const over = (a: Fraction, b: Fraction) => fraction(a.n * b.d, a.d * b.n);
/** A stored number (a score, a share, a maximum, a deduction: at most three decimal places), exactly. */
const exact = (value: number) => fraction(BigInt(Math.round(value * 1000)), BigInt(1000));
/** Rounded half up to `places` decimals (standings values are never negative). */
const roundHalfUp = (value: Fraction, places: number) => {
  const scale = BigInt(10) ** BigInt(places);
  return Number((BigInt(2) * value.n * scale + value.d) / (BigInt(2) * value.d)) / 10 ** places;
};
/** For showing a share ("18%"), never for adding up: see `exact` on a weight. */
const approximately = (value: Fraction) => Number((value.n * BigInt(1_000_000)) / value.d) / 1_000_000;

// Cuts and standings ---------------------------------------------------------------------

/** What a sub-activity (or part) counts for in standings, in percent: `weight` to show, `exact` to add up with. */
export type Weight = { round: Round; weight: number; exact: Fraction };

/**
 * What each sub-activity in a cut's basis counts for, in percent, adding up to 100. When the preliminary segment
 * is counted with pageant proper sub-activities, it keeps its share of the overall score and the pageant proper
 * ones share the rest in proportion to their weights. Counted alone, either side makes up the whole 100.
 */
export function basisWeights(rounds: Round[], preliminaryWeight: number, basis: string[]): Weight[] {
  const prelim = basis.includes(PRELIMINARY) ? programOrder(rounds).filter((r) => r.segment === "preliminary") : [];
  const proper = programOrder(rounds).filter((r) => r.segment === "proper" && basis.includes(r.id));
  const prelimShare = prelim.length === 0 ? ZERO : proper.length === 0 ? fraction(BigInt(100)) : exact(preliminaryWeight);
  const properShare = proper.length === 0 ? ZERO : minus(fraction(BigInt(100)), prelimShare);
  return [...shared(prelim, prelimShare), ...shared(proper, properShare)];
}

/** `total` shared among `list` in proportion to their weights. */
function shared(list: Round[], total: Fraction): Weight[] {
  const sum = list.reduce((s, r) => plus(s, exact(r.weight)), ZERO);
  return list.map((round) => {
    const weight = sum.n > BigInt(0) ? over(times(total, exact(round.weight)), sum) : ZERO;
    return { round, weight: approximately(weight), exact: weight };
  });
}

export type StandingRow = {
  entry: Entry;
  /**
   * Points taken off the total for the candidate's deductions, as shown (to the results' decimal places): their points
   * off the preliminary score, counting as much as the preliminary does here (2 points, with the preliminary at 40%,
   * take 0.8 off). 0 for none.
   */
  deducted: number;
  /** They have deductions this total takes off (even ones too small to show at the results' decimal places). */
  hasDeduction: boolean;
  /** The candidate's number in the full running order. */
  number: number;
  /**
   * Per sub-activity in the basis: the candidate's average as a percentage of its maximum, as shown (to the results'
   * decimal places, half up), or null before any score. The total adds up the exact percentages, not these.
   */
  parts: Map<string, number | null>;
  /**
   * Per sub-activity in the basis: what it adds to the total, its exact percentage at its share (87.5% of a 60% part
   * adds 52.5), as shown (rounded half up). An event's results show its parts this way (see partPoints).
   */
  points: Map<string, number | null>;
  /** The weighted total out of 100, rounded half up to the results' decimal places, once every part has a score. */
  total: number | null;
  rank: number | null;
  /** Every judge has scored this candidate in every sub-activity of the basis (or they've withdrawn: not waited for). */
  complete: boolean;
};

/**
 * A candidate's average in a sub-activity as a percentage of its maximum (9.5 of 10 → 95), from the scores in so far.
 * A sub-activity with parts: its parts' percentages weighted by their shares, once each part has a score; `count` is
 * then the fewest judges who have scored any one part.
 */
/** How many of these judges have scored a candidate in a sub-activity (every part of one in parts), values aside. */
function givenCount(round: Round, entryId: string, given: { entryId: string; judgeId: string; roundId?: string | null }[], judgeIds: Set<string>, rounds: Round[]): number {
  const parts = partsOf(rounds, round.id);
  if (parts.length) return Math.min(...parts.map((p) => givenCount(p, entryId, given, judgeIds, rounds)));
  return given.filter((s) => s.roundId === round.id && s.entryId === entryId && judgeIds.has(s.judgeId)).length;
}

function percentOf(round: Round, entryId: string, scores: Score[], judgeIds: Set<string>, rounds: Round[]): { percent: Fraction | null; count: number } {
  const parts = partsOf(rounds, round.id);
  if (parts.length) {
    const each = parts.map((p) => ({ weight: exact(p.weight), ...percentOf(p, entryId, scores, judgeIds, rounds) }));
    const total = each.reduce((n, p) => plus(n, p.weight), ZERO);
    const count = Math.min(...each.map((p) => p.count));
    if (total.n <= BigInt(0) || each.some((p) => p.percent === null)) return { percent: null, count };
    return { percent: over(each.reduce((n, p) => plus(n, times(p.weight, p.percent!)), ZERO), total), count };
  }
  let thousandths = BigInt(0);
  let count = 0;
  for (const s of scores) {
    if (s.roundId !== round.id || s.entryId !== entryId || !judgeIds.has(s.judgeId)) continue;
    thousandths += BigInt(Math.round(s.value * 1000));
    count++;
  }
  // A maximum of 0 can't be saved (the setup refuses it); from anywhere else it gives no percentage, not a division by 0.
  const max = BigInt(Math.round(round.max * 1000));
  return { percent: count && max > BigInt(0) ? fraction(BigInt(100) * thousandths, BigInt(count) * max) : null, count };
}

/**
 * Candidates ranked by a basis of sub-activities, best first. Each candidate's total is the weighted sum of their
 * averages as percentages, rounded to the results' decimal places; equal totals share a rank. Candidates without a
 * score in every part go last, unranked, in running order.
 */
export function standings(board: Board, entries: Entry[], basis: string[]): { weights: Weight[]; rows: StandingRow[]; complete: boolean } {
  const weights = basisWeights(board.rounds, board.activity.preliminaryWeight, basis);
  // Deductions come off the preliminary score, so they count for as much as the preliminary does here: all of it
  // on the preliminary's own standings, its share in a cut that counts it with pageant proper, nothing in one that doesn't.
  const prelimShare = weights.filter((w) => w.round.segment === "preliminary").reduce((n, w) => plus(n, w.exact), ZERO);
  const deduct = new Map([...deductionTotals(board.deductions)].map(([id, points]) => [id, over(times(exact(points), prelimShare), fraction(BigInt(100)))]));
  return standingsBy(board, entries, weights, deduct);
}

/**
 * A candidate's scores by judge, for each segment a basis counts (the LED wall's standings): each of the segment's judges'
 * percentage over its sub-activities in the basis, weighted as the basis weighs them, and the segment's average, which is
 * what the total counts (the judges' mean, exactly, before rounding). Null for a judge yet to score one of them, or an
 * average before each has a score. Before deductions; rounded half up to the results' decimal places.
 */
export function segmentScores(board: Board, entryId: string, weights: Weight[]): { segment: Round["segment"]; judges: Map<string, number | null>; average: number | null }[] {
  return (["preliminary", "proper"] as const).flatMap((segment) => {
    const counted = weights.filter((w) => w.round.segment === segment);
    if (counted.length === 0) return [];
    const whole = counted.reduce((n, w) => plus(n, w.exact), ZERO);
    const judges = judgesFor(board, { segment });
    const average = (judgeIds: Set<string>) => {
      let sum = ZERO;
      for (const w of counted) {
        const { percent } = percentOf(w.round, entryId, board.scores, judgeIds, board.rounds);
        if (percent === null) return null;
        sum = plus(sum, times(w.exact, percent));
      }
      return whole.n > BigInt(0) ? roundHalfUp(over(sum, whole), board.activity.resultDecimals) : null;
    };
    return [{ segment, judges: new Map(judges.map((j) => [j.id, average(new Set([j.id]))])), average: average(new Set(judges.map((j) => j.id))) }];
  });
}

/** Each candidate's deductions added up, in points off their preliminary score. */
export function deductionTotals(deductions: Deduction[] | undefined): Map<string, number> {
  const totals = new Map<string, number>();
  for (const d of deductions ?? []) totals.set(d.entryId, Math.round(((totals.get(d.entryId) ?? 0) + d.points) * 100) / 100);
  return totals;
}

/**
 * Whether deductions can still be added or taken back: the pageant has them, and pageant proper, whose cuts can count
 * the preliminary score they come off, hasn't started. That leaves the break after the preliminary, when they're tallied.
 * An event's, until judging ends (see the lock table's deductions).
 */
export function deductionsOpen(board: Board): boolean {
  if (board.activity.kind === "event") return board.activity.deductionTypes !== null && editable(board.activity, "deductions");
  return board.activity.violations !== null && segmentPhase(board.activity, "proper") === "setup";
}

/** A sub-activity, or one part, counted alone: all of the 100 (its parts weighed as it weighs them). */
export const aloneWeights = (round: Round): Weight[] => shared([round], fraction(BigInt(100)));

/** A sub-activity's parts as weights adding up to 100, for its own standings sheet. */
export function partWeights(rounds: Round[], round: Round): Weight[] {
  return shared(partsOf(rounds, round.id), fraction(BigInt(100)));
}

/**
 * Candidates ranked by sub-activities (or parts) with the given weights, in percent. See standings. `deduct`: points
 * to take off each candidate's total (by entry id); a total never goes below 0. Withdrawn candidates come last, with no
 * total, and aren't waited for. `complete`: every candidate still in has every score, and the basis counts something.
 */
export function standingsBy(
  board: Board,
  entries: Entry[],
  weights: Weight[],
  deduct: Map<string, Fraction> = new Map(),
): { weights: Weight[]; rows: StandingRow[]; complete: boolean } {
  // Each sub-activity counts its own panel's judges: the preliminary can have its own set.
  const panels = new Map(weights.map(({ round }) => [round.id, new Set(judgesFor(board, round).map((j) => j.id))]));
  const places = board.activity.resultDecimals;
  const hundred = fraction(BigInt(100));

  const rows: StandingRow[] = entries.map((entry, i) => {
    const parts = new Map<string, number | null>();
    const points = new Map<string, number | null>();
    const withdrawn = isWithdrawn(entry);
    let sum = ZERO;
    let scored = true;
    let complete = true;
    for (const { round, exact: weight } of weights) {
      const judgeIds = panels.get(round.id)!;
      const { percent } = percentOf(round, entry.id, board.scores, judgeIds, board.rounds);
      parts.set(round.id, percent === null ? null : roundHalfUp(percent, places));
      const share = percent === null ? null : over(times(weight, percent), hundred);
      points.set(round.id, share === null ? null : roundHalfUp(share, places));
      if (share === null) scored = false;
      else sum = plus(sum, share);
      // Held back or not (see withheldRounds): every judge has given theirs.
      if (judgeIds.size === 0 || givenCount(round, entry.id, scoreMarks(board), judgeIds, board.rounds) < judgeIds.size) complete = false;
    }
    const off = deduct.get(entry.id) ?? ZERO;
    const left = minus(sum, off);
    const total = scored && weights.length && !withdrawn ? roundHalfUp(left.n < BigInt(0) ? ZERO : left, places) : null;
    return {
      entry,
      deducted: roundHalfUp(off, places),
      hasDeduction: off.n > BigInt(0),
      number: entry.number ?? i + 1,
      parts,
      points,
      total,
      rank: null,
      complete: complete || withdrawn,
    };
  });

  rows.sort((a, b) => {
    if (isWithdrawn(a.entry) !== isWithdrawn(b.entry)) return isWithdrawn(a.entry) ? 1 : -1;
    if (a.total === null || b.total === null) return a.total === b.total ? a.number - b.number : a.total === null ? 1 : -1;
    return b.total - a.total || a.number - b.number;
  });
  rows.forEach((row, i) => {
    if (row.total === null) return;
    const prev = rows[i - 1];
    row.rank = prev && prev.total === row.total ? prev.rank : i + 1;
  });
  // A basis that counts nothing ranks nobody, so it's never complete (the setup refuses one; this holds for any other way in).
  const complete = weights.length > 0 && rows.some((r) => !isWithdrawn(r.entry)) && rows.every((r) => r.complete);
  return { weights, rows, complete };
}

/** A final placement's title: the winner, then the runners-up in order ("1st Runner-up", "2nd Runner-up", …). */
export function placeTitle(place: number): string {
  return place === 1 ? "Winner" : `${ordinal(place - 1)} Runner-up`;
}

/** A final placing as a tie for it is said: "tied for the win", "tied for 1st Runner-up". */
export const placing = (place: number): string => (place === 1 ? "the win" : placeTitle(place));

/** The last cut of the pageant: its order is the final placement (winner first). */
export function finalCutRound(rounds: Round[]): Round | null {
  return programOrder(rounds)
    .reverse()
    .find((r) => r.cutSize !== null) ?? null;
}

/**
 * Tied candidates the chair of the board of judges orders before a cut can be confirmed. `places`: how many of them
 * the chair picks, in order. On the cut line only `places` of the group go through; in the final cut a tie inside the
 * top places decides who places higher, so the chair orders all of it.
 */
export type TieGroup = { rows: StandingRow[]; places: number; onTheLine: boolean };

export type CutPlan = {
  round: Round;
  /** How many go through: the cut's size, or everyone when fewer are left. */
  size: number;
  final: boolean;
  weights: Weight[];
  rows: StandingRow[];
  /** Every score in the basis is in for every candidate in the cut, and every deliberated one is signed off. */
  ready: boolean;
  /** Sub-activities (or parts) in the basis whose deliberation isn't signed off yet. */
  awaiting: Round[];
  ties: TieGroup[];
};

/** A cut, ranked from the candidates judged in its sub-activity, with the ties the chair has to break. */
export function cutPlan(board: Board, round: Round): CutPlan {
  const pool = roundPool(board, round.id).entries;
  const { weights, rows, complete } = standings(board, pool, round.cutBasis);
  // A withdrawn candidate can't go through: the cut takes the next best instead.
  const size = Math.min(round.cutSize ?? 0, pool.filter((e) => !isWithdrawn(e)).length);
  const final = finalCutRound(board.rounds)?.id === round.id;

  const ties: TieGroup[] = [];
  for (let i = 0; i < rows.length; ) {
    const rank = rows[i].rank;
    let j = i + 1;
    while (j < rows.length && rank !== null && rows[j].rank === rank) j++;
    const group = rows.slice(i, j);
    const first = i + 1;
    const last = j;
    if (group.length > 1 && rank !== null && first <= size) {
      if (last > size) ties.push({ rows: group, places: size - i, onTheLine: true });
      else if (final) ties.push({ rows: group, places: group.length, onTheLine: false });
    }
    i = j;
  }
  const awaiting = awaitingSignoff(board, weights.map((w) => w.round));
  return { round, size, final, weights, rows, ready: complete && awaiting.length === 0, awaiting, ties };
}

/**
 * Who goes through a cut, best first, with the chair's picks for each tie: one list per tie group, in the group's
 * order, naming exactly `places` of its candidates. An error when the picks don't fit the plan.
 */
export function cutResult(plan: CutPlan, picks: string[][]): { ok: true; entryIds: string[] } | { ok: false; error: string } {
  if (plan.awaiting.length) return { ok: false, error: `Sign off the deliberation of ${plan.awaiting.map((r) => r.name).join(", ")} first: the cut counts it.` };
  if (!plan.ready) return { ok: false, error: "Every judge has to score every candidate in this cut first." };
  if (picks.length !== plan.ties.length) return { ok: false, error: "Break the ties first." };
  const order: string[] = [];
  for (let i = 0; i < plan.rows.length && order.length < plan.size; ) {
    const groupIndex = plan.ties.findIndex((t) => t.rows[0].entry.id === plan.rows[i].entry.id);
    if (groupIndex < 0) {
      order.push(plan.rows[i].entry.id);
      i++;
      continue;
    }
    const group = plan.ties[groupIndex];
    const chosen = picks[groupIndex];
    const ids = new Set(group.rows.map((r) => r.entry.id));
    if (chosen.length !== group.places || new Set(chosen).size !== chosen.length || chosen.some((id) => !ids.has(id))) {
      return {
        ok: false,
        // In the final cut the order of those who place is their placement, on the line too.
        error: !group.onTheLine
          ? `Put the ${group.rows.length} tied candidates in order.`
          : plan.final
            ? `Choose the ${group.places} of the ${group.rows.length} tied candidates who place, in the order they place.`
            : `Choose ${group.places} of the ${group.rows.length} tied candidates to go through.`,
      };
    }
    order.push(...chosen);
    i += group.rows.length;
  }
  return { ok: true, entryIds: order.slice(0, plan.size) };
}

/**
 * The chair's picks for a cut's ties, in the plan's order, when they've broken every one of them as it stands: the same
 * candidates tied, and `places` of them picked. Null otherwise, also when the ties changed since (a corrected score),
 * so the chair is asked again, and on a database that can't keep them (undefined, before migration 048).
 */
export function chairPicks(plan: Pick<CutPlan, "ties">, cutTies: readonly CutTie[] | null | undefined): string[][] | null {
  if (!plan.ties.length) return [];
  const picks = plan.ties.map((tie) => cutTies?.find((t) => t.key === tieKey(tie.rows.map((r) => r.entry.id)))?.picks);
  return picks.every((p, i) => p?.length === plan.ties[i].places) ? (picks as string[][]) : null;
}

/**
 * The chair's picks for one tie after a tap on a candidate: a chosen one is taken off; with one place, another tap moves
 * it there; with more, a tap fills the next place, and when that leaves one place and one candidate, the candidate takes
 * it (the last place is forced). Only on a tap that adds, so taking one off to reorder doesn't put it straight back.
 * Null when every place is filled and the tap can't go anywhere.
 */
export function tapPick(tie: { places: number; candidates: { id: string }[] }, picked: readonly string[], id: string): string[] | null {
  if (picked.includes(id)) return picked.filter((x) => x !== id);
  if (tie.places === 1) return [id];
  if (picked.length >= tie.places) return null;
  const next = [...picked, id];
  const left = tie.candidates.filter((c) => !next.includes(c.id));
  return tie.places - next.length === 1 && left.length === 1 ? [...next, left[0].id] : next;
}

/** A place as it's said once taken: "the Winner", "1st Runner-up". */
function standing(place: number): string {
  return place === 1 ? "the Winner" : placeTitle(place);
}

/**
 * What a tap did to a final-cut tie's places, for the line under it: the place it took, or that it was taken off, the
 * last place it filled on its own, and anyone it moved up. A place can change on a candidate the chair didn't tap, so
 * that's said, not left to be noticed.
 */
export function placeChange(tie: { place: number }, before: readonly string[], after: readonly string[], name: (id: string) => string, tapped: string): string {
  const title = (id: string) => placeTitle(tie.place + after.indexOf(id));
  const said = [after.includes(tapped) ? `${name(tapped)} is ${standing(tie.place + after.indexOf(tapped))}.` : `${name(tapped)} is taken off.`];
  for (const id of after.filter((x) => x !== tapped && !before.includes(x))) said.push(`${name(id)} takes the last place, ${title(id)}.`);
  const up = after.filter((x) => before.includes(x) && before.indexOf(x) > after.indexOf(x));
  if (up.length === 1) said.push(`${name(up[0])} moves up to ${title(up[0])}.`);
  else if (up.length > 1) said.push(`${listNames(up.map((id) => ({ name: name(id) })))} move up a place.`);
  return said.join(" ");
}

/** Two places traded, as said under the tie: "No. 2 Bea Santos is now the Winner, and No. 1 Ayla Mendoza 1st Runner-up." */
export function placesSwapped(tie: { place: number }, after: readonly string[], name: (id: string) => string): string {
  return `${name(after[0])} is now ${standing(tie.place)}, and ${name(after[1])} ${placeTitle(tie.place + 1)}.`;
}

/** The chair of the board of judges who breaks a cut's ties: the one on its board (pageant proper's). */
export const cutChair = (board: Pick<Board, "judges">, round: Round): Judge | null => board.judges.find((j) => j.isChair && onPanel(j, round)) ?? null;

// Scoring timer -------------------------------------------------------------------------

/** A score submitted just as time ran out still counts, if it arrives within this margin: for the network, and a resend. */
export const SUBMIT_GRACE_MS = 7_000;

/** The warning (yellow) starts this many seconds before scoring closes: the last 10, or the last third of a short timer. */
export function warningSeconds(timerSeconds: number): number {
  return Math.max(3, Math.min(10, Math.ceil(timerSeconds / 3)));
}

/**
 * The timer's state at `now`. open (green): judges can score. closing (yellow): they can still score, but time is
 * nearly up. closed (red): no more scores until the organizer reopens it.
 */
export function timerPhase(closesAt: string, now: number, timerSeconds: number): { phase: "open" | "closing" | "closed"; secondsLeft: number } {
  const msLeft = new Date(closesAt).getTime() - now;
  const secondsLeft = Math.max(0, Math.ceil(msLeft / 1000));
  if (msLeft <= 0) return { phase: "closed", secondsLeft: 0 };
  return { phase: secondsLeft <= warningSeconds(timerSeconds) ? "closing" : "open", secondsLeft };
}

/** "1:05", "0:09". */
export function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
