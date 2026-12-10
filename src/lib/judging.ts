import { editable, segmentPhase } from "./lifecycle";
import { listNames } from "./names";
import { isWithdrawn } from "./scoring";
import { roundAtOwnPace, roundDeliberating, roundPool, SUBMIT_GRACE_MS } from "./pageant";
import type { Activity, Board, Entry, Judge, JudgeDevice, Round } from "./types";

/**
 * What a judge's screen shows. The organizer drives judging: judges never pick entries themselves.
 * not-started / ended: no keypad. waiting: live, but no entry shown yet. scoring: the current entry,
 * not yet scored. scored: they've submitted the current entry and wait for the organizer's next one.
 * deliberation: every entry is scored; they review their scores and sign.
 */
export type JudgeView =
  | { kind: "not-started" }
  | { kind: "ended" }
  | { kind: "deliberation" }
  | { kind: "waiting" }
  | { kind: "scoring"; entry: Entry; number: number }
  | { kind: "scored"; entry: Entry; number: number; value: number };

export function judgeView(activity: Pick<Activity, "sessionState" | "currentEntryId">, entries: Entry[], myScores: Map<string, number>): JudgeView {
  if (activity.sessionState === "draft") return { kind: "not-started" };
  if (activity.sessionState === "ended") return { kind: "ended" };
  if (activity.sessionState === "deliberation") return { kind: "deliberation" };
  const index = entries.findIndex((e) => e.id === activity.currentEntryId);
  if (index < 0) return { kind: "waiting" };
  const entry = entries[index];
  const value = myScores.get(entry.id);
  const number = entry.number ?? index + 1;
  return value === undefined ? { kind: "scoring", entry, number } : { kind: "scored", entry, number, value };
}

/**
 * Whether judges score at their own pace: an event without live scoring whose organizer chose it, or a pageant board
 * narrowed to a sub-activity that is judged so (see showingBoard and roundAtOwnPace; a pageant's own row never is).
 * Each judge then scores the entries in any order, without waiting for the next one to be shown; an event's chair still
 * starts the deliberation, a sub-activity's organizer does.
 */
export const atOwnPace = (activity: Pick<Activity, "liveScoring" | "independentScoring">) => !activity.liveScoring && activity.independentScoring;

/**
 * The panel of judges can't change once judging has started, and stays that way after the scores are reset (the
 * session is back to not started, but it started once): the judges who scored are the ones who score again. See the
 * lock table in lifecycle.ts.
 */
export const judgesLocked = (activity: Pick<Activity, "sessionState" | "sessionStartedAt">) => !editable(activity, "judges");

/** Only the organizer moves an event with live scoring between entries: its chair can't, from their screen. */
export const chairMovesEntries = (activity: Pick<Activity, "kind" | "liveScoring">) => !(activity.kind === "event" && activity.liveScoring);

/** How long after judges are moved on that a score for the entry they left still counts: time for it to arrive, resends included. */
export const LATE_SCORE_MS = 15_000;

/**
 * Whether a judge's score for this entry is accepted now: the entry on screen, or the one judges were moved on from in
 * the last LATE_SCORE_MS: one confirmed just before the organizer (or the chair) moved on, still on its way, counts. In
 * a pageant the caller checks the score is for the sub-activity it was given in (see submitScore): the candidate moved
 * on from may have been in the one before.
 */
export function scoreWindowOpen(
  activity: Pick<Activity, "currentEntryId" | "previousEntryId" | "entryShownAt" | "liveScoring" | "independentScoring">,
  entryId: string,
  now: number,
): boolean {
  // At their own pace, any of the activity's entries (the caller has checked it's one).
  if (activity.currentEntryId === entryId || atOwnPace(activity)) return true;
  if (activity.previousEntryId !== entryId || !activity.entryShownAt) return false;
  const movedOn = Date.parse(activity.entryShownAt);
  return Number.isFinite(movedOn) && now - movedOn <= LATE_SCORE_MS;
}

/**
 * Whether a score for the entry judges were moved on from comes after that entry's own scoring had closed (its timer,
 * and the few seconds a score can take to arrive): turned away, as it would have been before the move. The timer on
 * screen since is the next entry's. Never when no timer ran, or on a database without migration 049.
 */
export function lateAfterTimer(activity: Pick<Activity, "currentEntryId" | "previousEntryId" | "previousClosesAt">, entryId: string, now: number): boolean {
  if (activity.currentEntryId === entryId || activity.previousEntryId !== entryId || !activity.previousClosesAt) return false;
  return now > Date.parse(activity.previousClosesAt) + SUBMIT_GRACE_MS;
}

/**
 * The sub-activity (or part) a judge's pageant score goes in: the one it was given in, as their screen sends it
 * (`sentRoundId`), or why it's turned away. In the one on screen, the candidate on screen; at its own pace, any candidate
 * (the caller checks the pool). A score confirmed just before the organizer moved on, to the next candidate or to another
 * sub-activity, still counts for the candidate moved on from (see scoreWindowOpen), in the sub-activity it was given in,
 * never the one judges were moved to. A screen that doesn't send it: only the candidate on screen. A sub-activity judged
 * candidate by candidate is on screen with each of its parts, so a judge scores the candidate shown in any of them.
 */
export function pageantScoreRound(
  activity: Pick<Activity, "currentRoundId" | "currentEntryId" | "previousEntryId" | "previousRoundId" | "entryShownAt" | "liveScoring" | "independentScoring">,
  rounds: Round[],
  sentRoundId: string | null | undefined,
  entryId: string,
  now: number,
): { round: Round; onScreen: boolean } | { error: string } {
  const round = rounds.find((r) => r.id === (sentRoundId ?? activity.currentRoundId));
  if (!round) return { error: "Judging isn't open right now. Wait for the organizer." };
  // A sub-activity with parts is scored in its parts: one judged candidate by candidate is on screens as a whole, and
  // its judges' screens send the part.
  if (rounds.some((r) => r.parentId === round.id)) return { error: "Your screen is out of date. Reload it and score again." };
  // Candidate by candidate, any of its parts is on screen with it.
  const onScreen = round.id === activity.currentRoundId || (round.parentId !== null && round.parentId === activity.currentRoundId);
  // Its judges are reviewing their scores: every one of them is in.
  if (round.deliberationStartedAt) return { error: `The judges are deliberating ${round.name}, so its scores are in.` };
  if (roundAtOwnPace(round)) return { round, onScreen };
  const movedOn = { error: "The organizer has moved to another candidate. Score the one on your screen." };
  if (!sentRoundId) return activity.currentEntryId === entryId ? { round, onScreen } : movedOn;
  // The candidate on screen is the sub-activity on screen's.
  if (onScreen && activity.currentEntryId === entryId) return { round, onScreen };
  // The one moved on from, only in the sub-activity it was shown in (or a part of it). Before migration 049, which
  // records it, any.
  const shownIn = activity.previousRoundId;
  if (shownIn !== undefined && round.id !== shownIn && round.parentId !== shownIn) return movedOn;
  return scoreWindowOpen({ ...activity, currentEntryId: null }, entryId, now) ? { round, onScreen } : movedOn;
}

/**
 * A change to a pageant's activity row, held to what was on judges' screens when it was decided: the sub-activity and
 * the candidate. If the chair or another desk moved judges on meanwhile, it changes nothing (count 0).
 */
export function asShown<Q extends { eq: (column: string, value: string) => Q; is: (column: string, value: null) => Q }>(
  query: Q,
  activity: Pick<Activity, "currentRoundId" | "currentEntryId">,
): Q {
  const round = activity.currentRoundId ? query.eq("current_round_id", activity.currentRoundId) : query.is("current_round_id", null);
  return activity.currentEntryId ? round.eq("current_entry_id", activity.currentEntryId) : round.is("current_entry_id", null);
}

/**
 * Where the running order stands: the entry on judges' screens, and the ones before and after it that can still be
 * judged (a withdrawn entry is passed over).
 */
export function entryNeighbors(entries: Entry[], currentEntryId: string | null) {
  const index = entries.findIndex((e) => e.id === currentEntryId);
  const still = (e: Entry) => !isWithdrawn(e);
  return {
    index,
    entry: index >= 0 ? entries[index] : null,
    previous: entries.slice(0, Math.max(index, 0)).reverse().find(still) ?? null,
    // Nothing on screen yet: the first entry is next.
    next: entries.slice(index + 1).find(still) ?? null,
  };
}

/**
 * Database columns for showing judges an entry. The LED wall follows to the same entry. Sending judges back to
 * waiting (null) leaves the LED wall as it is.
 */
export function showEntryColumns(entryId: string | null): Record<string, string | null> {
  return entryId ? { current_entry_id: entryId, led_entry_id: entryId } : { current_entry_id: null };
}

/**
 * An event's scoring timer, in seconds, where it runs: judged an entry at a time, with simple or criteria scoring (not at
 * judges' own pace, where nothing is shown in turn). Null otherwise, or with none set. A pageant's are its sub-activities'.
 */
export const eventTimer = (activity: Pick<Activity, "kind" | "liveScoring" | "independentScoring" | "timerSeconds">) =>
  activity.kind === "event" && !atOwnPace(activity) ? activity.timerSeconds : null;

/**
 * Database columns for showing judges an entry (null: have them wait), or why it can't be shown. In a pageant only
 * a candidate in the sub-activity being judged can be shown, and showing one starts that sub-activity's timer; in an
 * event with a timer (see eventTimer), showing an entry starts it.
 */
export function showColumns(board: Board, entryId: string | null, now: number): { columns: Record<string, string | null> } | { error: string } {
  const withdrawn = entryId ? board.entries.find((e) => e.id === entryId && isWithdrawn(e)) : undefined;
  if (withdrawn) return { error: `${withdrawn.name} has withdrawn, so they can't be judged.` };
  // An event judged as a whole; one judged in parts shows the entry in the part on screen, as a pageant does.
  if (board.rounds.length === 0) {
    const seconds = eventTimer(board.activity);
    // Only an event with a timer writes it, so the rest show entries as they always have.
    return { columns: seconds ? { ...showEntryColumns(entryId), scoring_closes_at: entryId ? new Date(now + seconds * 1000).toISOString() : null } : showEntryColumns(entryId) };
  }
  const round = board.rounds.find((r) => r.id === board.activity.currentRoundId);
  if (!round) return { error: "Choose the sub-activity to judge first." };
  // Its judges are reviewing their scores: nothing is shown to score until it's signed off.
  if (roundDeliberating(round)) return { error: `The judges are deliberating ${round.name}, so no candidate is shown until it's signed off.` };
  // At their own pace each judge picks the candidates: none is shown (having them wait is still fine).
  if (entryId && roundAtOwnPace(round)) return { error: `Judges score ${round.name} at their own pace, so no candidate is shown.` };
  if (entryId && !roundPool(board, round.id).entries.some((e) => e.id === entryId)) {
    return { error: `That candidate isn't in ${round.name}.` };
  }
  const closesAt = entryId && round.timerSeconds ? new Date(now + round.timerSeconds * 1000).toISOString() : null;
  return { columns: { ...showEntryColumns(entryId), scoring_closes_at: closesAt } };
}

/** What a start opens judges' screens for: an event's session, a pageant's preliminary, or pageant proper. */
export type StartOf = "session" | "preliminary" | "proper";

/**
 * The judges a start opens screens for: an event's every judge, or a pageant segment's board (the preliminary's leaves
 * out judges of pageant proper only, pageant proper's those of the preliminary only).
 */
export function startBoard<J extends Pick<Judge, "panel">>(judges: J[], what: StartOf): J[] {
  if (what === "session") return judges;
  return judges.filter((j) => j.panel !== (what === "preliminary" ? "proper" : "preliminary"));
}

/** Which of these judges haven't signed in: no approved device. */
export function notSignedIn<J extends Pick<Judge, "id">>(judges: J[], devices: Pick<JudgeDevice, "judgeId" | "status">[]): J[] {
  return judges.filter((j) => !devices.some((d) => d.judgeId === j.id && d.status === "approved"));
}

/**
 * Why a start can't happen yet: every judge it opens screens for signs in first (see startBoard). Null once they all
 * have. Said by the desk under its start, and by the server if one's asked for anyway.
 */
export function signInGap(judges: Pick<Judge, "id" | "name" | "panel">[], devices: Pick<JudgeDevice, "judgeId" | "status">[], what: StartOf): string | null {
  const waiting = notSignedIn(startBoard(judges, what), devices);
  if (!waiting.length) return null;
  const start = what === "session" ? "the session starts" : what === "preliminary" ? "the preliminary starts" : "pageant proper starts";
  return `Every judge signs in before ${start}. Still to sign in: ${listNames(waiting)}.`;
}

/**
 * What can start now that every judge it opens screens for has an approved device: an event's session, a pageant's
 * preliminary, or pageant proper in the break between the segments (see startBoard). Null otherwise. `count`: how many
 * judges that is. Said on the activity's other tabs, with a button to the Session tab (see JudgesIn).
 */
export function startReady(
  activity: Pick<Activity, "kind" | "sessionState" | "preliminaryEndedAt" | "properStartedAt">,
  judges: Pick<Judge, "id" | "panel">[],
  devices: Pick<JudgeDevice, "judgeId" | "status">[],
): { what: StartOf; count: number } | null {
  const ready = (what: StartOf) => {
    const board = startBoard(judges, what);
    return board.length > 0 && notSignedIn(board, devices).length === 0 ? { what, count: board.length } : null;
  };
  if (activity.kind !== "pageant") return activity.sessionState === "draft" ? ready("session") : null;
  if (activity.sessionState === "draft") return ready("preliminary");
  if (segmentPhase(activity, "preliminary") === "ended" && segmentPhase(activity, "proper") === "setup") {
    return ready("proper");
  }
  return null;
}
