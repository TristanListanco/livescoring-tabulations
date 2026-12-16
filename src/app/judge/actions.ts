"use server";

import { BOT_REFUSED, signInByBot } from "@/lib/bot-check";
import { changed } from "@/lib/live-cache";
import { redirect } from "next/navigation";
import { applyOwnCorrection, settleCorrection } from "@/lib/correction-settle";
import { cleanReason, correctionVoters } from "@/lib/corrections";
import { getActivity, getAdminBoard, getBoard, getCorrections, getJudgeContext, getJudgeSeat, getRoundSignatures, getRounds, getSignatures, withBreakdowns } from "@/lib/data";
import { awardTies } from "@/lib/awards";
import { cleanSignature } from "@/lib/deliberation";
import { combinedBoard } from "@/lib/event-parts";
import { beginDeliberation, DELIBERATION_HINT } from "@/lib/deliberation-server";
import { isUuid } from "@/lib/codes";
import { askedJustNow, judgeForCode, signInJudgeDevice, touchJudge } from "@/lib/devices";
import { asShown, atOwnPace, chairMovesEntries, eventTimer, lateAfterTimer, pageantScoreRound, scoreWindowOpen, showColumns } from "@/lib/judging";
import { byCandidate, cutChair, cutPlan, cutResult, onPanel, roundAtOwnPace, roundPool, segmentClosed, showingBoard, stillToScore, SUBMIT_GRACE_MS, unitOf, withRoundRules } from "@/lib/pageant";
import { cleanNote } from "@/lib/notes";
import { eventDeductions, formatScore, isWithdrawn, parseBreakdown, parseScore, rankEntries } from "@/lib/scoring";
import { listNames } from "@/lib/names";
import { ordinal, tieBrokenBy, tieKey, tieStep, tiesIn, unbrokenTies, type BrokenTie } from "@/lib/ties";
import { endJudgeSession, judgeSession } from "@/lib/session";
import { TOO_MANY } from "@/lib/sign-in-limits";
import { db } from "@/lib/supabase/server";
import type { ActionResult, Activity, Judge } from "@/lib/types";
import { traced } from "@/lib/observe";
import { log } from "@/lib/log";

export type CodeState = { error?: string; code?: string };

const NOT_APPROVED = "This device isn’t approved. Ask the organizer.";
/** How many corrections a judge can ask for on one score, taken back or not: plenty for honest second thoughts. */
const MAX_CORRECTIONS_PER_SCORE = 10;

/**
 * The signed-in judge on their approved device, with their activity: what every judge action checks first, read in
 * one trip to the database (see getJudgeSeat), since judges across every activity running at once pay for each trip
 * on every tap. Or why not, as the action's result.
 */
async function seat(notApproved = NOT_APPROVED): Promise<{ judge: Judge; activity: Activity; activityId: string } | { ok: false; error: string }> {
  const session = await judgeSession();
  const found = session ? await getJudgeSeat(session.judgeId, session.deviceId) : null;
  if (!session || !found) return { ok: false, error: "Your session has ended. Enter your code again." };
  const { judge, activity, device } = found;
  if (!device || device.judgeId !== judge.id || device.status !== "approved") return { ok: false, error: notApproved };
  return { judge, activity, activityId: activity.id };
}

export const enterCode = traced("enterCode", async function enterCode(_prev: CodeState, formData: FormData): Promise<CodeState> {
  const code = String(formData.get("code") ?? "").slice(0, 32);
  if (await signInByBot("judge")) return { error: BOT_REFUSED, code };
  const judgeId = await judgeForCode(code);
  if (judgeId === TOO_MANY) return { error: TOO_MANY, code };
  if (!judgeId) return { error: "That code doesn’t match any judge. Check it with the organizer.", code };
  const failed = await signInJudgeDevice(judgeId);
  if (failed) return { error: failed.error, code };
  redirect("/judge/score");
});

/**
 * A judge on this device, signed in and not signed out by the organizer: approved or still waiting for approval. Calling
 * for help needs no more than that, since a judge waiting to be approved is often the one who needs it.
 */
async function signedInJudge(): Promise<{ judgeId: string; activityId: string } | null> {
  const session = await judgeSession();
  const found = session ? await getJudgeSeat(session.judgeId, session.deviceId) : null;
  if (!session || !found?.device || found.device.judgeId !== found.judge.id || found.device.status === "revoked") return null;
  return { judgeId: found.judge.id, activityId: found.activity.id };
}

const NEEDS_HELP_UPDATE = "Asking for help needs a database update. Wave to the organizer instead.";
/** The least time between a judge's calls for help. */
const ASSIST_GAP_MS = 5_000;

/**
 * Assist me: the organizer is alerted wherever they are in the admin panel (see AssistanceAlerts), and comes over. Asking
 * again while a call is waiting is the same call.
 */
export const requestAssistance = traced("requestAssistance", async function requestAssistance(): Promise<ActionResult> {
  const judge = await signedInJudge();
  if (!judge) return { ok: false, error: "Your session has ended. Enter your code again." };
  // A call already waiting is this one. Otherwise a few seconds between calls: asking and taking it back over and over
  // would keep every screen reloading.
  const { data: last } = await db()
    .from("assistance_requests")
    .select("created_at, answered_at, cancelled_at")
    .eq("judge_id", judge.judgeId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const call = last as { created_at: string; answered_at: string | null; cancelled_at: string | null } | null;
  if (call && !call.answered_at && !call.cancelled_at) return { ok: true };
  if (call && Date.now() - Date.parse(call.created_at) < ASSIST_GAP_MS) return { ok: false, error: "You’ve just called. Wait a few seconds, then try again." };
  const { error } = await db().from("assistance_requests").insert({ activity_id: judge.activityId, judge_id: judge.judgeId });
  // One waiting call per judge (assistance_one_open_idx): this one's already in.
  if (error && error.code !== "23505") {
    if (/assistance_requests/.test(error.message)) return { ok: false, error: NEEDS_HELP_UPDATE };
    log("error", "assistance_not_sent", { code: error.code, error: error.message });
    return { ok: false, error: "Your call didn’t go through. Check your connection, or wave to the organizer." };
  }
  changed();
  return { ok: true };
});

/** The judge no longer needs the organizer: their waiting call is taken back. */
export const cancelAssistance = traced("cancelAssistance", async function cancelAssistance(): Promise<ActionResult> {
  const judge = await signedInJudge();
  if (!judge) return { ok: false, error: "Your session has ended. Enter your code again." };
  const { error } = await db()
    .from("assistance_requests")
    .update({ cancelled_at: new Date().toISOString() })
    .eq("judge_id", judge.judgeId)
    .is("answered_at", null)
    .is("cancelled_at", null);
  if (error) return { ok: false, error: /assistance_requests/.test(error.message) ? NEEDS_HELP_UPDATE : "That didn’t go through. Try again." };
  changed();
  return { ok: true };
});

/** Signing out also signs this device out for good: signing in again asks the organizer for approval again. */
export const leavePortal = traced("leavePortal", async function leavePortal() {
  const session = await judgeSession();
  if (session?.deviceId && isUuid(session.deviceId)) {
    // Only a device still signed in: a cookie kept after signing out changes nothing, and tells no screen to reload.
    const { count } = await db()
      .from("judge_devices")
      .update({ status: "revoked", decided_at: new Date().toISOString() }, { count: "exact" })
      .eq("id", session.deviceId)
      .eq("judge_id", session.judgeId)
      .neq("status", "revoked");
    if (count) await touchJudge(session.judgeId);
  }
  await endJudgeSession();
  redirect("/judge");
});

/** For a device the organizer turned away or signed out: ask for approval again with a new pairing code. */
export const requestApproval = traced("requestApproval", async function requestApproval() {
  const session = await judgeSession();
  if (!session || !(await getJudgeContext(session.judgeId))) redirect("/judge");
  if (await askedJustNow(session.judgeId)) return;
  await signInJudgeDevice(session.judgeId);
  changed();
});

/**
 * The chair of the board of judges shows judges the previous or next entry, as the organizer can from the
 * Session tab. The LED wall follows. `fromEntryId`: the entry the chair's screen showed (null for none), so a tap from a
 * screen that hadn't caught up can't take judges back from where the organizer has moved them.
 */
export const moveToEntry = traced("moveToEntry", async function moveToEntry(entryId: string, fromEntryId?: string | null): Promise<ActionResult> {
  const context = await seat();
  if ("error" in context) return context;
  if (!context.judge.isChair) return { ok: false, error: "Only the organizer and the chair of the board of judges can move entries." };
  if (!isUuid(entryId)) return { ok: false, error: "Entry not found." };

  const board = await getBoard(context.activityId);
  if (!board || board.activity.sessionState !== "live") return { ok: false, error: "Judging isn’t open right now." };
  if (!chairMovesEntries(board.activity)) return { ok: false, error: "With live scoring, only the organizer moves between entries." };
  if (!board.entries.some((e) => e.id === entryId)) return { ok: false, error: "That entry isn’t part of this activity." };
  if (fromEntryId !== undefined && board.activity.currentEntryId !== (fromEntryId ?? null)) {
    // Tapped twice: the first already showed it.
    if (board.activity.currentEntryId === entryId) return { ok: true };
    return { ok: false, error: "The organizer moved judges on meanwhile. Check who’s on screen now." };
  }
  // In a pageant, only a chair on the panel of the sub-activity being judged moves it. An event's chair moves every part.
  const round = board.rounds.find((r) => r.id === board.activity.currentRoundId);
  if (board.activity.kind === "pageant" && round && !onPanel(context.judge, round)) return { ok: false, error: "You aren’t judging this part of the pageant." };
  // Judges move on together: the chair shows a later entry only once every judge has scored the one on screen. (The
  // organizer can move on without them, from the desk.)
  const order = showingBoard(board).board.entries.filter((e) => !isWithdrawn(e)).map((e) => e.id);
  const here = order.indexOf(board.activity.currentEntryId ?? "");
  const waiting = here >= 0 && order.indexOf(entryId) > here ? stillToScore(board) : [];
  if (waiting.length) {
    const entry = board.entries.find((e) => e.id === board.activity.currentEntryId);
    return { ok: false, error: `${listNames(waiting)} ${waiting.length === 1 ? "hasn’t" : "haven’t"} scored ${entry?.name ?? "this entry"} yet. Next opens once every judge has.` };
  }
  // In a pageant, only candidates in the sub-activity being judged; showing one starts its timer.
  const show = showColumns(board, entryId, Date.now());
  if ("error" in show) return { ok: false, error: show.error };

  // Only while it's still live: a tap from a screen that hasn't caught up mustn't move a session that has moved on. A
  // pageant's, only over what was on screen as the chair tapped: not after the organizer moved judges on meanwhile.
  const write = db().from("activities").update(show.columns, { count: "exact" }).eq("id", board.activity.id).eq("session_state", "live");
  // An event's parts: only over the part on screens as the chair tapped, not one the organizer put on meanwhile.
  const { currentRoundId } = board.activity;
  const { error, count } = await (board.activity.kind === "pageant" ? asShown(write, board.activity) : currentRoundId ? write.eq("current_round_id", currentRoundId) : write);
  if (error) {
    log("error", "entry_not_shown", { code: error.code, error: error.message });
    return { ok: false, error: "That didn’t go through. Check your connection and try again." };
  }
  changed(context.activity.publicId);
  if (!count) {
    if (board.activity.kind !== "pageant" && !currentRoundId) return { ok: false, error: "Judging isn’t open right now." };
    // Tapped twice: the first already showed it.
    const now = await getActivity(context.activityId);
    if (now?.sessionState === "live" && now.currentRoundId === board.activity.currentRoundId && now.currentEntryId === entryId) return { ok: true };
    return { ok: false, error: "The organizer moved judges on meanwhile. Check who’s on screen now." };
  }
  return { ok: true };
});

/**
 * A judge's note on an entry of their activity, saved as they type; an empty note is removed. Only from their approved
 * device. The judge and the organizer read notes, never other judges.
 */
export const saveNote = traced("saveNote", async function saveNote(entryId: string, body: string): Promise<ActionResult> {
  const context = await seat();
  if ("error" in context) return context;
  if (!isUuid(entryId)) return { ok: false, error: "Entry not found." };
  const { data: entry } = await db().from("entries").select("id").eq("id", entryId).eq("activity_id", context.activityId).maybeSingle();
  if (!entry) return { ok: false, error: "This entry was removed by the organizer." };
  // An archived activity is kept as it was.
  if (context.activity.archivedAt) return { ok: false, error: "This activity is archived, so notes can’t change." };
  if (context.activity.kind === "event" && context.activity.liveScoring) return { ok: false, error: "With live scoring there are no notes: each score is final as it goes in." };

  const text = cleanNote(body);
  const notes = db().from("judge_notes");
  const { error } = text
    ? await notes.upsert(
        { judge_id: context.judge.id, entry_id: entryId, activity_id: context.activityId, body: text, updated_at: new Date().toISOString() },
        { onConflict: "judge_id,entry_id" },
      )
    : await notes.delete().eq("judge_id", context.judge.id).eq("entry_id", entryId);
  if (error) {
    log("error", "note_not_saved", { code: error.code, error: error.message });
    return { ok: false, error: "Your note didn’t save. Check your connection." };
  }
  return { ok: true };
});

/**
 * A score: one value for simple activities, or points per criterion (keyed by criterion id) for criteria activities. In
 * a pageant, `roundId` is the sub-activity (or part) the judge's screen showed as they scored: the score goes there,
 * never in one judges were moved to while it was on its way (see pageantScoreRound).
 */
export const submitScore = traced("submitScore", async function submitScore(entryId: string, typed: string | Record<string, string>, roundId?: string | null): Promise<ActionResult> {
  const context = await seat("This device isn’t approved to score. Ask the organizer.");
  if ("error" in context) return context;
  if (!isUuid(entryId)) return { ok: false, error: "Pick an entry first." };
  if (roundId !== undefined && roundId !== null && !isUuid(roundId)) return { ok: false, error: "Judging isn’t open right now. Wait for the organizer." };

  const { activity } = context;
  // Scored in a sub-activity (or part): a pageant's, or an event's judged in parts (see event-parts.ts), which always has
  // one on screen while it's live.
  const pageant = activity.kind === "pageant" || activity.currentRoundId !== null;
  const rounds = pageant ? await getRounds(activity.id) : [];

  // A score sent again after it was saved (its reply lost, the screen retrying) is saved, whatever happened since: the
  // session ended with it in, the organizer moved on, the timer closed. Asked only when this score would be turned away.
  const savedAlready = async (): Promise<boolean> => {
    const given = pageant ? rounds.find((r) => r.id === (roundId ?? activity.currentRoundId)) : undefined;
    if (pageant && !given) return false;
    const scoring = given ? withRoundRules(activity, given) : activity;
    const parsed =
      scoring.scoringMode === "criteria"
        ? typeof typed === "object" ? parseBreakdown(typed, scoring.criteria, scoring.decimals) : null
        : typeof typed === "string" ? parseScore(typed, scoring) : null;
    if (!parsed?.ok) return false;
    const saved = db().from("scores").select("value, breakdown").eq("judge_id", context.judge.id).eq("entry_id", entryId);
    const { data } = await (given ? saved.eq("round_id", given.id) : saved.is("round_id", null)).maybeSingle();
    const row = data as { value: number | string; breakdown: Record<string, number> | null } | null;
    if (!row) return false;
    return "total" in parsed ? Number(row.value) === parsed.total && sameBreakdown(row.breakdown, parsed.breakdown) : Number(row.value) === parsed.value && !row.breakdown;
  };
  const refuse = async (error: string): Promise<ActionResult> => ((await savedAlready()) ? { ok: true } : { ok: false, error });

  // The organizer decides what is judged: only the entry on screen (or, for a few seconds, the one they just moved on
  // from, for a score confirmed before the move), and only while the session is live. The database checks the session too.
  if (activity.sessionState !== "live") return refuse("Judging isn’t open right now. Wait for the organizer.");
  const now = Date.now();
  if (!pageant && !scoreWindowOpen(activity, entryId, now)) return refuse("The organizer has moved to another entry. Score the one on your screen.");

  // An event with a timer scores only while it runs (and the few seconds a score can take to arrive).
  if (eventTimer(activity) && activity.scoringClosesAt && now > Date.parse(activity.scoringClosesAt) + SUBMIT_GRACE_MS) {
    return refuse("Time’s up, so scoring has closed for this entry. Ask the organizer to reopen it.");
  }
  // The entry judges were just moved on from keeps its own timer: a score it turned away isn't let in by the move.
  if (!pageant && !atOwnPace(activity) && lateAfterTimer(activity, entryId, now)) {
    return refuse("Time’s up, so scoring has closed for this entry. Ask the organizer to reopen it.");
  }

  // A pageant scores in the sub-activity it was given in, with its rules, and only while its timer runs.
  let rules = activity;
  let scoredIn: string | null = null;
  if (pageant) {
    const target = pageantScoreRound(activity, rounds, roundId, entryId, now);
    if ("error" in target) return refuse(target.error);
    const { round, onScreen } = target;
    // The preliminary can have its own judges: only the sub-activity's panel scores it.
    // An event's parts can have their own judges too (see ownJudges).
    if (!onPanel(context.judge, round)) {
      return { ok: false, error: activity.kind === "pageant" ? "You aren’t judging this part of the pageant. Wait for your part." : `You don’t judge ${round.name}.` };
    }
    // Only the segment running now scores (the database holds to it too).
    const closed = segmentClosed(activity, round);
    if (closed) return refuse(`${closed} Wait for the organizer.`);
    // At their own pace, any candidate the sub-activity judges (those still in after its cuts), and no one else.
    if (roundAtOwnPace(round)) {
      const board = await getBoard(activity.id);
      const pool = board ? roundPool(board, round.id) : null;
      if (!pool || pool.blockedBy || !pool.entries.some((e) => e.id === entryId)) return { ok: false, error: `That candidate isn’t in ${round.name}.` };
    }
    // The timer on screen is the candidate on screen's; a score confirmed before judges were moved on was in time.
    if (onScreen && activity.currentEntryId === entryId && round.timerSeconds && activity.scoringClosesAt && now > Date.parse(activity.scoringClosesAt) + SUBMIT_GRACE_MS) {
      return refuse("Time’s up, so scoring has closed for this candidate. Ask the organizer to reopen it.");
    }
    // The candidate moved on from keeps their own timer: a score it turned away isn't let in by the move.
    if (!roundAtOwnPace(round) && lateAfterTimer(activity, entryId, now)) {
      return refuse("Time’s up, so scoring has closed for this candidate. Ask the organizer to reopen it.");
    }
    rules = withRoundRules(activity, round);
    scoredIn = round.id;
  }

  let value: number;
  let breakdown: Record<string, number> | null = null;
  if (rules.scoringMode === "criteria") {
    if (typeof typed !== "object") return { ok: false, error: "Score each criterion." };
    const parsed = parseBreakdown(typed, rules.criteria, rules.decimals);
    if (!parsed.ok) return parsed;
    value = parsed.total;
    breakdown = parsed.breakdown;
  } else {
    if (typeof typed !== "string") return { ok: false, error: "Enter a score." };
    const parsed = parseScore(typed, rules);
    if (!parsed.ok) return parsed;
    value = parsed.value;
  }

  const { error } = await db()
    .from("scores")
    .insert({
      activity_id: activity.id,
      entry_id: entryId,
      judge_id: context.judge.id,
      value,
      ...(breakdown ? { breakdown } : {}),
      ...(scoredIn ? { round_id: scoredIn } : {}),
    });

  if (error) {
    if (error.code === "23505") {
      // Already in. The same score is this one sent again (its reply was lost on the way, say): it's saved.
      const saved = db().from("scores").select("value, breakdown").eq("judge_id", context.judge.id).eq("entry_id", entryId);
      const { data } = await (scoredIn ? saved.eq("round_id", scoredIn) : saved.is("round_id", null)).maybeSingle();
      const row = data as { value: number | string; breakdown: Record<string, number> | null } | null;
      if (row && Number(row.value) === value && sameBreakdown(row.breakdown, breakdown)) return { ok: true };
      return { ok: false, error: `You already scored this ${scoredIn ? "candidate here" : "entry"}. Submitted scores can’t be changed.` };
    }
    if (error.code === "23503") return { ok: false, error: "This entry was removed by the organizer." };
    // The organizer marked it withdrawn as the score arrived (migration 043): it isn't scored any more.
    if (error.code === "55000" && /withdrawn/.test(error.message)) {
      return { ok: false, error: `This ${pageant ? "candidate" : "entry"} has withdrawn, so it isn’t scored any more.` };
    }
    // The session ended (or the deliberation started) as the score arrived: the database turns it away (migration 028).
    if (error.code === "55000") return { ok: false, error: "Judging isn’t open right now. Wait for the organizer." };
    // The one write that matters most: why it failed goes to the log, beside the judge's own message.
    log("error", "score_not_saved", { activity: activity.id, entry: entryId, judge: context.judge.id, code: error.code, error: error.message });
    return { ok: false, error: "The score didn’t save. Check your connection and try again." };
  }

  // With live scoring every score is final the moment it's in: the last one ends judging by itself.
  if (activity.kind === "event" && activity.liveScoring) await endWhenEveryScoreIsIn(activity.id);
  changed(context.activity.publicId);
  return { ok: true };
});

/**
 * An event with live scoring ends once every judge has scored every entry: there's nothing left to judge, and nothing to
 * change (its scores are final), so no one needs to end it, and it can't be reopened after (see setSessionState). Scores
 * are one per judge and entry, so a count that matches means all of them are in. Each score counts after it's written, so
 * of two last scores arriving together, the second sees both; ending only what's still live keeps a repeat harmless.
 */
async function endWhenEveryScoreIsIn(activityId: string): Promise<void> {
  const [judges, entries, scores, rounds] = await Promise.all([
    db().from("judges").select("id", { count: "exact", head: true }).eq("activity_id", activityId),
    // "*" so this works on databases without migration 043's withdrawn_at.
    db().from("entries").select("*").eq("activity_id", activityId),
    db().from("scores").select("entry_id, round_id").eq("activity_id", activityId),
    db().from("rounds").select("id, parent_id").eq("activity_id", activityId),
  ]);
  // Entries still in: a withdrawn one isn't waited for, and the scores it had don't count towards the rest.
  const still = new Set(((entries.data ?? []) as { id: string; withdrawn_at?: string | null }[]).filter((e) => !e.withdrawn_at).map((e) => e.id));
  // Judged in parts: a score for each part (the rounds holding no others); otherwise one with no part.
  const all = (rounds.data ?? []) as { id: string; parent_id: string | null }[];
  const parts = new Set(all.filter((r) => !all.some((c) => c.parent_id === r.id)).map((r) => r.id));
  const expected = (judges.count ?? 0) * still.size * Math.max(parts.size, 1);
  const counted = ((scores.data ?? []) as { entry_id: string; round_id: string | null }[]).filter(
    (s) => still.has(s.entry_id) && (parts.size ? !!s.round_id && parts.has(s.round_id) : s.round_id === null),
  ).length;
  if (!expected || counted !== expected) return;
  const { error } = await db()
    .from("activities")
    .update({ session_state: "ended", session_ended_at: new Date().toISOString() })
    .eq("id", activityId)
    .eq("session_state", "live");
  if (error) log("error", "session_not_ended", { activity: activityId, code: error.code, error: error.message });
  else log("info", "session_ended_every_score_in", { activity: activityId });
}

const CORRECTIONS_UNAVAILABLE = "Score corrections need an update to the database. Ask the organizer.";
const sameBreakdown = (a: Record<string, number> | null, b: Record<string, number> | null) =>
  JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());

/**
 * A judge corrects their own score, saying why. In an event without live scoring (with it, a submitted score is final)
 * the correction is theirs to make: it's applied at once, with its reason recorded for the results PDF, until they've
 * signed their scores. While judging is open, the entry on screen; during the deliberation, any entry. In a pageant the
 * judge asks instead, in the sub-activity being judged: it changes only if every other judge on their panel agrees (a
 * judge alone on their panel waits for the organizer).
 */
export const requestCorrection = traced("requestCorrection", async function requestCorrection(
  entryId: string,
  typed: string | Record<string, string>,
  reason: string,
  sentRoundId?: string | null,
): Promise<ActionResult> {
  const context = await seat("This device isn’t approved to score. Ask the organizer.");
  if ("error" in context) return context;
  if (!isUuid(entryId)) return { ok: false, error: "Entry not found." };
  if (sentRoundId !== undefined && sentRoundId !== null && !isUuid(sentRoundId)) return { ok: false, error: "You aren’t judging this part of the pageant." };
  const { activity } = context;
  let rules = activity;
  let roundId: string | null = null;
  // A pageant sub-activity that deliberates: its judges correct their own, as in an event, until they sign.
  let roundOwn = false;
  let roundDeliberating = false;
  // At their own pace a judge corrects any candidate they've scored, as in an event judged so.
  let roundPaced = false;
  if (activity.kind === "pageant") {
    const rounds = await getRounds(activity.id);
    // The one on screen, or (candidate by candidate) the part of it the judge's screen sent.
    const onScreen = rounds.find((r) => r.id === activity.currentRoundId);
    const sent = sentRoundId ? rounds.find((r) => r.id === sentRoundId && onScreen && r.parentId === onScreen.id && byCandidate(rounds, onScreen)) : undefined;
    // Its scores are its parts': a screen that doesn't send which is out of date.
    if (onScreen && !sent && byCandidate(rounds, onScreen)) return { ok: false, error: "Your screen is out of date. Reload it and try again." };
    const round = sent ?? onScreen;
    // A screen still on another sub-activity than the one on screen: its correction mustn't land on a score in this one.
    if (sentRoundId && round && round.id !== sentRoundId) return { ok: false, error: "Your screen is out of date. Reload it and try again." };
    if (!round || !onPanel(context.judge, round)) return { ok: false, error: "You aren’t judging this part of the pageant." };
    // A confirmed cut ranked by these scores went by them: they stay as they were (taking the cut back opens them again).
    const unit = unitOf(rounds, round);
    const cut = rounds.find((r) => r.cutEntryIds !== null && r.cutBasis.includes(unit.id));
    if (cut) return { ok: false, error: `The Top ${cut.cutEntryIds!.length} cut counts these scores and is confirmed, so they’re final.` };
    rules = withRoundRules(activity, round);
    roundId = round.id;
    roundOwn = !round.liveScoring;
    roundDeliberating = roundOwn && round.deliberationStartedAt !== null;
    roundPaced = roundAtOwnPace(round);
    if (roundDeliberating) {
      const signed = await getRoundSignatures(round.id);
      if (signed?.signoff) return { ok: false, error: "This part of the pageant is signed off, so its scores are final." };
      if (signed?.signatures.some((s) => s.judgeId === context.judge.id)) return { ok: false, error: "You’ve signed your scores, so they can’t change now." };
    }
  } else if (sentRoundId) {
    // An event judged in parts: the part whose score the judge's screen showed (see event-parts.ts).
    const part = (await getRounds(activity.id)).find((r) => r.id === sentRoundId && r.parentId !== null);
    if (!part) return { ok: false, error: "Your screen is out of date. Reload it and try again." };
    if (!onPanel(context.judge, part)) return { ok: false, error: `You don’t judge ${part.name}.` };
    rules = withRoundRules(activity, part);
    roundId = part.id;
  }
  // An event's judge corrects their own (live scoring off), and so does a deliberated sub-activity's; a pageant's
  // judge otherwise asks the rest of their panel.
  const own = activity.kind === "event" || roundOwn;
  const why = cleanReason(reason);
  if (!why) return { ok: false, error: own ? "Say why the score needs correcting: it’s kept with the correction." : "Say why the score needs correcting, so the other judges can decide." };

  if (activity.kind === "event" && activity.liveScoring) return { ok: false, error: "This event scores live, so submitted scores are final." };
  const deliberating = activity.sessionState === "deliberation";
  if (activity.sessionState !== "live" && !deliberating) return { ok: false, error: "Corrections can only be asked for while judging is open." };
  // At their own pace, or in a deliberation, any entry they've scored; otherwise the one on screen.
  if (!deliberating && !roundDeliberating && !roundPaced && activity.currentEntryId !== entryId && !atOwnPace(activity)) {
    return { ok: false, error: "The organizer has moved on. Ask them to bring the entry back on screen to correct it." };
  }

  let value: number;
  let breakdown: Record<string, number> | null = null;
  if (rules.scoringMode === "criteria") {
    if (typeof typed !== "object") return { ok: false, error: "Score each criterion." };
    const parsed = parseBreakdown(typed, rules.criteria, rules.decimals);
    if (!parsed.ok) return parsed;
    value = parsed.total;
    breakdown = parsed.breakdown;
  } else {
    if (typeof typed !== "string") return { ok: false, error: "Enter a score." };
    const parsed = parseScore(typed, rules);
    if (!parsed.ok) return parsed;
    value = parsed.value;
  }

  const scores = db().from("scores").select("value, breakdown").eq("judge_id", context.judge.id).eq("entry_id", entryId);
  const { data: given } = await (roundId ? scores.eq("round_id", roundId) : scores.is("round_id", null)).maybeSingle();
  const old = given as { value: number | string; breakdown: Record<string, number | string> | null } | null;
  if (!old) return { ok: false, error: "You haven’t scored this entry yet." };
  const oldBreakdown = old.breakdown ? Object.fromEntries(Object.entries(old.breakdown).map(([id, v]) => [id, Number(v)])) : null;
  if (Number(old.value) === value && sameBreakdown(oldBreakdown, breakdown)) return { ok: false, error: "That’s the score you already gave." };

  // Signed scores are the ones the judge stands by: they don't change after.
  // In the deliberation a tie is broken by a correction like this one: whether it ends one (kept with it, for the PDF),
  // or leaves the entry tied (said, with how far a score has to move), is worked out on the scores before it.
  let broke: BrokenTie | null = null;
  let stillTied: string | null = null;
  if (activity.kind === "event" && deliberating) {
    const [signatures, board] = await Promise.all([getSignatures(activity.id), getBoard(activity.id)]);
    if (signatures?.some((s) => s.judgeId === context.judge.id)) return { ok: false, error: "You’ve signed your scores, so they can’t change now." };
    if (board) {
      // In parts, ties are of the totals over every part: this judge's for the entry, once this part's score changes.
      const ranked = combinedBoard(board);
      const total = roundId
        ? (combinedBoard({ ...board, scores: board.scores.map((s) => (s.judgeId === context.judge.id && s.entryId === entryId && s.roundId === roundId ? { ...s, value } : s)) }).scores.find(
            (s) => s.judgeId === context.judge.id && s.entryId === entryId,
          )?.value ?? value)
        : value;
      broke = tieBrokenBy(ranked, context.judge.id, entryId, total);
      stillTied = tieLeft(ranked, context.judge.id, entryId, total);
    }
  }

  // Asked and taken back over and over, one score's corrections would pile up for everyone reading the activity's: past
  // a few, the organizer is asked instead.
  const asked = db().from("score_corrections").select("id", { count: "exact", head: true }).eq("judge_id", context.judge.id).eq("entry_id", entryId);
  const { count: askedBefore } = await (roundId ? asked.eq("round_id", roundId) : asked.is("round_id", null));
  if ((askedBefore ?? 0) >= MAX_CORRECTIONS_PER_SCORE) {
    return { ok: false, error: "You’ve asked to correct this score too many times. Ask the organizer." };
  }

  const { data: made, error } = await db()
    .from("score_corrections")
    .insert({
      activity_id: activity.id,
      judge_id: context.judge.id,
      entry_id: entryId,
      round_id: roundId,
      old_value: Number(old.value),
      new_value: value,
      old_breakdown: oldBreakdown,
      new_breakdown: breakdown,
      reason: why,
    })
    .select("id")
    .single();
  if (error) {
    // An open one for this score: asked before the judges stopped voting on corrections, or in a pageant.
    if (error.code === "23505") return { ok: false, error: "A correction to this score is already waiting for the other judges. Wait for them, or withdraw it." };
    log("error", "correction_not_requested", { code: error.code, error: error.message });
    return { ok: false, error: error.code === "42P01" || error.code === "PGRST205" ? CORRECTIONS_UNAVAILABLE : "That didn’t go through. Check your connection and try again." };
  }
  if (own) {
    const applied = await applyOwnCorrection((made as { id: string }).id);
    if (!applied.ok) {
      log("error", "correction_not_applied", { error: applied.error });
      return { ok: false, error: /Unknown outcome/.test(applied.error) ? CORRECTIONS_UNAVAILABLE : "Your correction didn’t go through. Check your connection and try again." };
    }
    if (broke) {
      // Before migration 036 there's nowhere to keep it: the tie is broken all the same, and the PDF doesn't say by which.
      const kept = await db().from("score_corrections").update({ broke_tie: broke }).eq("id", (made as { id: string }).id);
      if (kept.error) log("warn", "broken_tie_not_kept", { code: kept.error.code, error: kept.error.message });
    }
  }
  changed(context.activity.publicId);
  return stillTied ? { ok: true, message: stillTied } : { ok: true };
});

const RESCORE_UNAVAILABLE = "Changing a score before the deliberation needs an update to the database (migration 051). Ask the organizer.";

/**
 * Before the deliberation, a judge in an event without live scoring scores again any entry they've scored: no reason is
 * asked, and it isn't a correction (those come in the deliberation, where the judges review their scores and sign). In
 * parts, the score in the part the judge's screen sent. The database allows it only then (migration 051).
 */
export const rescore = traced("rescore", async function rescore(entryId: string, typed: string | Record<string, string>, sentRoundId?: string | null): Promise<ActionResult> {
  const context = await seat("This device isn’t approved to score. Ask the organizer.");
  if ("error" in context) return context;
  if (!isUuid(entryId)) return { ok: false, error: "Entry not found." };
  if (sentRoundId !== undefined && sentRoundId !== null && !isUuid(sentRoundId)) return { ok: false, error: "Your screen is out of date. Reload it and try again." };
  const { activity } = context;
  if (activity.kind !== "event" || activity.liveScoring) return { ok: false, error: "Submitted scores can’t be changed here." };
  if (activity.sessionState === "deliberation") return { ok: false, error: "The judges are deliberating now: correct it in your review, saying why." };
  if (activity.sessionState !== "live") return { ok: false, error: "Judging isn’t open right now." };

  // In parts (an event's always has one on screen while it's live), the part the score was given in.
  let rules = activity;
  let roundId: string | null = null;
  if (sentRoundId || activity.currentRoundId) {
    const part = sentRoundId ? (await getRounds(activity.id)).find((r) => r.id === sentRoundId && r.parentId !== null) : undefined;
    if (!part) return { ok: false, error: "Your screen is out of date. Reload it and try again." };
    rules = withRoundRules(activity, part);
    roundId = part.id;
  }

  let value: number;
  let breakdown: Record<string, number> | null = null;
  if (rules.scoringMode === "criteria") {
    if (typeof typed !== "object") return { ok: false, error: "Score each criterion." };
    const parsed = parseBreakdown(typed, rules.criteria, rules.decimals);
    if (!parsed.ok) return parsed;
    value = parsed.total;
    breakdown = parsed.breakdown;
  } else {
    if (typeof typed !== "string") return { ok: false, error: "Enter a score." };
    const parsed = parseScore(typed, rules);
    if (!parsed.ok) return parsed;
    value = parsed.value;
  }

  const scores = db().from("scores").select("value, breakdown").eq("judge_id", context.judge.id).eq("entry_id", entryId);
  const { data: given } = await (roundId ? scores.eq("round_id", roundId) : scores.is("round_id", null)).maybeSingle();
  const old = given as { value: number | string; breakdown: Record<string, number | string> | null } | null;
  if (!old) return { ok: false, error: "You haven’t scored this entry yet." };
  const oldBreakdown = old.breakdown ? Object.fromEntries(Object.entries(old.breakdown).map(([id, v]) => [id, Number(v)])) : null;
  if (Number(old.value) === value && sameBreakdown(oldBreakdown, breakdown)) return { ok: false, error: "That’s the score you already gave." };

  const update = db().from("scores").update({ value, breakdown }).eq("judge_id", context.judge.id).eq("entry_id", entryId);
  const { data: changedRows, error } = await (roundId ? update.eq("round_id", roundId) : update.is("round_id", null)).select("entry_id");
  if (error) {
    // The database turns it away: the deliberation started as it arrived, or it hasn't migration 051.
    if (/cannot be changed/.test(error.message)) {
      const { data: now } = await db().from("activities").select("session_state").eq("id", activity.id).maybeSingle();
      if ((now as { session_state: string } | null)?.session_state !== "live") return { ok: false, error: "Judging has moved on, so the score stays as it was." };
      log("error", "rescore_needs_migration", { activity: activity.id });
      return { ok: false, error: RESCORE_UNAVAILABLE };
    }
    log("error", "score_not_changed", { activity: activity.id, entry: entryId, judge: context.judge.id, code: error.code, error: error.message });
    return { ok: false, error: "The score didn’t change. Check your connection and try again." };
  }
  if (!changedRows?.length) return { ok: false, error: "You haven’t scored this entry yet." };
  log("info", "score_changed_before_deliberation", { activity: activity.id, entry: entryId, judge: context.judge.id, round: roundId });
  changed(context.activity.publicId);
  return { ok: true };
});

/**
 * After a judge's corrected score, the tie its entry is in, if it's in one, in words: which entries, for which place,
 * and why a change didn't end it (the averages are compared as shown), with how far a score has to move when that's
 * more than one step of what judges type. Null when the entry isn't tied.
 */
function tieLeft(board: NonNullable<Awaited<ReturnType<typeof getBoard>>>, judgeId: string, entryId: string, value: number): string | null {
  const { activity } = board;
  const scores = board.scores.map((s) => (s.judgeId === judgeId && s.entryId === entryId ? { ...s, value } : s));
  const tie = tiesIn(rankEntries(board.entries, board.judges, scores, activity, eventDeductions(board))).find((t) => t.entryIds.includes(entryId));
  if (!tie) return null;
  const before = tiesIn(rankEntries(board.entries, board.judges, board.scores, activity, eventDeductions(board))).some((t) => t.key === tie.key);
  const name = (id: string) => board.entries.find((e) => e.id === id)?.name ?? "an entry";
  const places = activity.resultDecimals === 0 ? "as whole numbers" : `to ${activity.resultDecimals} decimal place${activity.resultDecimals === 1 ? "" : "s"}`;
  const step = tieStep(activity, board.judges.length);
  return [
    `Changed. ${name(entryId)} is ${before ? "still" : "now"} level with ${listNames(tie.entryIds.filter((id) => id !== entryId).map((id) => ({ name: name(id) })))} for ${ordinal(tie.rank)}: their averages are the same ${places}.`,
    step ? `A change of ${formatScore(step, activity.decimals)} or more moves the average.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Another judge's vote on a correction: final once cast. Any judge disagreeing turns it down; every judge agreeing changes the score. */
export const voteOnCorrection = traced("voteOnCorrection", async function voteOnCorrection(correctionId: string, agree: boolean): Promise<ActionResult> {
  // Exactly true or false: anything else (the text "false", say) could be stored one way and counted the other.
  if (typeof agree !== "boolean") return { ok: false, error: "Agree or disagree." };
  const context = await seat();
  if ("error" in context) return context;
  if (!isUuid(correctionId)) return { ok: false, error: "That correction no longer exists." };

  const [board, corrections] = await Promise.all([getBoard(context.activityId), getCorrections(context.activityId)]);
  const correction = corrections?.find((c) => c.id === correctionId);
  if (!board || !correction) return { ok: false, error: "That correction no longer exists." };
  // Settled meanwhile (another judge disagreed, or it was withdrawn): nothing left to vote on.
  if (correction.status !== "open") return { ok: true };
  if (!correctionVoters(board, correction).some((j) => j.id === context.judge.id)) return { ok: false, error: "You don’t vote on this correction." };

  const { error } = await db().from("correction_votes").insert({ correction_id: correction.id, judge_id: context.judge.id, activity_id: board.activity.id, agree });
  if (error && error.code !== "23505") {
    log("error", "vote_not_saved", { code: error.code, error: error.message });
    return { ok: false, error: "Your vote didn’t go through. Check your connection and try again." };
  }
  // Settled from the votes as they stand now, read after this one went in: two judges voting at the same moment each
  // count the other's vote too, so the last vote always settles it (settling an already settled one changes nothing).
  const fresh = (await getCorrections(context.activityId))?.find((c) => c.id === correction.id);
  if (fresh?.status === "open") await settleCorrection(board, fresh);
  changed(context.activity.publicId);
  return { ok: true };
});

const NOT_A_CUT = { ok: false as const, error: "That cut isn’t part of this pageant." };
const CUT_CONFIRMED = { ok: false as const, error: "The organizer has confirmed this cut already." };
// Before migration 048 the organizer breaks the tie on the desk and the chair's screen doesn't offer it: said only to a
// screen that hadn't caught up.
const CUT_TIES_HINT = "The organizer breaks this tie on their desk for now. Tell them which way you’d break it.";

/**
 * The chair of the board of judges breaks the ties at a pageant's cut from their own screen, once every score it counts
 * is in and signed off: who goes through, or in the final cut the order they place (see cutResult). The organizer then
 * confirms the cut in that order. Sent again, it replaces the first, until the cut is confirmed.
 */
export const breakCutTie = traced("breakCutTie", async function breakCutTie(roundId: string, picks: string[][]): Promise<ActionResult> {
  const context = await seat();
  if ("error" in context) return context;
  if (!isUuid(roundId)) return NOT_A_CUT;
  // With deductions, as confirmCut sees the cut: a tie they make is the chair's to break too. Only who's tied goes back
  // to their screen, never a total.
  const board = await getAdminBoard(context.activityId);
  const round = board?.rounds.find((r) => r.id === roundId);
  if (!board || board.activity.kind !== "pageant" || !round || round.cutSize === null) return NOT_A_CUT;
  if (cutChair(board, round)?.id !== context.judge.id) return { ok: false, error: "Only the chair of the board of judges breaks a tie at a cut." };
  if (board.activity.sessionState !== "live") return { ok: false, error: "Judging isn’t open right now." };
  if (round.cutEntryIds !== null) return CUT_CONFIRMED;
  const plan = cutPlan(board, round);
  if (!plan.ready) return { ok: false, error: "Every score this cut counts has to be in, and signed off, first." };
  if (!plan.ties.length) return { ok: false, error: "There’s no tie at this cut any more." };
  // A correction still open could change who's tied: it's settled first, as before the organizer confirms the cut.
  if ((await getCorrections(context.activityId))?.some((c) => c.status === "open")) {
    return { ok: false, error: "A score correction is still waiting. Break the tie once it’s settled." };
  }
  const clean = Array.isArray(picks) ? picks.map((p) => (Array.isArray(p) ? p.map(String) : [])) : [];
  const result = cutResult(plan, clean);
  if (!result.ok) return result;
  const cutTies = plan.ties.map((tie, i) => ({ key: tieKey(tie.rows.map((r) => r.entry.id)), picks: clean[i] }));
  const { error, count } = await db().from("rounds").update({ cut_ties: cutTies }, { count: "exact" }).eq("id", roundId).is("cut_entry_ids", null);
  if (error) {
    log("error", "cut_tie_not_saved", { code: error.code, error: error.message });
    return { ok: false, error: /cut_ties/.test(error.message) ? CUT_TIES_HINT : "That didn’t go through. Check your connection and try again." };
  }
  if (!count) return CUT_CONFIRMED;
  changed(context.activity.publicId);
  return { ok: true, message: "Sent. The organizer confirms the cut." };
});

/** The chair of the board of judges opens the deliberation from their own screen, as the organizer can from the desk. */
export const startDeliberation = traced("startDeliberation", async function startDeliberation(): Promise<ActionResult> {
  const context = await seat();
  if ("error" in context) return context;
  if (!context.judge.isChair) return { ok: false, error: "Only the organizer and the chair of the board of judges can start the deliberation." };
  return beginDeliberation(context.activityId);
});

/**
 * A judge signs off on their scores at the end of the deliberation: their drawn signature (SVG path data, from a
 * touchscreen), or null for "(Sgd.)" ticked on a screen without touch. Not while a correction is open: they sign the
 * scores as they'll stand. Once every judge has signed, the organizer can end the session.
 */
export const signOff = traced("signOff", async function signOff(drawing: string | null): Promise<ActionResult> {
  const context = await seat();
  if ("error" in context) return context;
  const path = drawing === null ? null : cleanSignature(drawing);
  if (drawing !== null && !path) return { ok: false, error: "Draw your signature in the box, then sign." };

  const { activity } = context;
  if (activity.kind === "pageant") return signRound(context, path);
  const [corrections, signatures] = await Promise.all([getCorrections(context.activityId), getSignatures(context.activityId)]);
  if (activity.sessionState !== "deliberation") return { ok: false, error: "Signing opens during the deliberation." };
  if (signatures === null) return { ok: false, error: DELIBERATION_HINT };
  if (signatures.some((s) => s.judgeId === context.judge.id)) return { ok: true };
  if (corrections?.some((c) => c.status === "open")) return { ok: false, error: "A score correction is still open. Sign once it’s settled." };
  // The judges sign the order the results print: every tie in the ranking is broken first (by a corrected score).
  const board = await getBoard(context.activityId);
  const ranked = board && combinedBoard(board);
  if (ranked && unbrokenTies(rankEntries(ranked.entries, ranked.judges, ranked.scores, ranked.activity, eventDeductions(ranked)), ranked.tieBreaks ?? []).length) {
    return { ok: false, error: "A tie in the ranking isn’t broken yet. Sign once a judge has corrected a score to break it." };
  }
  // And in its special awards, on the points behind the scores.
  const awardTie = board?.activity.specialAwards.length ? awardTies(await withBreakdowns(board))[0] : undefined;
  if (awardTie) return { ok: false, error: `A tie in ${awardTie.award} isn’t broken yet. Sign once a judge has corrected a score to break it.` };

  const { error } = await db()
    .from("judge_signatures")
    .insert({ judge_id: context.judge.id, activity_id: activity.id, method: path ? "drawn" : "checked", drawing: path });
  if (error && error.code !== "23505") {
    log("error", "signature_not_saved", { code: error.code, error: error.message });
    return { ok: false, error: "Your signature didn’t save. Check your connection and try again." };
  }
  changed(context.activity.publicId);
  return { ok: true };
});

/**
 * A pageant judge signs the scores they gave in the sub-activity (or part) being deliberated, drawn or "(Sgd.)": once
 * its deliberation has started and before the organizer signs it off. A score that changes after voids it (see
 * void_round_signatures).
 */
async function signRound(context: { judge: Judge; activity: Activity }, path: string | null): Promise<ActionResult> {
  const { activity, judge } = context;
  const round = (await getRounds(activity.id)).find((r) => r.id === activity.currentRoundId);
  if (activity.sessionState !== "live" || !round || round.liveScoring || !round.deliberationStartedAt) {
    return { ok: false, error: "Signing opens during the deliberation." };
  }
  if (!onPanel(judge, round)) return { ok: false, error: "You aren’t judging this part of the pageant." };
  const signed = await getRoundSignatures(round.id);
  if (!signed) return { ok: false, error: DELIBERATION_HINT };
  if (signed.signatures.some((s) => s.judgeId === judge.id)) return { ok: true };
  if (signed.signoff) return { ok: false, error: "This part of the pageant is signed off already." };
  const { error } = await db()
    .from("round_signatures")
    .insert({ round_id: round.id, judge_id: judge.id, activity_id: activity.id, method: path ? "drawn" : "checked", drawing: path });
  if (error && error.code !== "23505") {
    log("error", "signature_not_saved", { code: error.code, error: error.message });
    return { ok: false, error: "Your signature didn’t save. Check your connection and try again." };
  }
  changed(activity.publicId);
  return { ok: true };
}

/** The judge who asked takes back a correction no one has settled yet. */
export const withdrawCorrection = traced("withdrawCorrection", async function withdrawCorrection(correctionId: string): Promise<ActionResult> {
  const context = await seat();
  if ("error" in context) return context;
  if (!isUuid(correctionId)) return { ok: false, error: "That correction no longer exists." };
  const { error } = await db()
    .from("score_corrections")
    .update({ status: "withdrawn", decided_at: new Date().toISOString() })
    .eq("id", correctionId)
    .eq("judge_id", context.judge.id)
    .eq("status", "open");
  if (error) {
    log("error", "correction_not_withdrawn", { code: error.code, error: error.message });
    return { ok: false, error: "That didn’t go through. Check your connection and try again." };
  }
  changed(context.activity.publicId);
  return { ok: true };
});
