"use client";

import Link from "next/link";
import { createContext, Fragment, use, useEffect, useEffectEvent, useId, useRef, useState, useTransition } from "react";
import { ACTION_TIMEOUT_MS } from "@/components/request-guard";
import { Avatar } from "@/components/avatar";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SignatureMark, SignaturePad } from "@/components/signature-pad";
import { SurveyLink } from "@/components/survey-link";
import { LiveStatusBadge } from "@/components/live-status";
import { TimerBar, useScoringTimer } from "@/components/scoring-timer";
import { CORRECTION_REASONS, MAX_CORRECTION_REASON, TIE_REASON, type CorrectionView } from "@/lib/corrections";
import { atOwnPace, entryNeighbors, eventTimer, judgeView, type JudgeView } from "@/lib/judging";
import { runningSegment, segmentPhase } from "@/lib/lifecycle";
import { listNames } from "@/lib/names";
import { clock } from "@/lib/pageant";
import { reportProblem } from "@/lib/report-problem";
import { SURVEY_URL } from "@/lib/survey";
import { applyKey, criterionRules, formatBound, formatScore, overMax, overMaxMessage, parseBreakdown, parseScore, rangeLabel, scoreText, typedTotal, type Key } from "@/lib/scoring";
import { wallText } from "@/lib/led";
import { cleanSignature } from "@/lib/deliberation";
import type { ActionResult, Activity, Criterion, Entry, Judge, JudgeSignature } from "@/lib/types";
import { useDeviceSetting } from "@/lib/use-device-setting";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import { leavePortal, moveToEntry, requestApproval, requestCorrection, rescore, signOff, startDeliberation, submitScore, voteOnCorrection, withdrawCorrection } from "../actions";
import { ordinal } from "@/lib/ties";
import { NotesBeside, NotesInline, useWideScreen, type NoteStore } from "./entry-notes";
import { PrivacyScreen } from "./privacy-screen";
import { useBarOnTap, useFullScreenOnBigScreen } from "./judge-bar";
import { AssistButton, AssistStatus } from "./assist";
import { ChairBreaksTie, TieSettled, type CutTieView } from "./cut-tie";
import { Spinner } from "@/components/spinner";
import type { JudgeAssistance } from "@/lib/assistance";
import { useMediaQuery } from "@/lib/use-media-query";
import { ChairIntro, type ChairMoves } from "./chair-intro";

/** Whether the organizer has approved this device for the judge. Only the approved device can score. */
export type DeviceGate = { status: "approved" } | { status: "pending"; pairingCode: string; label: string } | { status: "revoked" };

/** For the chair of the board of judges: the panel, and whether each judge has scored the entry on screen. */
export type PanelJudge = { id: string; name: string; photoUrl: string | null; scored: boolean };

type Props = {
  activity: Activity;
  judge: Judge;
  entries: Entry[];
  myScores: { entryId: string; value: number }[];
  /** The judge's notes, by entry id; null when there are none to show (not approved yet, or before migration 018). */
  notes: Record<string, string> | null;
  /** With criteria, the points this judge gave the entry on screen, once it's scored (null otherwise). */
  breakdown: Record<string, number> | null;
  /**
   * Score corrections; null when judges can't ask for them (not approved yet, an event with live scoring, or before
   * migration 019).
   */
  corrections: Corrections | null;
  /** The deliberation, while the judges are in it (an event without live scoring); null otherwise. */
  deliberation: Deliberation | null;
  /** The chair: every judge has scored every entry, so they can open the deliberation from here. */
  deliberationReady: boolean;
  gate: DeviceGate;
  /** Only for the chair, who can move entries. */
  panel: PanelJudge[] | null;
  /** Where the chair moves everyone from entry to entry: told once, as judging gets under way (see ChairIntro). */
  chairMoves?: ChairMoves | null;
  /**
   * A pageant's sub-activity being judged now (its rules are already in `activity`). `ledOutOfTen`: the LED wall shows
   * its criteria totals out of 10 (see wallBoard), so the judge is told what theirs will show as.
   */
  round: { id: string; name: string; timerSeconds: number | null; ledOutOfTen?: boolean } | null;
  /** When the server rendered this page, so the scoring timer counts down on the server's clock. */
  serverNow: number;
  /** A pageant sub-activity is on that this judge doesn't judge (the preliminary can have its own judges). */
  offPanel?: boolean;
  /** A pageant segment that has just started, nothing judged in it yet: the first of its sub-activities is next. */
  segmentFresh?: "preliminary" | "proper" | null;
  /** The judge's call for help (see AssistButton): what to show of their last one. Null before migration 032: no Assist me. */
  assistance: { current: JudgeAssistance | null } | null;
  /** At their own pace (see atOwnPace), with criteria: the points behind each of their scores. Null otherwise. */
  ownBreakdowns: Record<string, Record<string, number>> | null;
  /**
   * A sub-activity judged candidate by candidate, with a candidate shown (`entryId`): its parts, and which this judge
   * has scored them in. `round` is the part in hand. Null otherwise.
   */
  parts?: { list: { id: string; name: string; scored: boolean }[]; entryId: string } | null;
  /**
   * An event judged in parts, at its judges' own pace or under review: its parts, the one in hand (see the page), and at
   * their own pace which they've scored every entry in.
   */
  reviewParts?: { list: { id: string; name: string; done?: boolean }[]; current: string } | null;
  /** For the chair of the board of judges: a tie at a cut, theirs to break. */
  cutTie?: CutTieView | null;
};

/**
 * An event judged in parts, at its judges' own pace or under review: its parts, a judge scoring (or reviewing and
 * correcting) their scores in one at a time.
 */
function ReviewPartsStrip({ parts }: { parts: NonNullable<Props["reviewParts"]> }) {
  return (
    <nav aria-label="Parts" className="mb-4 w-full">
      <ul className="scroll-fade flex gap-2 overflow-x-auto">
        {parts.list.map((p) => (
          <li key={p.id} className="shrink-0">
            <Link
              href={`?part=${p.id}`}
              replace
              scroll={false}
              aria-current={p.id === parts.current ? "page" : undefined}
              className={`flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-semibold pointer-coarse:h-11 ${
                p.id === parts.current ? "border-mint bg-mint text-prussian" : "border-oxford text-powder hover:bg-oxford"
              }`}
            >
              {p.name}
              {p.done && <ScoredTick />}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const ScoredTick = () => (
  <svg viewBox="0 0 16 16" className="size-4 shrink-0" aria-label="scored">
    <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** The parts of a sub-activity judged candidate by candidate: the one in hand, the ones scored, and a way back to each. */
function PartsStrip({ parts, current }: { parts: NonNullable<Props["parts"]>; current: string | null }) {
  const at = parts.list.findIndex((p) => p.id === current);
  return (
    <nav aria-label="Parts" className="mb-4 w-full max-w-md lg:max-w-lg">
      <p className="text-sm text-powder">
        Part <span className="tabular">{at + 1}</span> of <span className="tabular">{parts.list.length}</span>
      </p>
      <ul className="scroll-fade mt-1.5 flex gap-2 overflow-x-auto">
        {parts.list.map((p) => (
          <li key={p.id} className="shrink-0">
            <Link
              href={`?part=${p.id}&for=${parts.entryId}`}
              replace
              scroll={false}
              aria-current={p.id === current ? "step" : undefined}
              className={`flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-semibold pointer-coarse:h-11 ${
                p.id === current ? "border-mint bg-mint text-prussian" : "border-oxford text-powder hover:bg-oxford"
              }`}
            >
              {p.name}
              {p.scored && <ScoredTick />}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * The deliberation on this judge's screen: their points per criterion and latest correction for each entry, whether
 * any correction is still open (no one signs until it's settled), their signature, and how many have signed.
 */
export type Deliberation = {
  breakdowns: Record<string, Record<string, number>>;
  mineByEntry: Record<string, CorrectionView>;
  anyOpen: boolean;
  signature: JudgeSignature | null;
  signed: number;
  judgeCount: number;
  /** False before migration 021, which keeps signatures. */
  canSign: boolean;
  /** The ties in the ranking, highest place first: every one is broken (by a corrected score) before anyone signs. */
  ties: DeliberationTie[];
  /** This judge is the chair. */
  isChair: boolean;
  /** The chair's name, for the other judges. */
  chairName: string | null;
  /**
   * Where each entry stands overall, when the organizer lets judges see it (judgesSeeRanking): rank and average as the
   * results will show them, ties broken as the chair broke them. Never another judge's score. Null otherwise.
   */
  ranking: DeliberationRank[] | null;
  /** A pageant sub-activity's (or part's) deliberation: its name. Missing for an event's. */
  part?: string;
};

/** An entry's place in the overall ranking, as the judges see it in the deliberation. */
export type DeliberationRank = { id: string; rank: number | null; number: number; name: string; average: string };

/**
 * A tie in the ranking, as the judges see it in the deliberation: the place the entries share, the entries (no scores;
 * `mine`: this judge scored it, so can correct it), how far a score has to move to change the average shown (when it's
 * more than a step of what they type), and, for an activity whose chair put it in order before ties were broken by
 * corrections, that order and why.
 */
export type DeliberationTie = {
  key: string;
  place: number;
  entries: { id: string; name: string; number: number; mine: boolean }[];
  step: string | null;
  broken: { order: string[]; reason: string; by: string | null } | null;
  /** A tie in a special award rather than the ranking: the award, and the criteria it adds up. */
  award?: { name: string; criteria: string[] };
};

const DIGITS: Key[] = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
const NETWORK_ERROR = "The score didn’t save. Check your connection and try again.";
/** Waits before sending a score again after it didn't reach the server. */
const RESEND_DELAYS_MS = [1_500, 4_000];

/**
 * Send a confirmed score. One that didn't reach the server goes again, a little later each time, before the judge is
 * asked: the server knows a score sent twice. Not after one that waited out its whole time limit: the judge would wait
 * too long.
 */
async function sendScore(score: { entry: Entry; typed: string | Record<string, string> }, roundId: string | null): Promise<ActionResult> {
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    const result = await submitScore(score.entry.id, score.typed, roundId).catch(() => null);
    if (result) return result;
    if (attempt >= RESEND_DELAYS_MS.length || Date.now() - started >= ACTION_TIMEOUT_MS - 1_000) break;
    await new Promise((resolve) => setTimeout(resolve, RESEND_DELAYS_MS[attempt] * (0.8 + Math.random() * 0.4)));
  }
  reportProblem("score_unreachable");
  return { ok: false, error: NETWORK_ERROR };
}
/** Error red that stays readable on the navy panels. */
const ERROR_TEXT = "text-danger-soft";
const ERROR_RING = "ring-3 ring-danger-soft";
/**
 * The readout, keypad and main button, held at the bottom of the screen (see .keypad-dock in globals.css). On a phone
 * it sits there even when everything fits, where a thumb reaches.
 */
const DOCK = "keypad-dock max-md:mt-auto";
/** From 1024px the keypad sits beside the entry instead, nothing held anywhere: there's room for it all. */
const DOCK_BESIDE = "lg:static lg:bg-none lg:pt-0 lg:pb-5";
/** How long a correction vote's answers wait after it opens, so a tap meant for what was under it can't cast the vote. */
const VOTE_ARM_MS = 600;

/** Marks a criterion with a guide for judges. */
function GuideIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={`size-4 shrink-0 ${className}`} aria-hidden>
      <circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10 9v4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="10" cy="6.4" r="1" fill="currentColor" />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg viewBox="0 0 20 20" className="mr-1.5 inline size-4 -translate-y-px" aria-hidden>
      <path d="M10 2.5l8 14H2l8-14z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M10 8v3.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="10" cy="14.2" r="1" fill="currentColor" />
    </svg>
  );
}

/**
 * What submitting means, said before it's done: a confirmed score goes in at once, and it's final. With live scoring
 * (an event's, or a pageant sub-activity whose results are live: see showingBoard), in front of the audience too.
 */
const scoreNote = (activity: Activity) =>
  activity.liveScoring ? "Once you submit it, it’s final, and it shows on the live results at once." : "Once you submit it, it’s final.";

/** A judge's own score as they think of it: the score, or criteria points out of 100. */
function myScoreText(value: number, activity: Activity): string {
  return activity.scoringMode === "criteria" ? `${formatScore(value, activity.decimals)} / 100` : formatScore(value, activity.decimals);
}

/**
 * Who decides a judge's corrections: the judge themself (an event without live scoring: theirs to make, with a reason),
 * or in a pageant the other judges on their panel, or the organizer for a judge alone on it.
 */
export type CorrectionDecider = "self" | "judges" | "organizer";

/**
 * Score corrections on this judge's screen: the ones waiting for their vote (oldest first), their own latest one on the
 * entry on screen, and who decides theirs.
 */
export type Corrections = {
  toVote: CorrectionView[];
  mine: CorrectionView | null;
  /** At their own pace (see atOwnPace): their latest correction on each entry, for whichever they open. */
  mineByEntry?: Record<string, CorrectionView>;
  decides: CorrectionDecider;
};

/**
 * A score the judge has confirmed, on its way to the server. `typed`: what the keypad sends (the score, or each
 * criterion's points).
 */
type PendingScore = { entry: Entry; typed: string | Record<string, string>; value: number };
/** What a keypad needs to hand over a confirmed score, and to know whether one is on its way or failed. */
type Submission = {
  submit: (entry: Entry, typed: PendingScore["typed"], value: number) => void;
  /** Whether anything is typed on the keypad: a correction vote waits until it's submitted or cleared. */
  typing: (typing: boolean) => void;
  /** A score for this entry is on its way. */
  busy: boolean;
  /** Why this entry's last score didn't save. */
  error: string | null;
};

/** `id`: a fresh one for each message, so one that replaces another starts its time (and its fade out) again. */
type PanelToast = { content: React.ReactNode; entryId?: string; id: number };
let toastCount = 0;
const ToastContext = createContext<[PanelToast | null, (toast: PanelToast | null) => void]>([null, () => {}]);

/**
 * Holds the judge's short message (a score saved, a vote cast) above the panel. The panel starts afresh for each
 * sub-activity and part (see the judge page), so a score saved as the screen moves on to a candidate's next part
 * still says so there.
 */
export function ToastKeeper({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<PanelToast | null>(null);
  // Each message stays a few seconds from when it's shown; a newer one starts the time again. Its fade out (.judge-toast)
  // starts just before this removes it: keep the two in step. Away from the screen, it waits, and shows afresh on return.
  useEffect(() => {
    if (!toast) return;
    const timer = document.hidden ? undefined : setTimeout(() => setToast(null), 3500);
    const onVisibility = () => {
      clearTimeout(timer);
      if (!document.hidden) setToast((t) => t && { ...t, id: ++toastCount });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [toast]);
  return <ToastContext value={[toast, setToast]}>{children}</ToastContext>;
}

/**
 * The judge's screen. Nothing opens until the organizer approves this device. After that the organizer
 * decides which entry is judged and when: judges only ever see the entry on screen, and wait in between.
 */
// A device waiting for approval checks every few seconds even when realtime is down, so the organizer's
// approval lands on the judge's screen right away. Other judge screens check a little less often.
const PENDING_POLL_MS = 2_500;
const JUDGE_POLL_MS = 5_000;

export function ScoringPanel({
  activity,
  judge,
  entries,
  myScores,
  notes,
  breakdown,
  corrections,
  deliberation,
  deliberationReady,
  gate,
  panel,
  chairMoves = null,
  round,
  serverNow,
  offPanel = false,
  segmentFresh = null,
  assistance,
  ownBreakdowns,
  parts = null,
  reviewParts = null,
  cutTie = null,
}: Props) {
  const pageant = activity.kind === "pageant";
  // The chair's tie as last shown, by who's tied: a corrected score can change who's tied, or end the tie, and the card
  // then says so (what changed, or that there's no tie any more) rather than starting over, or going, without a word.
  const tieShown = cutTie ? `${cutTie.roundId}:${cutTie.ties.map((t) => t.key).join("|")}:${cutTie.confirmed}` : null;
  const [lastTie, setLastTie] = useState({ shown: tieShown, tie: cutTie });
  const [tieChangedFrom, setTieChangedFrom] = useState<CutTieView | null>(null);
  const [tieSettled, setTieSettled] = useState<CutTieView | null>(null);
  if (lastTie.shown !== tieShown) {
    const was = lastTie.tie && !lastTie.tie.confirmed ? lastTie.tie : null;
    setTieChangedFrom(was && cutTie && !cutTie.confirmed && was.roundId === cutTie.roundId ? was : null);
    setTieSettled(was && !cutTie ? was : null);
    // The last tie shown is kept through a moment with none (scores being entered again), so what changed is still said.
    setLastTie({ shown: tieShown, tie: cutTie ?? lastTie.tie });
  }
  // Once they've sent picks for the changed tie, it's no longer news.
  if (tieChangedFrom && cutTie?.sent) setTieChangedFrom(null);
  // A sub-activity whose LED wall shows its criteria totals out of 10 (see wallBoard): what a total shows as there.
  const wall: WallText =
    round?.ledOutOfTen && activity.scoringMode === "criteria" && activity.criteriaDisplay !== "ten"
      ? (total) => {
          const ten = { ...activity, criteriaDisplay: "ten" as const };
          return wallText(scoreText(total, ten), ten);
        }
      : null;
  // Still over realtime once judging has ended: deliberating again, or reopening, brings the judges straight back.
  // Judges score at about the same moment, and each score is a change: at most one refresh every 1.5 seconds turns a
  // panel's burst of scores into one page render per screen rather than one per score.
  const status = useLiveRefresh(activity.id, { pollMs: gate.status === "pending" ? PENDING_POLL_MS : JUDGE_POLL_MS, minGapMs: 1_500 });
  // Scores confirmed by the server but not yet in the refreshed page, so the keypad doesn't flash back. Once the page
  // has a score, its value wins: a correction can change it.
  const [justSaved, setJustSaved] = useState<Map<string, number>>(() => new Map());
  // With criteria, the points behind each of those scores: a correction asked for before the page has them starts from these.
  const [justSavedPoints, setJustSavedPoints] = useState<Map<string, Record<string, number>>>(() => new Map());
  const scores = new Map([...justSaved, ...myScores.map((s) => [s.entryId, s.value] as const)]);
  // At their own pace (see atOwnPace), the judge picks the entry: the one they chose from their scores, or else the first
  // they haven't scored. Otherwise the organizer (or the chair) decides, and the entry on screen is theirs.
  const ownPace = atOwnPace(activity) && activity.sessionState === "live";
  const [chosen, setChosen] = useState<string | null>(null);
  const nextUnscored = entries.find((e) => !scores.has(e.id)) ?? null;
  const pick = chosen && entries.some((e) => e.id === chosen) ? chosen : (nextUnscored?.id ?? null);
  // Before its deliberation, an event without live scoring lets a judge score again any entry they've scored, with no
  // reason asked (see rescore). Not at their own pace, they open one from their scores (`reopened`) and come back after.
  const rescoring = !pageant && !activity.liveScoring && activity.sessionState === "live" && gate.status === "approved" && !offPanel;
  const [reopened, setReopened] = useState<string | null>(null);
  const reopenedId = rescoring && !ownPace && reopened && reopened !== activity.currentEntryId && scores.has(reopened) ? reopened : null;
  const reopen = (entryId: string) => setReopened(entryId === activity.currentEntryId ? null : entryId);
  // Off the panel of the sub-activity on screen: nothing to score until their part comes up.
  const view: JudgeView = offPanel
    ? { kind: "waiting" }
    : judgeView(ownPace ? { ...activity, currentEntryId: pick } : reopenedId ? { ...activity, currentEntryId: reopenedId } : activity, entries, scores);
  // Candidate by candidate: the parts still to score the candidate shown in, besides the one in hand.
  const partsLeft = parts ? parts.list.filter((p) => !p.scored && p.id !== round?.id) : null;
  // An event in parts at their own pace: the next part they haven't scored every entry in, besides the one in hand.
  const nextPart = ownPace && reviewParts ? (reviewParts.list.find((p) => !p.done && p.id !== reviewParts.current) ?? null) : null;
  // A short message at the top: a score saved (`entryId`), a vote cast. ToastKeeper holds it, above the panel.
  const [toast, setToast] = use(ToastContext);
  const approved = gate.status === "approved";

  const showToast = (content: React.ReactNode, entryId?: string) => setToast({ content, entryId, id: ++toastCount });
  const onSaved = (entry: Entry, value: number, typed: PendingScore["typed"]) => {
    setJustSaved((m) => new Map(m).set(entry.id, value));
    // At their own pace, on to the next entry they haven't scored.
    if (ownPace) setChosen(null);
    const points = typeof typed === "string" ? null : parseBreakdown(typed, activity.criteria, activity.decimals);
    if (points?.ok) setJustSavedPoints((m) => new Map(m).set(entry.id, points.breakdown));
    showToast(
      <span className="block truncate">
        Saved <span className="tabular">{myScoreText(value, activity)}</span> for {entry.name}
      </span>,
      entry.id,
    );
  };

  // A confirmed score goes at once. It's sent from here rather than the keypad, so it still goes (and a failure is still
  // shown) if the organizer moves on meanwhile; to the sub-activity it was given in, even as judges move to the next.
  const [pending, setPending] = useState<PendingScore | null>(null);
  const [failed, setFailed] = useState<{ entry: Entry; error: string } | null>(null);
  const send = async (score: PendingScore) => {
    setFailed(null);
    setPending(score);
    const result = await sendScore(score, round?.id ?? null);
    setPending(null);
    if (result.ok) onSaved(score.entry, score.value, score.typed);
    else setFailed({ entry: score.entry, error: result.error });
  };
  // The entry whose keypad has a score typed on it (not yet submitted).
  const [typingFor, setTypingFor] = useState<string | null>(null);
  const submission = (entry: Entry): Submission => ({
    submit: (e, typed, value) => void send({ entry: e, typed, value }),
    typing: (typing) => setTypingFor((t) => (typing ? entry.id : t === entry.id ? null : t)),
    busy: pending?.entry.id === entry.id,
    error: failed?.entry.id === entry.id ? failed.error : null,
  });

  const currentId = approved && (view.kind === "scoring" || view.kind === "scored") ? view.entry.id : null;
  // The points behind the score on screen (criteria): the page's, or, until it has them, the ones just saved here.
  const pointsOnScreen = view.kind === "scored" ? ((ownPace || reopenedId ? ownBreakdowns?.[view.entry.id] : breakdown) ?? justSavedPoints.get(view.entry.id) ?? null) : null;
  // Correcting a score: the keypad comes back, starting from what they gave. While judging, the entry on screen; in the
  // deliberation, any entry they choose.
  const [correctingFor, setCorrectingFor] = useState<string | null>(null);
  const deliberating = view.kind === "deliberation" && !!deliberation;
  // Once the first entry is shown, and while the session runs, the entry and the keypad have the whole screen: the top
  // bar steps aside until a tap brings it back (and stays while the connection's lost, which it says), and a tablet or
  // laptop goes full screen.
  const [underway, setUnderway] = useState(false);
  const running = approved && activity.sessionState === "live";
  if (running && !underway && (view.kind === "scoring" || view.kind === "scored")) setUnderway(true);
  const immersive = underway && running && !deliberating && status !== "offline";
  const bar = useBarOnTap(immersive);
  useFullScreenOnBigScreen(underway && running);
  // Judging, with scores to count (and list): not waiting for approval, off the panel, or deliberating.
  const counting = approved && !offPanel && !deliberating;
  const correctingEntry = (() => {
    if (!corrections || !correctingFor) return null;
    if (view.kind === "scored" && correctingFor === view.entry.id) return { entry: view.entry, number: view.number, value: view.value, points: pointsOnScreen };
    const index = entries.findIndex((e) => e.id === correctingFor);
    const value = scores.get(correctingFor);
    if (!deliberating || index < 0 || value === undefined) return null;
    return { entry: entries[index], number: entries[index].number ?? index + 1, value, points: deliberation.breakdowns[correctingFor] ?? null };
  })();
  const correcting = !!correctingEntry;
  // A saved score's card says it went in, so its toast is only heard. Seen once the organizer has moved on from it.
  const toastQuiet = !!toast?.entryId && view.kind === "scored" && view.entry.id === toast.entryId && !correcting;
  const idle: Submission = { submit: () => {}, typing: () => {}, busy: false, error: null };

  // Another judge's correction can't be put off, but it waits while this judge is typing a score, sending one, or
  // correcting their own: over the keypad, a tap meant for a digit could cast the vote.
  const [votedIds, setVotedIds] = useState<Set<string>>(() => new Set());
  const toVote = corrections?.toVote.filter((c) => !votedIds.has(c.id)) ?? [];
  const busyScoring = !!pending || !!correcting || (view.kind === "scoring" && typingFor === view.entry.id);
  const onVoted = (c: CorrectionView, agree: boolean) => {
    setVotedIds((ids) => new Set(ids).add(c.id));
    showToast(
      c.valuesHidden ? (
        agree ? (
          <>You agreed to {c.judgeName}’s correction.</>
        ) : (
          <>You disagreed, so {c.judgeName}’s score stays as it was.</>
        )
      ) : agree ? (
        <>
          You agreed to change {c.judgeName}’s score to <span className="tabular whitespace-nowrap">{c.to}</span>.
        </>
      ) : (
        <>
          You disagreed, so {c.judgeName}’s score stays <span className="tabular whitespace-nowrap">{c.from}</span>.
        </>
      ),
    );
  };

  // Notes on the entry on screen: beside the keypad on a wide screen, under the entry's name otherwise. Notes saved here
  // are remembered until the refreshed page has them.
  const [savedNotes, setSavedNotes] = useState<Map<string, string>>(() => new Map());
  const noteStore: NoteStore | null =
    notes && approved && !offPanel
      ? { get: (id) => savedNotes.get(id) ?? notes[id] ?? "", stored: (id, body) => setSavedNotes((m) => new Map(m).set(id, body)) }
      : null;
  // The judge's scores, listed: at their own pace each entry opens; before the deliberation each scored one does, to
  // score it again; with notes, the start of each entry's note under its name.
  const listProps = {
    entries,
    scores,
    currentId,
    decimals: activity.decimals,
    onPick: ownPace ? setChosen : rescoring ? reopen : undefined,
    canPick: ownPace ? undefined : (id: string) => scores.has(id),
    notes: noteStore?.get,
  };
  const wide = useWideScreen();
  const noteEntry = view.kind === "scoring" || view.kind === "scored" ? view.entry : null;
  const inlineNotes = noteStore && noteEntry && !wide ? <NotesInline key={noteEntry.id} entry={noteEntry} notes={noteStore} /> : null;
  // A pageant sub-activity's timer, or an event's: green while judges can score, yellow as it's about to close, red once
  // it has (and the keypad can't submit until the organizer gives more time).
  const timerSeconds = round ? round.timerSeconds : eventTimer(activity);
  const timer = useScoringTimer(view.kind === "scoring" ? activity.scoringClosesAt : null, timerSeconds, serverNow);
  const timerBar = timer && timerSeconds && (
    // From 1024px, a banner across both columns (the entry's and the keypad's), not held at the top.
    <div className="timer-dock lg:static lg:col-span-2">
      <TimerBar
        state={timer}
        timerSeconds={timerSeconds}
        closingHint="Submit your score now."
        closedHint="Ask the organizer to reopen scoring."
        onColour
        // With criteria the column is long: a slimmer bar, held at the top while the criteria scroll under it.
        compact={activity.scoringMode === "criteria"}
      />
    </div>
  );
  // The screen takes a deep shade of the timer's colour while it runs on the keypad (see .judge-screen); navy otherwise.
  const timerColour = timer && approved && !(correctingEntry && corrections) && !deliberating ? timer.phase : undefined;

  return (
    <div className="judge-screen relative flex h-dvh flex-col text-mint" data-timer={timerColour} onPointerDown={bar.onPointerDown}>
      {/*
        On a phone, two lines: who and what (the judge's name, the activity and where) in full, then the count and controls.
        A pageant's is one thin line at any size, so the candidate and the keypad have the screen: what's being judged
        and how many of its candidates this judge has scored, which opens their scores (there's no list beside the keypad).
      */}
      <header
        className={`judge-header flex items-center gap-x-3 border-b border-oxford px-4 sm:px-6 ${pageant ? "py-2" : "flex-wrap gap-y-2 py-3 sm:flex-nowrap"} ${immersive ? "judge-bar-away" : "relative"}`}
        data-shown={bar.shown || undefined}
      >
        {pageant ? (
          // With a sub-activity on screen, its count opens the judge's scores; before the start and between
          // sub-activities there's nothing to count, and the judge's name says whose screen it is.
          counting && round ? (
            <ScoresSheet
              title={`Your scores${round ? ` in ${round.name}` : ""}`}
              scored={scores.size}
              total={entries.length}
              className="-ml-2 flex min-h-11 min-w-0 items-center gap-2 rounded-xl px-2 py-0.5 text-left hover:bg-oxford"
              label={
                <>
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{round?.name ?? activity.name}</span>
                    <span className="tabular block truncate text-sm text-powder">
                      <span className="font-bold text-mint">{scores.size}</span> of {entries.length} scored
                      <span className="sr-only">. Show your scores</span>
                    </span>
                  </span>
                  <svg viewBox="0 0 16 16" className="size-4 shrink-0 text-powder" aria-hidden>
                    <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </>
              }
            >
              <ScoreList {...listProps} />
            </ScoresSheet>
          ) : (
            <div className="min-w-0">
              <p className="truncate font-semibold">{round?.name ?? activity.name}</p>
              <p className="truncate text-sm text-powder">{judge.name}</p>
            </div>
          )
        ) : (
          <>
            {/* On a phone the judge's own photo gives way to their name. */}
            <Avatar name={judge.name} src={judge.photoUrl} size={44} className="judge-header-photo max-sm:hidden" />
            <div className="min-w-0 max-sm:basis-full">
              <p className="truncate font-semibold">{judge.name}</p>
              <p className="truncate text-sm text-powder">
                {activity.name}
                {round && ` · ${round.name}`}
                {/* Where it happens, so a judge in a breakout room knows they're in the right one. */}
                {activity.location && ` · ${activity.location}`}
              </p>
            </div>
          </>
        )}
        {/* On a very narrow screen (a phone zoomed in) the controls wrap rather than push Sign out off the side. */}
        <div className={`ml-auto flex items-center gap-2.5 ${pageant ? "shrink-0 sm:gap-4" : "max-sm:w-full max-sm:flex-wrap max-sm:justify-end max-sm:gap-y-2 sm:gap-6"}`}>
          {counting && !pageant && (
            <>
              <p className="judge-count tabular hidden text-powder md:block">
                <span className="font-bold text-mint">{scores.size}</span> of {entries.length} scored
              </p>
              {/* Narrower, the list isn't beside the keypad: the count opens it. */}
              <ScoresSheet title={`Your scores${round ? ` in ${round.name}` : ""}`} scored={scores.size} total={entries.length}>
                <ScoreList {...listProps} />
              </ScoresSheet>
            </>
          )}
          <LiveStatusBadge status={status} className={`whitespace-nowrap text-mint ${pageant ? "" : "max-sm:ml-auto"}`} compact />
          {assistance && gate.status !== "revoked" && <AssistButton current={assistance.current} />}
          {approved ? (
            // Signing out revokes this device, so judging can't carry on here without the organizer: asked first, as a
            // stray tap mid-show would stall the panel.
            <ConfirmDialog
              triggerLabel={signOutLabel}
              triggerClassName={SIGN_OUT}
              title="Sign out of judging?"
              confirmLabel="Sign out"
              tone="danger"
              onConfirm={async () => {
                await leavePortal();
              }}
            >
              To judge again, you’ll need your judge code and the organizer’s approval.
            </ConfirmDialog>
          ) : (
            <form action={leavePortal}>
              <button className={SIGN_OUT}>{signOutLabel}</button>
            </form>
          )}
        </div>
        {/* The judge's count as a hairline along the header's foot; the "of … scored" beside it says it in words. */}
        {counting && (!pageant || round) && entries.length > 0 && (
          <progress aria-hidden className="progress progress-on-navy absolute inset-x-0 bottom-0 h-0.5 rounded-none" value={scores.size} max={entries.length} />
        )}
      </header>
      {assistance && <AssistStatus current={assistance.current} />}
      {/* While judging, turning a phone or tablet away from its judge hides the screen (unless turned off in Settings). */}
      <PrivacyScreen
        active={activity.privacyScreen && approved && (activity.sessionState === "live" || activity.sessionState === "deliberation")}
        // Offered in full while the judge waits, as a one-line chip once they've scored, and not at all on the keypad,
        // which needs the room.
        offer={view.kind === "scoring" ? "none" : view.kind === "scored" || deliberating ? "chip" : "full"}
      />

      <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
        {/* A short message (a score saved, a vote cast), just under the header so the judge's name and count stay in view. */}
        {toast && (
          <p role="status" className={toastQuiet ? "sr-only" : "absolute inset-x-4 top-3 z-10 mx-auto max-w-md"}>
            {/* Drawn afresh for each message (the region itself stays), so its tick draws and its fade out restarts. */}
            <span
              key={toast.id}
              className="judge-toast flex items-center gap-2 rounded-xl bg-mint px-4 py-3.5 font-semibold text-prussian shadow-lg shadow-prussian/40"
            >
              <svg viewBox="0 0 16 16" className="toast-tick size-5 shrink-0 text-regal" aria-hidden>
                <path pathLength={1} d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="min-w-0 text-balance">{toast.content}</span>
            </span>
          </p>
        )}
        {counting && !pageant && (
          <aside aria-label="Your scores" className="judge-scores-aside hidden shrink-0 border-oxford md:block md:w-72 md:overflow-y-auto md:border-r lg:w-80">
            <h2 className="px-6 pt-5 pb-2 text-sm font-semibold text-powder">Your scores{round && ` in ${round.name}`}</h2>
            <ScoreList {...listProps} />
          </aside>
        )}

        <main className="judge-main flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pt-5 sm:px-8 md:justify-center-safe">

          {/* A correction waits for this judge's vote, held until they're done here: said, so it doesn't surprise them. */}
          {busyScoring && toVote.length > 0 && (
            <p role="status" className="mb-4 flex w-full max-w-md items-start gap-2 text-sm text-powder lg:max-w-lg">
              <GuideIcon className="mt-0.5" />
              <span>
                {toVote[0].judgeName} asks to correct a score. You’ll vote once {correcting ? "your correction is done" : "your score is in"}.
              </span>
            </p>
          )}

          {/* A score that didn't save after the organizer had moved on: its keypad is gone, so it's said here. */}
          {failed && failed.entry.id !== currentId && (
            <p role="alert" className={`mb-4 w-full max-w-md rounded-xl border border-danger-soft px-4 py-3 font-semibold lg:max-w-lg ${ERROR_TEXT}`}>
              <WarningIcon />
              Your score for {failed.entry.name} didn’t save. {failed.error}
            </p>
          )}

          {/* An entry reopened from their scores: which one is on screen meanwhile, and the way back to it. */}
          {reopenedId && <BackToScreen entry={entries.find((e) => e.id === activity.currentEntryId) ?? null} scored={scores.has(activity.currentEntryId ?? "")} onBack={() => {
            setReopened(null);
            setCorrectingFor(null);
          }} />}

          {approved && parts && (view.kind === "scoring" || view.kind === "scored") && view.entry.id === parts.entryId && (
            // A judge of one part (see onPanel) has nothing to pick between.
            parts.list.length > 1 && <PartsStrip parts={parts} current={round?.id ?? null} />
          )}
          {approved && ownPace && reviewParts && reviewParts.list.length > 1 && !correctingEntry && <ReviewPartsStrip parts={reviewParts} />}

          {!approved ? (
            <DeviceGateCard gate={gate} />
          ) : correctingEntry && corrections ? (
            (() => {
              const { entry, number } = correctingEntry;
              const tied = !!deliberation?.ties.some((t) => !t.broken && t.entries.some((e) => e.id === entry.id));
              const fix: Correcting = {
                from: correctingEntry.value,
                fromBreakdown: correctingEntry.points,
                decides: corrections.decides,
                rescore: rescoring,
                roundId: round?.id ?? null,
                reasons: rescoring ? undefined : deliberating ? (tied ? [TIE_REASON, ...CORRECTION_REASONS] : CORRECTION_REASONS) : undefined,
                onDone: (message) => {
                  setCorrectingFor(null);
                  if (message) showToast(message);
                },
              };
              return activity.scoringMode === "criteria" ? (
                <CriteriaKeypad key={`${entry.id}-fix`} activity={activity} entry={entry} number={number} submission={idle} correcting={fix} showcase={pageant} wall={wall} />
              ) : (
                <Keypad key={`${entry.id}-fix`} activity={activity} entry={entry} number={number} submission={idle} correcting={fix} showcase={pageant} />
              );
            })()
          ) : deliberating ? (
            <>
              {reviewParts && reviewParts.list.length > 1 && <ReviewPartsStrip parts={reviewParts} />}
              <DeliberationView
              activity={activity}
              entries={entries}
              scores={scores}
              deliberation={deliberation}
              decides={corrections?.decides ?? "self"}
              canCorrect={!!corrections}
              notes={noteStore}
              onCorrect={setCorrectingFor}
            />
            </>
          ) : view.kind === "scoring" ? (
            activity.scoringMode === "criteria" ? (
              <CriteriaKeypad
                key={view.entry.id}
                activity={activity}
                entry={view.entry}
                number={view.number}
                notes={inlineNotes}
                submission={submission(view.entry)}
                timer={timerBar}
                closed={timer?.phase === "closed"}
                showcase={pageant}
                wall={wall}
              />
            ) : (
              <Keypad
                key={view.entry.id}
                activity={activity}
                entry={view.entry}
                number={view.number}
                notes={inlineNotes}
                submission={submission(view.entry)}
                timer={timerBar}
                closed={timer?.phase === "closed"}
                showcase={pageant}
              />
            )
          ) : (
            // A tie to break widens the column from 640px, so the tied candidates' photos can stand side by side.
            <div className={`my-auto flex w-full max-w-md flex-col items-center pb-5 ${cutTie ? "sm:max-w-2xl" : "lg:max-w-lg"}`}>
              <WaitingCard
                // While a tie is the chair's to break, the screen's heading names it (and the part it's after).
                // A tie that's since settled keeps the screen until the chair has read it (OK), as the tie had it.
                folded={
                  cutTie
                    ? `${round ? `${round.name}: ` : ""}tie ${cutTie.final ? "in the final placements" : `at the Top ${cutTie.size}`}`
                    : tieSettled
                      ? `${round ? `${round.name}: ` : ""}no tie ${tieSettled.final ? "in the final placements" : `at the Top ${tieSettled.size}`} any more`
                      : null
                }
                view={view}
                judge={judge}
                activity={activity}
                round={round}
                scoredCount={scores.size}
                entryCount={entries.length}
                points={
                  pointsOnScreen && activity.scoringMode === "criteria"
                    ? activity.criteria.flatMap((c) => (pointsOnScreen[c.id] === undefined ? [] : [{ id: c.id, name: c.name, points: pointsOnScreen[c.id], max: c.max }]))
                    : null
                }
                movesEntries={!!panel && !ownPace && !reopenedId}
                reopened={!!reopenedId}
                timerSeconds={timerSeconds}
                ownPace={ownPace}
                offPanel={offPanel}
                segmentFresh={segmentFresh}
                partsLeft={reopenedId ? null : partsLeft}
                nextPart={nextPart?.name ?? null}
                wall={wall}
                correction={
                  corrections && view.kind === "scored" ? (
                    <CorrectionStatus
                      mine={ownPace || reopenedId ? (corrections.mineByEntry?.[view.entry.id] ?? null) : corrections.mine}
                      decides={corrections.decides}
                      rescore={rescoring}
                      onAsk={() => setCorrectingFor(view.entry.id)}
                    />
                  ) : null
                }
              />
              {/* Candidate by candidate: on to the next part they haven't scored this candidate in. */}
              {parts && !reopenedId && view.kind === "scored" && partsLeft?.[0] && (
                <Link
                  href={`?part=${partsLeft[0].id}&for=${parts.entryId}`}
                  replace
                  scroll={false}
                  className="btn mt-6 h-14 w-full bg-mint text-lg text-prussian hover:bg-white"
                >
                  <span className="truncate">Next: {partsLeft[0].name}</span>
                </Link>
              )}
              {/* An event in parts at their own pace: every entry scored in this part, on to the next. */}
              {nextPart && view.kind === "waiting" && (
                <Link href={`?part=${nextPart.id}`} replace scroll={false} className="btn mt-6 h-14 w-full bg-mint text-lg text-prussian hover:bg-white">
                  <span className="truncate">Next: {nextPart.name}</span>
                </Link>
              )}
              {/* At their own pace: on to the next entry they haven't scored, from one they came back to. */}
              {ownPace && view.kind === "scored" && nextUnscored && (
                <button type="button" onClick={() => setChosen(null)} className="btn mt-6 h-14 w-full bg-mint text-lg text-prussian hover:bg-white">
                  <span className="truncate">Next: {nextUnscored.name}</span>
                </button>
              )}
              {/* Keyed by its ties: if they change (a corrected score), the chair starts again on the new ones. */}
              {cutTie && <ChairBreaksTie key={`${cutTie.roundId}:${cutTie.ties.map((t) => t.key).join("|")}`} cut={cutTie} changedFrom={tieChangedFrom} />}
              {!cutTie && tieSettled && <TieSettled cut={tieSettled} onDone={() => setTieSettled(null)} />}
              {ownPace && panel && (view.kind === "waiting" || view.kind === "scored") && <ChairStartsDeliberation ready={deliberationReady} />}
              {/* While a tie waits for the chair, its card stands alone: everyone has scored, there's nothing to move on to. So
                  does the news that it settled, until they've read it: Previous beside it would be a step back from news. */}
              {!ownPace && !reopenedId && panel && !cutTie && !tieSettled && (view.kind === "waiting" || view.kind === "scored") && !(pageant && !round) && (
                <EntryControls
                  activity={activity}
                  entries={entries}
                  deliberationReady={deliberationReady}
                  // The chair's own score counts as soon as it's saved here, before the refreshed page has it.
                  // Candidate by candidate, once it's their last part.
                  panel={view.kind === "scored" && !partsLeft?.length ? panel.map((j) => (j.id === judge.id ? { ...j, scored: true } : j)) : panel}
                />
              )}
              {view.kind === "scored" && inlineNotes && <div className="mt-6 w-full">{inlineNotes}</div>}
            </div>
          )}
        </main>
        {noteStore && wide && !deliberating && <NotesBeside entry={noteEntry} notes={noteStore} />}
      </div>
      {/* A score goes in at once, and the Saved message says so: nothing in between unless the network keeps it waiting. */}
      {pending && <SlowSend key={pending.entry.id} pending={pending} shown={myScoreText(pending.value, activity)} />}
      {/* Another judge's correction waits for this judge's vote: it can't be put off, only held while they score. */}
      {!busyScoring && toVote.length > 0 && <CorrectionVote key={toVote[0].id} view={toVote[0]} onVoted={(agree) => onVoted(toVote[0], agree)} />}
      {chairMoves && activity.sessionState === "live" && (view.kind === "waiting" || view.kind === "scoring" || view.kind === "scored") && (
        <ChairIntro chair={chairMoves} />
      )}
    </div>
  );
}

/**
 * Over an entry the judge reopened from their scores: the entry on screen meanwhile (and whether it still needs their
 * score, said plainly, so it isn't missed), and the way back to it.
 */
function BackToScreen({ entry, scored, onBack }: { entry: Entry | null; scored: boolean; onBack: () => void }) {
  return (
    <div className="mb-4 flex w-full max-w-md items-center gap-3 rounded-xl bg-oxford py-1.5 pr-1.5 pl-4 lg:max-w-lg">
      <p className="min-w-0 flex-1 text-sm">
        {entry ? (
          <>
            <span className="font-semibold">{entry.name}</span> is on screen{scored ? "" : ", waiting for your score"}.
          </>
        ) : (
          "No entry is on screen."
        )}
      </p>
      <button type="button" onClick={onBack} className="btn btn-sm shrink-0 bg-mint text-prussian hover:bg-white">
        Back to it{entry && <span className="sr-only"> ({entry.name})</span>}
      </button>
    </div>
  );
}

/** The entries in running order with this judge's score for each: beside the keypad from 768px, in a sheet below. */
function ScoreList({
  entries,
  scores,
  currentId,
  decimals,
  onPick,
  canPick,
  notes,
}: {
  entries: Entry[];
  scores: Map<string, number>;
  currentId: string | null;
  decimals: Activity["decimals"];
  /**
   * At their own pace (see atOwnPace): each entry opens to score it, or to see the score given. Before the deliberation,
   * a scored one (`canPick`) opens to score it again.
   */
  onPick?: (entryId: string) => void;
  canPick?: (entryId: string) => boolean;
  /** The judge's note on each entry, the start of which shows under its name. */
  notes?: (entryId: string) => string;
}) {
  return (
    <ol className="space-y-1 px-3 pb-4">
      {entries.map((entry, i) => {
        const value = scores.get(entry.id);
        const current = entry.id === currentId;
        const pickable = !!onPick && (canPick?.(entry.id) ?? true);
        const note = notes?.(entry.id).trim().split("\n")[0];
        const row = `flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left ${current ? "bg-regal" : pickable ? "hover:bg-oxford" : ""}`;
        const content = (
          <>
            <span className={`tabular w-6 text-sm ${current ? "text-mint" : "text-powder"}`}>{entry.number ?? i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold">
                {entry.name}
                {current && <span className="sr-only"> (now judging)</span>}
              </span>
              {note && (
                <span className={`block truncate text-sm ${current ? "text-mint/80" : "text-powder"}`}>
                  <span className="sr-only">Your note: </span>
                  {note}
                </span>
              )}
            </span>
            {value !== undefined ? (
              <span className={`tabular text-sm font-semibold ${current ? "text-mint/80" : "text-powder"}`}>{formatScore(value, decimals)}</span>
            ) : (
              <span className="text-sm text-powder">
                <span aria-hidden>–</span>
                <span className="sr-only">Not scored</span>
              </span>
            )}
          </>
        );
        if (pickable) {
          return (
            <li key={entry.id}>
              <button
                type="button"
                aria-current={current ? "true" : undefined}
                onClick={(e) => {
                  onPick?.(entry.id);
                  // From the sheet on a phone: back to the keypad.
                  e.currentTarget.closest("dialog")?.close();
                }}
                className={row}
              >
                {content}
              </button>
            </li>
          );
        }
        return (
          <li key={entry.id} aria-current={current ? "true" : undefined} className={row}>
            {content}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Below 768px, the header's count ("1 of 3 scored") opens the judge's scores in a sheet from the bottom of the screen, so
 * they can compare as they go, as the list beside the keypad lets them on a wider screen. Said in words: "1/3" beside
 * "No. 3" reads like a place in the running order.
 */
function ScoresSheet({
  title,
  scored,
  total,
  label,
  className = "judge-count-button tabular flex h-11 shrink-0 items-center rounded-full border border-oxford px-3.5 text-sm whitespace-nowrap text-powder hover:bg-oxford hover:text-mint md:hidden",
  children,
}: {
  title: string;
  scored: number;
  total: number;
  /**
   * What opens it, in place of the count (a pageant's header: what's being judged, over the count), with its look. It
   * ends its name with ". Show your scores", as the count does.
   */
  label?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  return (
    <>
      <button
        type="button"
        onClick={() => ref.current?.showModal()}
        aria-haspopup="dialog"
        className={className}
      >
        {label ?? (
          <span>
            <span className="font-bold text-mint">{scored}</span> of {total} scored
            <span className="sr-only">. Show your scores</span>
          </span>
        )}
      </button>
      <dialog
        ref={ref}
        aria-labelledby={titleId}
        // A tap on the dimmed page around the sheet closes it.
        onClick={(e) => e.target === ref.current && ref.current.close()}
        // A sheet from the bottom on a phone; a card in the middle of a tablet (a pageant's header opens it at any size).
        className="mx-0 mt-auto mb-0 max-h-[85dvh] w-full max-w-full overflow-y-auto rounded-t-3xl bg-prussian p-0 pb-2 text-mint shadow-2xl md:m-auto md:max-h-[80dvh] md:max-w-md md:rounded-3xl"
      >
        <div className="sticky top-0 flex items-center justify-between gap-3 bg-prussian px-6 pt-5 pb-3">
          <h2 id={titleId} className="font-semibold">
            {title}
          </h2>
          <button type="button" onClick={() => ref.current?.close()} className="btn btn-sm border border-oxford text-powder hover:bg-oxford hover:text-mint">
            Close
          </button>
        </div>
        {children}
      </dialog>
    </>
  );
}

/**
 * Another judge asks to change their score: this judge sees the score, the new one and the reason, and agrees or
 * disagrees. It can't be closed without a vote (Escape reopens it), and the vote is final. Once it's cast, `onVoted`
 * takes it off the screen.
 */
function CorrectionVote({ view, onVoted }: { view: CorrectionView; onVoted: (agree: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Focus starts on the question, so neither answer is one Enter away.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [pending, startTransition] = useTransition();
  const voted = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // The answers wake a moment after the dialog opens, so a tap already on its way (on the keypad that was there) can't
  // land on one of them.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    titleRef.current?.focus();
    const wake = setTimeout(() => setArmed(true), VOTE_ARM_MS);
    return () => clearTimeout(wake);
  }, []);
  const vote = (agree: boolean) =>
    startTransition(async () => {
      setError(null);
      const result = await voteOnCorrection(view.id, agree).catch(() => ({ ok: false as const, error: "Your vote didn’t go through. Check your connection and try again." }));
      if (!result.ok) {
        setError(result.error);
        return;
      }
      voted.current = true;
      ref.current?.close();
      onVoted(agree);
    });
  const where = view.roundName ? ` in ${view.roundName}` : "";
  const answer = "btn h-auto rounded-[1.75rem] min-h-14 flex-col gap-0 border-2 border-regal bg-white py-2 text-lg text-regal transition hover:bg-regal hover:text-mint";
  return (
    <dialog
      ref={ref}
      aria-labelledby="vote-title"
      aria-describedby="vote-rule"
      onCancel={(e) => e.preventDefault()}
      onClose={() => {
        if (!voted.current) ref.current?.showModal();
      }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(30rem,calc(100vw-2rem))] overflow-y-auto rounded-3xl bg-mint p-0 text-prussian shadow-2xl"
    >
      <div className="px-6 pt-6 pb-5">
        <h2 id="vote-title" ref={titleRef} tabIndex={-1} className="title-sm focus:outline-none">
          {view.judgeName} asks to change their score for No. {view.entryNumber} {view.entryName}
          {where}
        </h2>
        {!view.valuesHidden && <FromTo from={view.fromNumber} to={view.toNumber} />}
        {!view.valuesHidden && view.outOf100 && <p className="text-center text-sm text-prussian/75">out of 100</p>}
        {view.criteria.length > 0 && (
          <ol aria-label="Points for each criterion, before and after" className="mt-4 space-y-1 text-left">
            {view.criteria.map((c) => (
              <li key={c.name} className={`flex items-baseline gap-3 rounded-lg px-3 py-1.5 ${c.changed ? "bg-white font-semibold ring-1 ring-regal/40" : ""}`}>
                <span className="min-w-0 flex-1">{c.name}</span>
                <span className="tabular">
                  {c.changed ? (
                    <>
                      {c.from} <span aria-hidden>→</span>
                      <span className="sr-only"> to </span> {c.to}
                    </>
                  ) : (
                    c.to
                  )}
                </span>
              </li>
            ))}
          </ol>
        )}
        <blockquote className="mt-4 rounded-xl bg-white px-4 py-3 text-left">
          <p className="text-sm text-prussian/70">Why</p>
          <p className="mt-0.5 whitespace-pre-line">{view.reason}</p>
        </blockquote>
        <p id="vote-rule" className="mt-3 text-sm text-prussian/75">
          {view.valuesHidden && "Scores stay private, so you see only the reason. "}
          It changes only if every other judge agrees. Your vote is final and anonymous.
        </p>
        {error && (
          <p role="alert" className="mt-3 font-semibold text-danger">
            {error}
          </p>
        )}
      </div>
      {/* The two answers look alike, so neither reads as the one expected. */}
      <div className="grid grid-cols-2 gap-3 px-6 pb-6">
        <button type="button" disabled={!armed || pending} onClick={() => vote(false)} className={answer}>
          Disagree
          <span className="tabular text-sm font-normal">{view.valuesHidden ? "Keep their score" : `Keep ${view.from}`}</span>
        </button>
        <button type="button" disabled={!armed || pending} onClick={() => vote(true)} className={answer}>
          Agree
          <span className="tabular text-sm font-normal">{view.valuesHidden ? "Let them change it" : `Change to ${view.to}`}</span>
        </button>
      </div>
    </dialog>
  );
}

/**
 * Under a judge's submitted score: what they can do about it (correct it themself, or ask), their correction waiting for
 * votes (with Withdraw), or how their last one ended and what's left to do.
 */
function CorrectionStatus({
  mine,
  decides,
  onAsk,
  entryName,
  compact = false,
  rescore = false,
}: {
  mine: CorrectionView | null;
  decides: CorrectionDecider;
  onAsk: () => void;
  /** Before the deliberation (see rescore): the judge changes it, no reason asked. */
  rescore?: boolean;
  /** In a list of entries (the deliberation): which one, for screen readers. */
  entryName?: string;
  compact?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  if (mine?.status === "open") {
    return (
      <div className="mt-4 rounded-xl bg-oxford px-4 py-3 text-left">
        <p className="font-semibold">
          You asked to change it to <span className="tabular">{mine.to}</span>.
        </p>
        <p className="mt-1 text-sm text-powder">
          {mine.voters > 0
            ? `${mine.agreed} of ${mine.voters} ${mine.voters === 1 ? "judge has" : "judges have"} agreed. It changes only if ${mine.voters === 1 ? "they agree" : "all of them do"}.`
            : "Waiting for the organizer to approve it."}
        </p>
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              setError(null);
              const result = await withdrawCorrection(mine.id).catch(() => ({ ok: false as const, error: "That didn’t go through. Check your connection and try again." }));
              if (!result.ok) setError(result.error);
            })
          }
          className="btn btn-sm mt-3 border border-regal text-mint hover:bg-regal"
        >
          Withdraw correction
          {entryName && <span className="sr-only"> for {entryName}</span>}
        </button>
        {error && (
          <p role="alert" className={`mt-2 text-sm font-semibold ${ERROR_TEXT}`}>
            {error}
          </p>
        )}
      </div>
    );
  }
  return (
    <>
      {mine?.status === "approved" ? (
        <p className="mt-2 text-sm font-semibold">
          Corrected from <span className="tabular">{mine.from}</span>
          {mine.decidedBy === "judge" ? "." : mine.decidedBy === "organizer" ? ": the organizer approved it." : ": every other judge agreed."}
        </p>
      ) : (
        mine?.status === "rejected" && (
          <p className="mt-2 text-sm text-balance">
            Your correction to <span className="tabular">{mine.to}</span> wasn’t accepted{mine.decidedBy === "organizer" ? " by the organizer" : ": a judge disagreed"}.
          </p>
        )
      )}
      <button type="button" onClick={onAsk} className={`btn border border-regal text-mint hover:bg-regal ${compact ? "btn-sm mt-3" : "mt-4"}`}>
        {rescore ? "Change this score" : decides === "self" ? "Correct this score" : mine?.status === "rejected" ? "Ask again" : "Ask to correct this score"}
        {entryName && <span className="sr-only"> for {entryName}</span>}
      </button>
    </>
  );
}

/** How long a score can take to go in before the judge is shown it's on its way. */
const SLOW_SEND_MS = 700;

/**
 * A score goes in the moment it's confirmed, and "Saved" says so. Only if the network keeps it waiting does this come
 * up, quietly, so the judge knows it's on its way rather than lost.
 */
function SlowSend({ pending, shown }: { pending: PendingScore; shown: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_SEND_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!slow) return null;
  return (
    <div className="toast-in fixed inset-x-4 bottom-4 z-20 mx-auto max-w-md overflow-hidden rounded-2xl bg-mint text-prussian shadow-lg shadow-prussian/40 lg:max-w-lg">
      <p role="status" className="px-4 py-3">
        <span className="block font-semibold">Submitting…</span>
        <span className="block truncate text-sm text-prussian/75">
          <span className="tabular font-semibold text-prussian">{shown}</span> for {pending.entry.name}
        </span>
      </p>
      <div aria-hidden className="h-1.5 overflow-hidden bg-powder/40">
        <div className="send-sweep h-full w-1/3 bg-regal" />
      </div>
    </div>
  );
}

function WaitingDots() {
  return (
    <span aria-hidden className="mb-5 flex gap-2 text-powder">
      <span className="led-dot size-3 rounded-full bg-current" />
      <span className="led-dot size-3 rounded-full bg-current [animation-delay:.2s]" />
      <span className="led-dot size-3 rounded-full bg-current [animation-delay:.4s]" />
    </span>
  );
}

/** Until the organizer approves this device: a pairing code to read out, or a way to ask again. */
function DeviceGateCard({ gate }: { gate: Exclude<DeviceGate, { status: "approved" }> }) {
  if (gate.status === "pending") {
    return (
      <div role="status" className="my-auto flex w-full max-w-md flex-col items-center pb-5 text-center">
        <WaitingDots />
        <h1 className="judge-title">Waiting for the organizer to approve this device</h1>
        <p className="judge-lede mt-3">
          Read this code to the organizer. Scoring opens once they approve it.
        </p>
        <p className="tabular mt-6 rounded-2xl bg-oxford px-8 py-4 text-6xl font-bold tracking-[0.25em]">
          <span className="sr-only">Pairing code </span>
          <span className="-mr-[0.25em]">{gate.pairingCode}</span>
        </p>
        <p className="mt-3 text-sm text-powder">This device: {gate.label}</p>
      </div>
    );
  }
  return (
    <div role="status" className="my-auto flex w-full max-w-md flex-col items-center pb-5 text-center">
      <h1 className="judge-title">This device isn’t approved</h1>
      <p className="judge-lede mt-3">
        The organizer signed it out or approved another one for you. If you’re judging on this one, ask again.
      </p>
      <form action={requestApproval} className="mt-6">
        <button className="btn h-14 bg-mint px-6 text-lg text-prussian hover:bg-white">Ask for approval again</button>
      </form>
    </div>
  );
}

function WaitingCard({
  view,
  judge,
  activity,
  round,
  scoredCount,
  entryCount,
  movesEntries,
  timerSeconds,
  ownPace = false,
  offPanel,
  segmentFresh,
  partsLeft = null,
  nextPart = null,
  wall = null,
  correction,
  points,
  folded = null,
  reopened = false,
}: {
  /** An entry the judge reopened from their scores, to score it again before the deliberation. */
  reopened?: boolean;
  /**
   * The chair has a tie at a cut to break: it has the screen. Their own last score and the waiting words fold away (the
   * scores list in the header still has every score, to look at or correct); for screen readers the screen's heading
   * stays, this text: the tie.
   */
  folded?: string | null;
  /** The LED wall shows this sub-activity's totals out of 10: what the submitted score shows as there. */
  wall?: WallText;
  view: Exclude<JudgeView, { kind: "scoring" }>;
  /** Seconds judges get to score each entry once it's shown, or null with no timer: said while they wait. */
  timerSeconds: number | null;
  /** Scoring at their own pace (see atOwnPace): nothing to wait for but the other judges, before the deliberation. */
  ownPace?: boolean;
  /** Under a submitted score: asking for a correction, or how one stands (null before migration 019). */
  correction?: React.ReactNode;
  /** With criteria, the points behind the submitted score, when this screen has them. */
  points: CriterionPoints[] | null;
  judge: Judge;
  activity: Activity;
  round: Props["round"];
  /** The sub-activity on screen has its own judges. */
  offPanel: boolean;
  /** See Props. */
  segmentFresh: "preliminary" | "proper" | null;
  /** Candidate by candidate: the parts still to score the candidate shown in (none: every part is scored). */
  partsLeft?: { name: string }[] | null;
  /** An event in parts at their own pace: the next part they haven't scored every entry in. */
  nextPart?: string | null;
  scoredCount: number;
  entryCount: number;
  /** The chair shows the next entry themselves, so they aren't told to wait. */
  movesEntries: boolean;
}) {
  const firstName = judge.name.split(" ").find((w) => !/\.$/.test(w)) ?? judge.name;
  // With live scoring a judge's scores are on the live results as they go in, and the last one ends judging by itself.
  const live = activity.kind === "event" && activity.liveScoring;
  const copy: Record<typeof view.kind, { title: string; body: string }> = {
    "not-started": { title: "Waiting for the organizer to start", body: "Your screen opens by itself when judging begins. Keep this page open." },
    waiting: {
      title: scoredCount ? "Waiting for the next entry" : "Waiting for the first entry",
      body: "It appears here when the organizer shows it.",
    },
    scored: { title: "Waiting for the next entry", body: "The organizer shows it once every judge has scored." },
    deliberation: { title: "The judges are deliberating", body: "Your scores appear here to review and sign." },
    ended: {
      title: "Judging has ended",
      // A pageant's count would be the last sub-activity's alone (none, if nothing was on screens): it thanks them instead.
      body:
        activity.kind === "pageant"
          ? `Thank you for judging ${activity.name}, ${firstName}.`
          : `Thank you, ${firstName}. You scored ${scoredCount} of ${entryCount} ${entryCount === 1 ? "entry" : "entries"}${live && scoredCount ? ", and your scores are on the live results" : ""}.`,
    },
  };
  const tabulatorCopy: Partial<typeof copy> = {
    waiting: {
      title: scoredCount ? "Ready for the next entry" : "Ready for the first entry",
      body: "Show it below when the contestant is ready.",
    },
    scored: { title: "Your score is in", body: "Show the next entry below once every judge has scored." },
  };
  // A pageant sub-activity at its judges' own pace: its candidates, and the organizer starts its deliberation.
  const noun = activity.kind === "pageant" ? "candidate" : "entry";
  const ownPaceCopy: Partial<typeof copy> = {
    // An event in parts: one part done, another to go.
    waiting: nextPart
      ? {
          title: `You’ve scored every ${noun} in ${round?.name ?? "this part"}`,
          body: `Next, ${nextPart}. The chair starts the deliberation once every judge has scored every part.`,
        }
      : {
          title: `You’ve scored every ${noun}`,
          body: `${activity.kind === "pageant" ? "The organizer" : "The chair"} starts the deliberation once every judge has. Open any ${noun} in your scores to see it again.`,
        },
    scored: { title: "Your score is in", body: `Open any ${noun} in your scores to see it again.` },
  };
  // A pageant between sub-activities: nothing to score until the organizer starts the next one.
  const betweenRounds = activity.kind === "pageant" && !round && view.kind === "waiting";
  // A pageant judge with nothing in the segment being judged: one of the preliminary only, once it has ended, is done;
  // one of pageant proper (only, or of both between the segments) waits for it to start.
  const pageantLive = activity.kind === "pageant" && activity.sessionState === "live" && (offPanel || view.kind === "waiting");
  const partDone = pageantLive && judge.panel === "preliminary" && segmentPhase(activity, "preliminary") === "ended";
  const properSoon =
    pageantLive && segmentPhase(activity, "proper") === "setup" && (judge.panel === "proper" || (judge.panel === "all" && runningSegment(activity) === null));
  const { title, body } = partDone
    ? { title: "Your part of the pageant is done", body: `Thank you, ${firstName}. Your preliminary scores are in, and pageant proper has its own judges.` }
    : properSoon
      ? { title: "Pageant proper starts soon", body: "Your screen opens by itself when it does. Keep this page open." }
      : offPanel
        ? {
            title: activity.kind === "pageant" ? "Waiting for your part of the pageant" : "Waiting for your part",
            body: `${round?.name ?? "This part"} has its own judges. Your screen opens by itself when it’s your turn.`,
          }
        : betweenRounds
          ? {
              title: segmentFresh
                ? `Waiting for the first part of ${segmentFresh === "proper" ? "pageant proper" : "the preliminary"}`
                : "Waiting for the next part of the pageant",
              body: "It appears here when the organizer starts it.",
            }
          : view.kind === "scored" && partsLeft
            ? partsLeft.length
              ? { title: "Your score is in", body: `Next, score ${view.entry.name} in ${partsLeft[0].name}.` }
              : { title: "You’ve scored every part", body: "Wait for the next candidate. The organizer shows them once every judge has scored." }
            : reopened && view.kind === "scored"
              ? { title: "Your score is in", body: "You can change it until the deliberation." }
              : ((ownPace ? ownPaceCopy[view.kind] : undefined) ?? (movesEntries ? tabulatorCopy[view.kind] : undefined) ?? copy[view.kind]);

  const submitted = correction ?? (
    <p className="mt-2 text-sm text-powder">Your score is in, and it’s final.{live && " It’s on the live results now."}</p>
  );

  if (folded) return <h1 className="sr-only">{folded}</h1>;
  // The chair, scored: their score kept short, so the controls to move on come straight after it.
  if (view.kind === "scored" && movesEntries && !offPanel) {
    return (
      <div role="status" className="w-full text-left">
        <h1 className="sr-only">{title}</h1>
        <div className="judge-card px-5 py-4">
          {/* The score beside the name where there's room; under it, on the right, where there isn't. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {view.entry.photoUrl && <Avatar name={view.entry.name} src={view.entry.photoUrl} size={48} square className="rounded-lg" />}
            <p className="min-w-36 flex-1 text-powder">
              No. {view.number} <span className="font-semibold text-mint">{view.entry.name}</span>
            </p>
            <ScoreFigure value={view.value} activity={activity} className="pop-in ml-auto text-4xl" />
          </div>
          {wall && <WallLine className="mt-1 text-right">{wall(view.value)}</WallLine>}
          {points && <PointsList points={points} decimals={activity.decimals} />}
          {submitted}
        </div>
      </div>
    );
  }
  return (
    <div role="status" className="flex w-full flex-col items-center text-center">
      {view.kind === "scored" && (
        <div className="mb-8 w-full judge-card px-6 py-7">
          <div className="flex items-center justify-center gap-3">
            {view.entry.photoUrl && <Avatar name={view.entry.name} src={view.entry.photoUrl} size={40} square className="rounded-lg" />}
            <p className="text-powder">
              No. {view.number} <span className="font-semibold text-mint">{view.entry.name}</span>
            </p>
          </div>
          <ScoreFigure value={view.value} activity={activity} className="pop-in mt-2 block text-6xl" />
          {wall && <WallLine className="mt-1">{wall(view.value)}</WallLine>}
          {points && <PointsList points={points} decimals={activity.decimals} centered />}
          {submitted}
        </div>
      )}
      {view.kind !== "ended" && !partDone && !reopened && (!movesEntries || betweenRounds || offPanel) && <WaitingDots />}
      <h1 className="judge-title">{title}</h1>
      <p className="judge-lede mt-3">{body}</p>
      {/* So the timer doesn't take a judge by surprise: told before it starts, and how the screen will show it. */}
      {timerSeconds && view.kind === "waiting" && !ownPace && !offPanel && !betweenRounds && (
        <p className="mt-6 flex max-w-sm items-start gap-3 rounded-xl border border-powder/25 px-4 py-3 text-left">
          <svg viewBox="0 0 20 20" className="mt-0.5 size-5 shrink-0 text-go" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
            <circle cx="10" cy="11" r="6.5" />
            <path d="M10 7.5V11l2.2 1.6M8 2.5h4" />
          </svg>
          <span>
            You have <span className="tabular font-semibold">{clock(timerSeconds)}</span> to score each entry once it’s shown. Your
            screen turns green while you score, yellow as time runs short, and red when scoring closes.
          </span>
        </p>
      )}
      {view.kind === "ended" && SURVEY_URL && (
        <div className="mt-10 flex max-w-sm flex-col items-center">
          <p className="text-powder">How was judging with Tabulous? A short anonymous survey, about 8 minutes, helps make it better.</p>
          <SurveyLink className="btn mt-4 h-14 border border-oxford px-6 text-lg text-mint hover:bg-oxford">Take the survey</SurveyLink>
        </div>
      )}
    </div>
  );
}

/** What a criteria total (out of 100) shows as on the LED wall, when it shows them out of 10; null when it doesn't. */
type WallText = ((total: number) => string) | null;

/** The same total as the LED wall shows it, out of 10, so the judge isn't surprised by a different number up there. */
function WallLine({ children, className = "" }: { children: string; className?: string }) {
  return (
    <p className={`text-sm text-powder ${className}`}>
      <span className="tabular font-semibold text-mint">{children}</span> out of 10 on the LED wall
    </p>
  );
}

/** WallLine in a confirmation, on its light card. */
function DialogWallLine({ children }: { children: string }) {
  return (
    <p className="mt-2 text-sm text-prussian/75">
      Shows as <span className="tabular font-bold text-prussian">{children}</span> out of 10 on the LED wall.
    </p>
  );
}

/** A criterion's points in a submitted score. */
type CriterionPoints = { id: string; name: string; points: number; max: number };

/** The judge's submitted score, large; with criteria, "/ 100" smaller beside it. */
function ScoreFigure({ value, activity, className = "" }: { value: number; activity: Activity; className?: string }) {
  return (
    <span className={`tabular font-bold ${className}`}>
      {formatScore(value, activity.decimals)}
      {activity.scoringMode === "criteria" && <span className="ml-1.5 text-lg font-semibold text-powder">/ 100</span>}
    </span>
  );
}

/** Under a submitted criteria score: what each criterion got, to compare entries by. */
function PointsList({ points, decimals, centered = false }: { points: CriterionPoints[]; decimals: Activity["decimals"]; centered?: boolean }) {
  return (
    <ul aria-label="Your points for each criterion" className={`mt-3 space-y-0.5 text-left text-sm ${centered ? "mx-auto max-w-xs" : ""}`}>
      {points.map((p) => (
        <li key={p.id} className="flex items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-powder">{p.name}</span>
          <span className="tabular font-semibold">{formatScore(p.points, decimals)}</span>
          <span className="tabular w-10 text-right text-powder">/ {formatBound(p.max)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The deliberation on a judge's screen: every entry in running order with their score (and points per criterion), any
 * correction they made, and their notes; then their signature. Until they sign, a wrong score is theirs to correct,
 * saying why; once signed, their scores stand.
 */
function DeliberationView({
  activity,
  entries,
  scores,
  deliberation,
  decides,
  canCorrect,
  notes,
  onCorrect,
}: {
  activity: Activity;
  entries: Entry[];
  scores: Map<string, number>;
  deliberation: Deliberation;
  decides: CorrectionDecider;
  canCorrect: boolean;
  notes: NoteStore | null;
  onCorrect: (entryId: string) => void;
}) {
  const criteria = activity.scoringMode === "criteria" ? activity.criteria : [];
  return (
    <div className="w-full max-w-md pb-8 lg:max-w-2xl">
      {deliberation.part && <p className="text-powder">{deliberation.part}</p>}
      <h1 className="judge-title">Deliberation</h1>
      <p className="judge-lede mt-3">Review your scores{notes && " and notes"}. If a score is wrong, correct it, saying why. Then sign.</p>
      <TieBreaks ties={deliberation.ties} canCorrect={canCorrect && !deliberation.signature} onCorrect={onCorrect} />
      {deliberation.ranking && <OverallRanking ranking={deliberation.ranking} part={deliberation.part} />}
      <ol aria-label="Your scores" className="mt-6 divide-y divide-oxford border-y border-oxford">
        {entries.map((entry, i) => {
          const value = scores.get(entry.id);
          const given = deliberation.breakdowns[entry.id];
          const points = given ? criteria.flatMap((c) => (given[c.id] === undefined ? [] : [{ id: c.id, name: c.name, points: given[c.id], max: c.max }])) : null;
          return (
            <li key={entry.id} className="py-4">
              <div className="flex items-center gap-3">
                {entry.photoUrl && <Avatar name={entry.name} src={entry.photoUrl} size={40} square className="rounded-lg" />}
                <p className="min-w-0 flex-1 text-powder">
                  No. {entry.number ?? i + 1} <span className="font-semibold text-mint">{entry.name}</span>
                </p>
                {value === undefined ? (
                  <span className="text-sm text-powder">Not scored</span>
                ) : (
                  <ScoreFigure value={value} activity={activity} className="text-3xl" />
                )}
              </div>
              {points && points.length > 0 && <PointsList points={points} decimals={activity.decimals} />}
              {canCorrect && value !== undefined && !deliberation.signature && (
                <CorrectionStatus
                  mine={deliberation.mineByEntry[entry.id] ?? null}
                  decides={decides}
                  onAsk={() => onCorrect(entry.id)}
                  entryName={entry.name}
                  compact
                />
              )}
              {notes && <NotesInline entry={entry} notes={notes} remember={false} />}
            </li>
          );
        })}
      </ol>
      <SignOffPanel deliberation={deliberation} />
    </div>
  );
}

/** The overall ranking in the deliberation, when the organizer lets judges see it: rank, entry and average only. */
/** `part`: a pageant sub-activity's (or part's) name, whose standings these are; none for an event's. */
function OverallRanking({ ranking, part }: { ranking: DeliberationRank[]; part?: string | null }) {
  return (
    <section aria-labelledby="overall-ranking" className="mt-6 judge-card px-5 py-4">
      <h2 id="overall-ranking" className="title-sm">
        Overall ranking
      </h2>
      <p className="mt-1 text-sm text-powder">
        Every judge’s scores{part && ` in ${part}`} together, as they stand now. Your own scores are below.
      </p>
      <ol className="mt-3 divide-y divide-oxford">
        {ranking.map((row) => (
          <li key={row.id} className="flex items-center gap-3 py-2.5">
            <span className="tabular w-12 shrink-0 font-bold text-mint">{row.rank ? ordinal(row.rank) : "—"}</span>
            <span className="min-w-0 flex-1 text-powder">
              No. {row.number} <span className="font-semibold text-mint">{row.name}</span>
            </span>
            <span className="tabular font-semibold text-mint">{row.average}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * The ties in the ranking (and in any special award), at the top of the deliberation where no judge can miss them: every tie is broken before
 * anyone signs, by a judge correcting their score for one of the tied entries, saying why. Only who's level, never the
 * scores. An activity whose chair put a tie in order, before ties were broken this way, shows that order.
 */
function TieBreaks({ ties, canCorrect, onCorrect }: { ties: DeliberationTie[]; canCorrect: boolean; onCorrect: (entryId: string) => void }) {
  if (ties.length === 0) return null;
  return (
    <section aria-labelledby="ties" className="mt-6 space-y-3">
      <h2 id="ties" className="sr-only">
        Ties in the ranking
      </h2>
      {ties.map((tie) => (
        <TieCard key={tie.key} tie={tie} canCorrect={canCorrect} onCorrect={onCorrect} />
      ))}
    </section>
  );
}

/**
 * One tie, highlighted until it's broken: who's level, how it's broken, and how far a score has to move when a small
 * change wouldn't do it (the averages are compared as shown). A judge who scored a tied entry corrects it from here, as
 * from their scores below.
 */
function TieCard({ tie, canCorrect, onCorrect }: { tie: DeliberationTie; canCorrect: boolean; onCorrect: (entryId: string) => void }) {
  const byId = new Map(tie.entries.map((e) => [e.id, e]));
  const mine = tie.entries.filter((e) => e.mine);
  if (tie.broken) {
    return (
      <div className="rounded-[1.25rem] border border-powder/20 bg-oxford/40 px-5 py-4 text-left">
        <h3 className="title-sm">Tie for {ordinal(tie.place)}, broken</h3>
        <ol className="mt-2 space-y-1">
          {tie.broken.order.map((id, i) => (
            <li key={id} className="flex gap-3">
              <span className="tabular w-10 shrink-0 font-bold text-powder">{ordinal(tie.place + i)}</span>
              <span className="font-semibold">{byId.get(id)?.name ?? "An entry"}</span>
            </li>
          ))}
        </ol>
        <p className="hang-quote mt-2 text-powder">
          &ldquo;{tie.broken.reason}&rdquo;{tie.broken.by && <> Broken by {tie.broken.by}.</>}
        </p>
      </div>
    );
  }
  return (
    <div className="rounded-[1.25rem] border-2 border-caution bg-caution/10 px-5 py-4 text-left">
      <h3 className="title-sm flex items-center gap-2 text-caution">
        <svg viewBox="0 0 20 20" className="size-5 shrink-0" aria-hidden>
          <path d="M3 7.5h14M3 12.5h14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
        Tie for {ordinal(tie.place)}
        {tie.award && <> in {tie.award.name}</>}
      </h3>
      {tie.award ? (
        <p className="mt-1">
          {listNames(tie.entries)} have the same points on {tie.award.criteria.join(", ")}. A judge breaks the tie by correcting their score for one
          of them, saying why. Nobody signs until it’s broken.
        </p>
      ) : (
        <p className="mt-1">
          {listNames(tie.entries)} have the same average. A judge breaks the tie by correcting their score for one of them, saying why. Nobody signs
          until it’s broken.
        </p>
      )}
      {tie.step && <p className="mt-1.5 text-sm text-powder">A change of {tie.step} or more moves the average: the averages are compared as shown.</p>}
      {canCorrect && mine.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {mine.map((e) => (
            <button key={e.id} type="button" onClick={() => onCorrect(e.id)} className="btn btn-sm border border-caution/60 text-mint hover:bg-oxford">
              Correct your score for {e.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Signing off at the end of the deliberation. On a touchscreen the judge draws their signature; without one they tick
 * "(Sgd.)". It waits while any correction is open, so the judges sign the scores as they'll stand.
 */
function SignOffPanel({ deliberation }: { deliberation: Deliberation }) {
  const { signature, signed, judgeCount, anyOpen, canSign } = deliberation;
  const tied = deliberation.ties.some((t) => !t.broken);
  const awardTied = deliberation.ties.find((t) => !t.broken && t.award)?.award;
  const rankTied = deliberation.ties.some((t) => !t.broken && !t.award);
  // A touchscreen anywhere on the device (a tablet with a keyboard still has one) draws; otherwise the checkbox.
  const touch = useMediaQuery("(any-pointer: coarse)");
  const [drawing, setDrawing] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const ready = touch ? cleanSignature(drawing) !== null : agreed;
  const count = `${signed} of ${judgeCount} ${judgeCount === 1 ? "judge has" : "judges have"} signed.`;

  const sign = () =>
    startTransition(async () => {
      setError(null);
      const result = await signOff(touch ? drawing : null).catch(() => ({ ok: false as const, error: "Your signature didn’t save. Check your connection and try again." }));
      if (!result.ok) setError(result.error);
    });

  return (
    <section aria-labelledby="sign-off" className="judge-card mt-8 px-5 py-5">
      <h2 id="sign-off" className="title-sm">
        Your signature
      </h2>
      {signature ? (
        <>
          <SignatureMark signature={signature} />
          <p role="status" className="mt-3 text-powder">
            You’ve signed. {count}{" "}
            {deliberation.part ? "The organizer signs it off once everyone has, and its scores go out then." : "The organizer ends the session once everyone has."}
          </p>
        </>
      ) : !canSign ? (
        <p className="mt-1 text-powder">Signing needs a database update. Ask the organizer.</p>
      ) : anyOpen ? (
        <p role="status" className="mt-1 text-powder">
          A score correction is still open. You can sign once it’s settled. {count}
        </p>
      ) : tied ? (
        <p role="status" className="mt-1 text-powder">
          A tie in {rankTied || !awardTied ? "the ranking" : awardTied.name} isn’t broken yet. You sign once a judge has corrected a score to break it.{" "}
          {count}
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !pending) sign();
          }}
        >
          {touch ? (
            <SignaturePad value={drawing} onChange={setDrawing} />
          ) : (
            <label className="mt-3 flex items-start gap-3 text-[15px]">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-mint" />
              <span>
                I’ve reviewed my scores and sign off on them. Your score sheet shows <span className="font-semibold">(Sgd.)</span> beside your name.
              </span>
            </label>
          )}
          {error && (
            <p role="alert" className={`mt-3 text-sm font-semibold ${ERROR_TEXT}`}>
              <WarningIcon />
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={!ready || pending}
            className="btn mt-4 h-14 w-full bg-mint text-lg text-prussian hover:bg-white disabled:bg-prussian disabled:text-powder disabled:opacity-100"
          >
            {pending ? "Signing…" : "Sign"}
          </button>
          <p className="mt-2 text-sm text-powder">{count}</p>
        </form>
      )}
    </section>
  );
}

/**
 * The chair, when judges score at their own pace: no entries to move, only the deliberation to start once every judge
 * has scored every entry (as the organizer can from the desk).
 */
function ChairStartsDeliberation({ ready }: { ready: boolean }) {
  return (
    <section aria-labelledby="chair-deliberation" className="mt-5 w-full judge-card p-5 text-left">
      <h2 id="chair-deliberation" className="title-sm">
        Chair of the board of judges
      </h2>
      {ready ? (
        <ConfirmDialog
          triggerLabel="Start deliberation"
          triggerClassName="btn mt-4 h-14 w-full bg-mint text-lg text-prussian hover:bg-white"
          title="Start the deliberation?"
          confirmLabel="Start deliberation"
          onConfirm={() => startDeliberation().catch(() => ({ ok: false as const, error: "That didn’t go through. Check your connection and try again." }))}
        >
          Every entry is scored. Each judge reviews their scores and notes, corrects any that’s wrong, then signs. The results show once every judge
          has signed.
        </ConfirmDialog>
      ) : (
        <p role="status" className="mt-1 text-powder">
          You start the deliberation here once every judge has scored every entry.
        </p>
      )}
    </section>
  );
}

/**
 * The chair of the board of judges gets the organizer's Previous and Next entry controls on their own screen, right
 * under their score: how many have scored, the buttons, then who has. Next opens once every judge has scored the entry
 * on screen (only the organizer moves on without them). Shown once they've scored it (or before the first entry).
 */
function EntryControls({
  activity,
  entries,
  panel,
  deliberationReady,
}: {
  activity: Activity;
  entries: Entry[];
  panel: PanelJudge[];
  /** Every judge has scored every entry of an event without live scoring: next is the deliberation. */
  deliberationReady: boolean;
}) {
  const { entry, previous, next } = entryNeighbors(entries, activity.currentEntryId);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const scored = panel.filter((j) => j.scored).length;
  const allIn = entry !== null && panel.length > 0 && scored === panel.length;
  const waiting = panel.filter((j) => !j.scored);
  const noun = activity.kind === "pageant" ? "candidate" : "entry";

  // The entry judges are being moved to, while that's on its way: venue Wi-Fi can make it a moment, and the status says
  // so (as the desk's does) rather than leaving Next looking as locked as it does while judges are still scoring.
  const [target, setTarget] = useState<string | null>(null);
  const moving = pending ? (entries.find((e) => e.id === target) ?? null) : null;
  const go = (entryId: string) => {
    setTarget(entryId);
    startTransition(async () => {
      setError(null);
      // From the entry on this screen: if judges were moved on meanwhile, the server says so rather than moving them back.
      const result = await moveToEntry(entryId, activity.currentEntryId).catch(() => ({ ok: false as const, error: "That didn’t go through. Check your connection and try again." }));
      if (!result.ok) setError(result.error);
    });
  };

  return (
    <section aria-labelledby="move-entries" className="mt-5 w-full judge-card p-5 text-left">
      <h2 id="move-entries" className="title-sm">
        Chair of the board of judges
      </h2>
      {/* Judges move on together: while one is still scoring, this says why Next is off, and who else can move on. */}
      <p id="move-status" role="status" className="mt-1 text-powder">
        {moving ? (
          <span className="inline-flex items-center gap-2">
            <Spinner />
            Showing {moving.name} on judges’ screens…
          </span>
        ) : !entry
          ? `No ${noun} on screen yet.`
          : allIn
            ? next
              ? `Every judge has scored ${entry.name}.`
              : `Every judge has scored ${entry.name}. That was the last ${noun}.`
            : `${scored} of ${panel.length} judges have scored.${next ? " Next opens once all have, or the organizer moves on." : ""}`}
      </p>
      {/* The next entry's name wraps onto a second line rather than being cut off: it's what the chair checks before tapping. */}
      <div className="mt-4 grid grid-cols-[auto_1fr] gap-3">
        <button
          type="button"
          onClick={() => previous && go(previous.id)}
          disabled={!previous || pending}
          className="btn h-auto rounded-[1.75rem] min-h-14 border border-oxford px-5 text-lg text-mint hover:bg-oxford disabled:opacity-40"
        >
          Previous
        </button>
        {entry && !next && allIn && deliberationReady ? (
          // The last entry is in: the chair can open the deliberation, as the organizer can from the desk.
          <ConfirmDialog
            triggerLabel="Start deliberation"
            triggerClassName="btn h-auto rounded-[1.75rem] min-h-14 min-w-0 bg-mint text-lg text-prussian hover:bg-white"
            triggerDisabled={pending}
            title="Start the deliberation?"
            confirmLabel="Start deliberation"
            onConfirm={() => startDeliberation().catch(() => ({ ok: false as const, error: "That didn’t go through. Check your connection and try again." }))}
          >
            Every entry is scored. Each judge reviews their scores and notes, corrects any that’s wrong, then signs. The results show once every
            judge has signed.
          </ConfirmDialog>
        ) : (
          <button
            type="button"
            onClick={() => next && go(next.id)}
            disabled={!next || pending || (entry !== null && waiting.length > 0)}
            aria-describedby={entry && next && waiting.length > 0 ? "move-status" : undefined}
            className={`btn h-auto rounded-[1.75rem] min-h-14 min-w-0 py-2 text-lg leading-snug whitespace-normal ${
              allIn || !entry ? "bg-mint text-prussian hover:bg-white" : "border border-oxford text-mint hover:bg-oxford"
            } disabled:bg-oxford disabled:text-powder disabled:opacity-100 disabled:ring-1 disabled:ring-inset disabled:ring-powder/40`}
          >
            <span className="line-clamp-2 text-balance">
              {entry ? (next ? `Next: ${next.name}` : `No more ${noun === "entry" ? "entries" : "candidates"}`) : next ? `Show first ${noun}: ${next.name}` : `No ${noun === "entry" ? "entries" : "candidates"}`}
            </span>
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className={`mt-3 text-sm font-semibold ${ERROR_TEXT}`}>
          {error}
        </p>
      )}
      {entry && (
        <ul className="mt-4 space-y-1.5" aria-label={`Who has scored ${entry.name}`}>
          {panel.map((j) => (
            <li key={j.id} className="flex items-center gap-3 rounded-xl bg-oxford px-3 py-2">
              <Avatar name={j.name} src={j.photoUrl} size={32} />
              <span className="min-w-0 flex-1 truncate font-semibold">{j.name}</span>
              {j.scored ? (
                <span className="flex items-center gap-1.5 text-sm font-semibold">
                  <svg viewBox="0 0 16 16" className="size-4" aria-hidden>
                    <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  Scored
                </span>
              ) : (
                <span className="text-sm text-powder">Still scoring</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// Keypads -----------------------------------------------------------------------------

/** Digits, decimal point and backspace, sized for thumbs. Dimmed and still while a score is on its way. */
function KeypadGrid({ decimals, onPress, disabled = false }: { decimals: number; onPress: (key: Key) => void; disabled?: boolean }) {
  return (
    <div className="keypad-grid mt-3 grid grid-cols-3 gap-2.5 sm:gap-3 md:mt-4">
      {DIGITS.map((d) => (
        <KeypadKey key={d} onPress={() => onPress(d)} label={d} disabled={disabled} />
      ))}
      {decimals > 0 ? <KeypadKey onPress={() => onPress(".")} label="." ariaLabel="Decimal point" disabled={disabled} /> : <span />}
      <KeypadKey onPress={() => onPress("0")} label="0" disabled={disabled} />
      <KeypadKey
        onPress={() => onPress("back")}
        ariaLabel="Delete last digit"
        disabled={disabled}
        label={
          <svg viewBox="0 0 24 24" className="mx-auto size-8" aria-hidden>
            <path
              d="M9 5h11a1 1 0 011 1v12a1 1 0 01-1 1H9l-6-7 6-7zM12.5 9.5l5 5m0-5l-5 5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          </svg>
        }
      />
    </div>
  );
}

function KeypadKey({ label, onPress, ariaLabel, disabled = false }: { label: React.ReactNode; onPress: () => void; ariaLabel?: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onPress}
      aria-label={ariaLabel}
      disabled={disabled}
      className="tabular h-[clamp(2.75rem,6.5vh,5.5rem)] rounded-2xl bg-oxford ring-1 ring-powder/15 ring-inset disabled:pointer-events-none disabled:opacity-40 md:h-[clamp(3.25rem,8.5vh,5.5rem)] lg:h-[clamp(3.75rem,9.5vh,6rem)] text-[clamp(1.75rem,4.5vh,2.5rem)] lg:text-[clamp(2rem,5vh,2.75rem)] font-semibold text-mint select-none motion-safe:transition-[scale] hover:bg-regal active:scale-[0.97] active:bg-regal"
    >
      {label}
    </button>
  );
}

/**
 * Physical keyboard support: digits, point, Backspace, Escape to clear, Enter for the main button. Enter and Space on a
 * focused button (a keypad key, a criterion) press that button, as they do anywhere else. Nothing reaches the keypad
 * while a dialog is open over it: its own confirmation, a correction vote, signing out.
 */
function useKeypadKeys(press: (key: Key) => void, enter: () => void) {
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (document.querySelector("dialog[open]") || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target instanceof HTMLElement && e.target.closest("input, textarea")) return;
    if ((e.key === "Enter" || e.key === " ") && e.target instanceof HTMLElement && e.target.closest("button, a, summary")) return;
    if (/^[0-9]$/.test(e.key)) press(e.key as Key);
    else if (e.key === "." || e.key === ",") press(".");
    else if (e.key === "Backspace") press("back");
    else if (e.key === "Escape" || e.key === "Delete") press("clear");
    else if (e.key === "Enter") enter();
    else return;
    e.preventDefault();
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
}

/** A judge's dialog answer: large, and growing with its words rather than cutting them off. */
export const JUDGE_DIALOG_BUTTON = "h-auto min-h-14 flex-auto py-2 text-lg leading-snug whitespace-normal";

function ConfirmScore({
  dialogRef,
  entry,
  onConfirm,
  title = `Submit this score for ${entry.name}?`,
  note = "Once you submit it, it’s final.",
  confirmLabel = "Submit",
  confirmDisabled = false,
  children,
}: {
  dialogRef: React.RefObject<HTMLDialogElement | null>;
  entry: Entry;
  onConfirm: () => void;
  title?: string;
  note?: string;
  confirmLabel?: string;
  confirmDisabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="confirm-title"
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-3xl bg-mint p-0 text-prussian shadow-2xl"
    >
      <div className="px-6 pt-7 pb-6 text-center">
        <h2 id="confirm-title" className="title-sm">
          {title}
        </h2>
        {children}
        <p className="mt-3 text-prussian/75">{note}</p>
      </div>
      {/* Side by side, each as wide as its words: a long one (a correction's) takes a row of its own, wrapping if need be. */}
      <div className="flex flex-wrap gap-3 px-6 pb-6">
        <button type="button" className={`btn btn-quiet ${JUDGE_DIALOG_BUTTON}`} onClick={() => dialogRef.current?.close()} autoFocus>
          Go back
        </button>
        <button type="button" className={`btn btn-primary ${JUDGE_DIALOG_BUTTON}`} onClick={onConfirm} disabled={confirmDisabled}>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

/**
 * Correcting a submitted score: what was given (with criteria, each criterion's points, which the keypad starts from),
 * who decides it, and what to do once it's made, asked for or cancelled.
 */
/**
 * A score being corrected: what it was, who decides, the reasons to pick from (when the judge picks: with the
 * organizer's say-so while judging, and always in the deliberation, the tie's own first for a tied entry), and the way
 * back, with anything the correction has to say (it left the entry tied, say).
 */
type Correcting = {
  from: number;
  fromBreakdown: Record<string, number> | null;
  decides: CorrectionDecider;
  /** Before the deliberation, the judge scores it again: no reason asked, and it isn't a correction (see rescore). */
  rescore?: boolean;
  /** In a pageant, the sub-activity (or part) the score was given in, as for a score (see submitScore). */
  roundId?: string | null;
  reasons?: readonly string[];
  onDone: (message?: string) => void;
};

/** Sending a correction request from the confirmation: the reason, whether it's on its way, and why it didn't go. */
function useCorrectionRequest(entry: Entry, correcting: Correcting | undefined, dialogRef: React.RefObject<HTMLDialogElement | null>) {
  const [reason, setReason] = useState("");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = async (typed: string | Record<string, string>) => {
    if (!correcting || asking) return;
    setAsking(true);
    setError(null);
    const result = await (correcting.rescore ? rescore(entry.id, typed, correcting.roundId) : requestCorrection(entry.id, typed, reason, correcting.roundId)).catch(() => ({
      ok: false as const,
      error: "That didn’t go through. Check your connection and try again.",
    }));
    setAsking(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    dialogRef.current?.close();
    correcting.onDone(result.message ?? (correcting.rescore ? `Your score for ${entry.name} is changed.` : undefined));
  };
  const dialog = !correcting
    ? {}
    : correcting.rescore
      ? {
          title: `Change your score for ${entry.name}?`,
          note: "It changes as soon as you confirm. You can change it again until the deliberation.",
          confirmLabel: asking ? "Changing…" : "Change score",
          confirmDisabled: asking,
        }
      : correcting.decides === "self"
      ? {
          title: `Change your score for ${entry.name}?`,
          note: "It changes as soon as you confirm. Your reason is kept with it, and the results list every correction.",
          confirmLabel: asking ? "Changing…" : "Change score",
          confirmDisabled: asking || !reason.trim(),
        }
      : {
          title: `Ask to change your score for ${entry.name}?`,
          note:
            correcting.decides === "judges"
              ? "It changes only if every other judge agrees. They see both scores and your reason."
              : "It changes only if the organizer approves it.",
          confirmLabel: asking ? "Asking…" : correcting.decides === "judges" ? "Ask the judges" : "Ask the organizer",
          confirmDisabled: asking || !reason.trim(),
        };
  return { reason, setReason, error, ask, dialog };
}

/** Why a change didn't go through, under it in the confirmation. */
function RequestProblem({ error }: { error: string | null }) {
  return (
    error && (
      // Nudged as it appears, so a refusal isn't missed under the buttons.
      <p role="alert" className="nudge mt-3 text-sm font-semibold text-danger">
        {error}
      </p>
    )
  );
}

/** Why a score needs correcting, required: it's kept with the correction (and the other judges decide on it, when they do). */
/**
 * Why a judge corrects a score. Typed, or (choices: when the organizer has judges pick from CORRECTION_REASONS) chosen
 * from the list, where Other opens the box to type it. Either way the reason is kept with the correction.
 */
function ReasonField({ value, onChange, error, choices }: { value: string; onChange: (value: string) => void; error: string | null; choices?: readonly string[] }) {
  const id = useId();
  const [other, setOther] = useState(false);
  const typed = (
    <textarea
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      maxLength={MAX_CORRECTION_REASON}
      rows={2}
      required
      aria-label={choices ? "Your reason" : undefined}
      placeholder="e.g. I typed 59 instead of 95."
      className="mt-1 w-full resize-none rounded-xl border border-powder bg-white px-3 py-2 text-base leading-relaxed text-prussian placeholder:text-prussian/70"
    />
  );
  const problem = error && (
    // Nudged as it appears, so a refusal isn't missed under the buttons.
    <p role="alert" className="nudge mt-2 text-sm font-semibold text-danger">
      {error}
    </p>
  );
  if (choices) {
    // The one picked takes its ring as it's chosen, rather than snapping to it.
    const option =
      "flex items-start gap-3 rounded-xl border border-powder bg-white px-3 py-2.5 text-[15px] leading-snug text-prussian transition-[border-color,box-shadow] duration-200 ease-out has-checked:border-regal has-checked:ring-2 has-checked:ring-regal";
    return (
      <fieldset className="mt-4 text-left">
        <legend className="text-sm font-semibold">Why does it need correcting?</legend>
        <div className="mt-2 space-y-1.5">
          {choices.map((reason) => (
            <label key={reason} className={option}>
              <input
                type="radio"
                name={`${id}-reason`}
                checked={!other && value === reason}
                onChange={() => {
                  setOther(false);
                  onChange(reason);
                }}
                className="mt-0.5 size-5 shrink-0 accent-regal"
              />
              {reason}
            </label>
          ))}
          <label className={option}>
            <input
              type="radio"
              name={`${id}-reason`}
              checked={other}
              onChange={() => {
                setOther(true);
                onChange("");
              }}
              className="mt-0.5 size-5 shrink-0 accent-regal"
            />
            Other reason
          </label>
        </div>
        {other && <div className="judge-reveal">{typed}</div>}
        {problem}
      </fieldset>
    );
  }
  return (
    <div className="mt-4 text-left">
      <label htmlFor={id} className="text-sm font-semibold">
        Why does it need correcting?
      </label>
      {typed}
      {problem}
    </div>
  );
}

/** The score before and after, large. */
function FromTo({ from, to }: { from: string; to: string }) {
  return (
    <p className="tabular mt-3 flex items-baseline justify-center gap-3">
      <span className="text-3xl font-bold text-prussian/60">{from}</span>
      <span aria-hidden className="text-2xl text-prussian/60">
        →
      </span>
      <span className="sr-only">to</span>
      <span className="settle-in text-6xl font-bold text-regal">{to}</span>
    </p>
  );
}

/**
 * Above the keypad: the entry being judged, its number leading its name in the same line of type, and its photo when it
 * has one: the judge sees who's on stage, as the LED wall does. The name runs on from the number, so a long one in a
 * narrow column wraps at full width.
 *
 * A pageant's candidate photo is the stage instead (`stage`): as large as the column's room allows, the name under it,
 * as the judges' screens at the big pageants have it. Everywhere ("all"), or from 768px only ("tablet": with criteria,
 * a phone keeps its height for them, and the photo stays beside the name).
 */
function EntryTitle({
  entry,
  number,
  large = false,
  stage = null,
}: {
  entry: Entry;
  number: number;
  /** Beside the keypad from 1024px, with the column to itself. */
  large?: boolean;
  stage?: "all" | "tablet" | null;
}) {
  const big = entry.photoUrl ? stage : null;
  const name = (
    // A div, not a p: a heading can't sit inside a paragraph.
    <div className={`judge-title min-w-0 wrap-anywhere ${big ? "" : "flex-1"} ${large ? "text-[clamp(1.75rem,0.5rem+3.75vw,3rem)]" : ""}`}>
      <span className="tabular font-semibold text-powder">No. {number}</span> <h1 className="inline">{entry.name}</h1>
    </div>
  );
  if (!big) {
    return (
      // Keyed by the entry: the next one's name rises into place when the organizer shows it, so the change is noticed.
      <div key={entry.id} className="judge-arrive flex items-center gap-3 sm:gap-4">
        {entry.photoUrl && <Avatar name={entry.name} src={entry.photoUrl} size={64} square className="rounded-xl" />}
        {name}
      </div>
    );
  }
  // The photo and the name are rows of the column itself, not wrapped together, so beside the keypad the column can
  // centre them with the criteria under them when the photo can't grow any taller.
  return (
    <Fragment key={entry.id}>
      {/*
        The photo fills the room left over (see .entry-stage). It grows from a set height, not from nothing: sized by a
        minimum alone (a phone on its side), Chrome measures it as empty and the photo inside comes out at 0.
      */}
      <div className={`entry-stage judge-arrive h-28 min-h-28 flex-auto lg:h-48 lg:min-h-48 ${big === "tablet" ? "max-md:hidden" : ""}`}>
        {/* eslint-disable-next-line @next/next/no-img-element -- already resized on upload, and on screen at once */}
        <img src={entry.photoUrl!} alt="" decoding="async" className="entry-stage-photo rounded-[1.25rem] object-cover ring-1 ring-powder/20" />
      </div>
      <div
        className={`judge-arrive mt-3 flex items-center gap-3 sm:gap-4 lg:mt-4 ${big === "all" ? "justify-center text-center" : "max-md:mt-0 md:justify-center md:text-center"}`}
      >
        {big === "tablet" && <Avatar name={entry.name} src={entry.photoUrl} size={64} square className="rounded-xl md:hidden" />}
        {name}
      </div>
    </Fragment>
  );
}

/** Over the keypad while a submitted score is being corrected: what this is, and the way back. */
function CorrectingBar({ correcting }: { correcting: Correcting }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3 rounded-xl bg-oxford py-1.5 pr-1.5 pl-4">
      <p className="font-semibold">{correcting.rescore ? "Changing your score" : "Correcting your score"}</p>
      <button type="button" onClick={() => correcting.onDone()} className="btn btn-sm border border-regal text-mint hover:bg-regal">
        Cancel
      </button>
    </div>
  );
}

type KeypadProps = {
  activity: Activity;
  entry: Entry;
  number: number;
  /** Correcting the judge's submitted score rather than scoring: asks the other judges (or the organizer) instead of submitting. */
  correcting?: Correcting;
  /** The judge's notes on this entry, under its name (phones and narrow tablets). */
  notes?: React.ReactNode;
  submission: Submission;
  /** A pageant sub-activity's timer bar, above the entry. */
  timer?: React.ReactNode;
  /** The timer has run out: no submitting until the organizer reopens scoring. */
  closed?: boolean;
  /** A pageant: the candidate's photo is the stage, beside the keypad (see EntryTitle). */
  showcase?: boolean;
  /** With criteria: what the total shows as on the LED wall, when it shows them out of 10. */
  wall?: WallText;
};

/**
 * The keypad's layout: one column, its keypad held at the bottom; from 1024px, the entry (and its criteria) beside the
 * keypad. With a pageant candidate's photo on stage, the columns fill the screen's height so the photo can take it,
 * the keypad centred beside it.
 */
function keypadLayout(stage: boolean, timer: boolean) {
  return stage
    ? {
        layout: `keypad-layout flex w-full max-w-md flex-1 flex-col lg:grid lg:max-w-7xl lg:grid-cols-2 lg:gap-x-12 ${timer ? "lg:grid-rows-[auto_1fr]" : "lg:grid-rows-[1fr]"}`,
        entry: `flex min-w-0 flex-1 flex-col lg:justify-center lg:pb-5 ${timer ? "lg:row-start-2" : ""}`,
        dock: `lg:self-center ${timer ? "lg:row-start-2" : ""}`,
      }
    : {
        layout: "keypad-layout flex w-full max-w-md flex-col max-md:flex-1 lg:grid lg:max-w-4xl lg:grid-cols-2 lg:items-start lg:gap-x-10",
        entry: "min-w-0",
        dock: "",
      };
}

/**
 * Sign out, in the judge's header: on a phone just its icon, leaving room for the judge's name and Assist me (signing
 * out is rare mid-show; asking for help shouldn't be hard to find).
 */
const SIGN_OUT = "btn btn-sm border border-oxford text-powder hover:bg-oxford hover:text-mint max-sm:size-11 max-sm:px-0";
const signOutLabel = (
  <>
    <svg viewBox="0 0 20 20" className="size-5 shrink-0 sm:hidden" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M8 4H5.5A1.5 1.5 0 004 5.5v9A1.5 1.5 0 005.5 16H8M12.5 7l3 3-3 3M15.5 10H8" />
    </svg>
    <span className="max-sm:sr-only">Sign out</span>
  </>
);

/** The keypad's main button: Submit score, Next criterion, Review correction. */
const PRIMARY =
  "judge-primary btn mt-3 h-[clamp(3.25rem,7vh,4.5rem)] w-full bg-mint text-xl text-prussian hover:bg-white disabled:bg-oxford disabled:text-powder disabled:opacity-100 disabled:ring-1 disabled:ring-inset disabled:ring-powder/40 md:mt-4 md:h-[clamp(3.5rem,8vh,4.5rem)] lg:h-[clamp(3.25rem,7vh,4.5rem)]";

const TIME_UP = "Time’s up, so scoring has closed. Ask the organizer to reopen it.";
/** The confirmation, if time runs out while it's open: it says so, and can't submit until the organizer reopens scoring. */
const TIME_UP_DIALOG = { note: TIME_UP, confirmDisabled: true };

/** Simple scoring: one score between min and max. */
function Keypad({ activity, entry, number, notes, submission, timer, closed = false, correcting, showcase = false }: KeypadProps) {
  const [buffer, setBuffer] = useState("");
  const [error, setError] = useState<string | null>(null);
  // While the score is on its way, the keypad holds still.
  const { busy } = submission;
  const dialogRef = useRef<HTMLDialogElement>(null);

  const press = (key: Key) => {
    if (busy) return;
    setError(null);
    const typed = applyKey(buffer, key, activity);
    setBuffer(typed);
    submission.typing(typed !== "");
  };
  const review = () => {
    if (busy) return;
    if (closed) {
      setError(TIME_UP);
      return;
    }
    const parsed = parseScore(buffer, activity);
    if (!parsed.ok) setError(parsed.error);
    else dialogRef.current?.showModal();
  };
  const request = useCorrectionRequest(entry, correcting, dialogRef);
  const confirm = () => {
    const parsed = parseScore(buffer, activity);
    if (busy || !parsed.ok || (closed && !correcting)) return;
    if (correcting) {
      void request.ask(buffer);
      return;
    }
    dialogRef.current?.close();
    setError(null);
    submission.submit(entry, buffer, parsed.value);
  };
  useKeypadKeys(press, review);

  const decimalsHint = activity.decimals === 0 ? "whole numbers only" : `up to ${activity.decimals} decimal place${activity.decimals > 1 ? "s" : ""}`;
  const typed = parseScore(buffer, activity);
  // Told as soon as it happens: no more typing can bring a score back under the max.
  const tooHigh = overMax(buffer, activity);
  const message = error ?? submission.error ?? (tooHigh ? overMaxMessage(buffer, activity) : null);

  const stage = showcase && !!entry.photoUrl;
  const css = keypadLayout(stage, !!timer);

  return (
    <div className={css.layout}>
      {timer}
      <div className={css.entry}>
        {correcting && <CorrectingBar correcting={correcting} />}
        <EntryTitle entry={entry} number={number} large stage={stage ? "all" : null} />
        {notes}
      </div>

      <div className={`${DOCK} ${DOCK_BESIDE} ${css.dock}`}>
        <div className={`keypad-readout flex items-center rounded-2xl bg-oxford px-5 py-3 ${tooHigh ? ERROR_RING : ""}`} aria-live="polite">
          <output
            aria-label="Score"
            aria-describedby="score-hint"
            className={`tabular flex-1 text-[clamp(2.75rem,8vh,5rem)] leading-none font-bold md:text-[clamp(3.25rem,10vh,5rem)] ${tooHigh ? ERROR_TEXT : buffer ? "" : "text-powder/40"}`}
          >
            {buffer || (
              <>
                <span aria-hidden className="inline-block h-[0.85em] w-[3px] translate-y-[0.08em] animate-pulse rounded-full motion-reduce:animate-none bg-powder/70" />
                <span className="sr-only">No score typed yet</span>
              </>
            )}
          </output>
          {buffer && (
            <button type="button" onClick={() => press("clear")} className="btn btn-sm text-powder hover:text-mint">
              Clear
            </button>
          )}
        </div>
        <p id="score-hint" className={`mt-2 text-sm ${message ? `font-semibold ${ERROR_TEXT}` : "text-powder"}`} role={message ? "alert" : undefined}>
          {message ? (
            <>
              <WarningIcon />
              {message}
              {tooHigh && !error && " Clear it and type a lower score."}
            </>
          ) : (
            `Score from ${rangeLabel(activity)}, ${decimalsHint}.${correcting ? ` You gave ${formatScore(correcting.from, activity.decimals)}.` : ""}`
          )}
        </p>

        <KeypadGrid decimals={activity.decimals} onPress={press} disabled={busy} />

        <button
          type="button"
          onClick={review}
          disabled={!typed.ok || busy || closed}
          className={PRIMARY}
        >
          {correcting ? (correcting.rescore ? "Review change" : "Review correction") : "Submit score"}
        </button>
      </div>

      <ConfirmScore dialogRef={dialogRef} entry={entry} onConfirm={confirm} {...{ note: scoreNote(activity), ...request.dialog }} {...(closed && !correcting ? TIME_UP_DIALOG : {})}>
        {correcting ? (
          <>
            <FromTo from={formatScore(correcting.from, activity.decimals)} to={typed.ok ? formatScore(typed.value, activity.decimals) : buffer} />
            {correcting.rescore ? (
              <RequestProblem error={request.error} />
            ) : (
              <ReasonField
                value={request.reason}
                onChange={request.setReason}
                error={request.error}
                choices={correcting.decides === "self" ? correcting.reasons : undefined}
              />
            )}
          </>
        ) : (
          <>
            <p className="tabular mt-3 text-6xl font-bold text-regal">{typed.ok ? formatScore(typed.value, activity.decimals) : buffer}</p>
            <p className="text-sm text-prussian/75">out of {formatBound(activity.max)}</p>
          </>
        )}
      </ConfirmScore>
    </div>
  );
}

/** Criteria scoring: points for each criterion on the same keypad, totalling up to 100. */
function CriteriaKeypad({ activity, entry, number, notes, submission, timer, closed = false, correcting, showcase = false, wall = null }: KeypadProps) {
  const { criteria, decimals } = activity;
  const given = correcting?.fromBreakdown ?? null;
  // The points given, as the judge would type them ("33", "24.5"), so they read the same as anything typed over them.
  const givenText = (id: string) => (given?.[id] === undefined ? "" : String(Number(formatScore(given[id], decimals))));
  // A correction starts from the points given; the first key on a criterion replaces its old value.
  const [values, setValues] = useState<Record<string, string>>(() => (given ? Object.fromEntries(criteria.map((c) => [c.id, givenText(c.id)])) : {}));
  const [untouched, setUntouched] = useState<Set<string>>(() => new Set(given ? criteria.map((c) => c.id) : []));
  // Whether a criterion still has the points it was given: compared as numbers, so "33" and "33.0" are the same.
  const unchanged = (id: string) => given?.[id] !== undefined && /\d/.test(values[id] ?? "") && Number(values[id]) === given[id];
  const [activeId, setActiveId] = useState(criteria[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const { busy } = submission;
  const dialogRef = useRef<HTMLDialogElement>(null);
  // The active criterion's guide: remembered on this device once the judge opens or closes it. Until then it starts
  // open where there's room, and closed on a phone, where it would push the criteria away from the keypad.
  const [guideChoice, setGuideOpen] = useDeviceSetting<boolean | null>("livescoring:criterion-guide-open", null);
  const roomy = useMediaQuery("(min-width: 768px)", true);
  const guideOpen = guideChoice ?? roomy;

  const active = criteria.find((c) => c.id === activeId) ?? criteria[0];
  // From the criterion's lowest score (if the score sheet sets one) to its points.
  const rulesFor = (c: Criterion) => criterionRules(c, decimals);
  const isValid = (id: string) => {
    const c = criteria.find((x) => x.id === id);
    return !!c && parseScore(values[id] ?? "", rulesFor(c)).ok;
  };
  const activeIndex = criteria.indexOf(active);
  const nextMissing = [...criteria.slice(activeIndex + 1), ...criteria.slice(0, activeIndex)].find((c) => !isValid(c.id));
  const all = parseBreakdown(values, criteria, decimals);

  const press = (key: Key) => {
    if (busy || !active) return;
    setError(null);
    const fresh = untouched.has(active.id);
    if (fresh) setUntouched((u) => new Set([...u].filter((id) => id !== active.id)));
    const typed = { ...values, [active.id]: applyKey(fresh ? "" : (values[active.id] ?? ""), key, rulesFor(active)) };
    setValues(typed);
    submission.typing(Object.values(typed).some(Boolean));
  };
  const primary = () => {
    if (busy) return;
    if (all.ok && closed && !correcting) {
      setError(TIME_UP);
      return;
    }
    if (all.ok) {
      dialogRef.current?.showModal();
      return;
    }
    const parsed = parseScore(values[active.id] ?? "", rulesFor(active));
    if (!parsed.ok) setError(`${active.name}: ${parsed.error}`);
    else if (nextMissing) setActiveId(nextMissing.id);
  };
  const request = useCorrectionRequest(entry, correcting, dialogRef);
  const confirm = () => {
    if (busy || !all.ok || (closed && !correcting)) return;
    if (correcting) {
      void request.ask(values);
      return;
    }
    dialogRef.current?.close();
    setError(null);
    submission.submit(entry, values, all.total);
  };
  useKeypadKeys(press, primary);

  const runningTotal = typedTotal(values, criteria, decimals);
  const typedActive = values[active?.id ?? ""] ?? "";
  const tooHigh = (c: { id: string; max: number }) => overMax(values[c.id] ?? "", c);
  const activeTooHigh = !!active && tooHigh(active);
  const message = error ?? submission.error ?? (active && activeTooHigh ? `${active.name}: ${overMaxMessage(typedActive, active)}` : null);
  const overCount = criteria.filter(tooHigh).length;
  // Under the score sheet's lowest score: not an error while it's being typed (another digit may bring it up), but the
  // judge is told why they can't move on; a criterion left that way is marked, like one above its maximum.
  const tooLow = (c: Criterion) => !!c.min && /^\d+(\.\d*)?$/.test(values[c.id] ?? "") && Number(values[c.id]) < c.min;
  const belowLowest = !!active && tooLow(active);

  const stage = showcase && !!entry.photoUrl;
  const css = keypadLayout(stage, !!timer);

  return (
    <div className={css.layout}>
      {timer}
      <div className={css.entry}>
        {correcting && <CorrectingBar correcting={correcting} />}
        <EntryTitle entry={entry} number={number} stage={stage ? "tablet" : null} />
        {notes}

        <ul className="mt-3 space-y-1.5" aria-label="Criteria">
          {criteria.map((c) => {
            const isActive = c.id === active?.id;
            const value = values[c.id];
            const over = tooHigh(c);
            const low = !isActive && tooLow(c);
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => setActiveId(c.id)}
                  aria-pressed={isActive}
                  className={`flex w-full items-center gap-3 rounded-xl px-4 py-2.5 text-left transition-colors ${
                    over || low
                      ? `${isActive ? "bg-regal" : "bg-oxford"} ${ERROR_RING}`
                      : isActive
                        ? "bg-regal ring-2 ring-powder"
                        : "bg-oxford hover:bg-regal/60"
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate font-semibold">
                    {c.name}
                    {c.guide && <span className="sr-only">, has a guide</span>}
                  </span>
                  {c.guide && <GuideIcon className={isActive ? "text-mint/90" : "text-powder"} />}
                  {over && <span className={`text-sm font-semibold ${ERROR_TEXT}`}>Too high</span>}
                  {low && <span className={`text-sm font-semibold ${ERROR_TEXT}`}>Too low</span>}
                  {/* Small text on the selected row's lighter fill: near-full mint, so it stays above 4.5:1 on every timer shade. */}
                  {given && !unchanged(c.id) && <span className={`tabular text-sm ${isActive ? "text-mint/90" : "text-powder"}`}>was {givenText(c.id) || "–"}</span>}
                  {/* Light blue reads on the unselected rows; on the selected (brighter) one, the text colour does. */}
                  <span className={`tabular text-lg font-bold ${over || low ? ERROR_TEXT : ""}`}>
                    {value || <span className={isActive ? "text-mint/70" : "text-powder"}>–</span>}
                  </span>
                  <span className={`tabular w-12 text-right text-sm ${isActive ? "text-mint/90" : "text-powder"}`}>/ {formatBound(c.max)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      <div className={`${DOCK} ${DOCK_BESIDE} ${css.dock}`}>
        {active?.guide && (
          <div className="rounded-xl border border-oxford">
            <button
              type="button"
              aria-expanded={guideOpen}
              aria-controls="criterion-guide"
              onClick={() => setGuideOpen(!guideOpen)}
              className="flex w-full items-center gap-2 rounded-xl px-4 py-2.5 text-left text-sm font-semibold text-powder hover:text-mint pointer-coarse:min-h-11"
            >
              <GuideIcon />
              <span className="min-w-0 flex-1 truncate">Guide for {active.name}</span>
              <svg viewBox="0 0 16 16" className={`size-4 shrink-0 transition-transform ${guideOpen ? "rotate-180" : ""}`} aria-hidden>
                <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {guideOpen && (
              <p id="criterion-guide" className="max-h-40 overflow-y-auto px-4 pb-3 text-base leading-relaxed whitespace-pre-line text-mint/90">
                {active.guide}
              </p>
            )}
          </div>
        )}

        {active && (
          <div className={`keypad-readout flex items-center rounded-2xl bg-oxford px-5 py-2.5 ${active.guide ? "mt-3" : ""} ${activeTooHigh ? ERROR_RING : ""}`} aria-live="polite">
            <span className="mr-3 max-w-[40%] truncate text-sm text-powder">{active.name}</span>
            <output
              aria-label={`${active.name} score`}
              aria-describedby={message ? "criteria-error" : undefined}
              className={`tabular flex-1 text-[clamp(2.25rem,6vh,4rem)] leading-none font-bold md:text-[clamp(2.5rem,7vh,4rem)] ${activeTooHigh ? ERROR_TEXT : typedActive ? "" : "text-powder/40"}`}
            >
              {typedActive || (
                <>
                  <span aria-hidden className="inline-block h-[0.85em] w-[3px] translate-y-[0.08em] animate-pulse rounded-full motion-reduce:animate-none bg-powder/70" />
                  <span className="sr-only">No score typed yet</span>
                </>
              )}
            </output>
            <span className="tabular shrink-0 text-right leading-tight whitespace-nowrap text-powder">
              <span className="block text-lg">/ {formatBound(active.max)}</span>
              {active.min ? <span className="block text-sm">lowest {formatBound(active.min)}</span> : null}
            </span>
          </div>
        )}
        {message ? (
          <p id="criteria-error" className={`mt-2 text-sm font-semibold ${ERROR_TEXT}`} role="alert">
            <WarningIcon />
            {message}
            {activeTooHigh && !error && " Delete it and type a lower score."}
          </p>
        ) : overCount > 0 ? (
          <p className={`mt-2 text-sm font-semibold ${ERROR_TEXT}`} role="alert">
            <WarningIcon />
            {overCount === 1 ? "One criterion is" : `${overCount} criteria are`} above the maximum. Tap {overCount === 1 ? "it" : "each one"} to fix it.
          </p>
        ) : (
          belowLowest && (
            <p role="status" className="mt-2 text-sm font-semibold text-mint">
              The lowest score for {active.name} is {formatBound(active.min!)}.
            </p>
          )
        )}

        <KeypadGrid decimals={decimals} onPress={press} disabled={busy} />

        {/*
          The total, large, right over the button that submits it: "so far" until every criterion has its points, then
          ringed in mint, the score about to go in. With the LED wall out of 10, what it will show there too.
        */}
        <div className={`keypad-total mt-3 flex items-center gap-3 rounded-2xl border px-5 py-2 md:mt-4 ${all.ok ? "border-mint/70" : "border-powder/25"}`}>
          <div className="min-w-0">
            <p className="font-semibold">{all.ok ? "Total" : <>Total <span className="font-normal text-powder">so far</span></>}</p>
            {wall && <WallLine className="leading-snug">{wall(runningTotal)}</WallLine>}
          </div>
          <p className="tabular ml-auto leading-none whitespace-nowrap">
            <span className="keypad-total-figure text-[clamp(1.75rem,4.5vh,2.5rem)] font-bold">{formatScore(runningTotal, decimals)}</span>
            <span className="ml-1.5 text-lg text-powder">/ 100</span>
          </p>
        </div>

        <button
          type="button"
          onClick={primary}
          disabled={busy || (all.ok && closed && !correcting) || (!all.ok && !isValid(active?.id ?? ""))}
          className={PRIMARY}
        >
          <span className="truncate">{all.ok || !nextMissing ? (correcting ? (correcting.rescore ? "Review change" : "Review correction") : "Submit score") : `Next: ${nextMissing.name}`}</span>
        </button>
      </div>

      <ConfirmScore dialogRef={dialogRef} entry={entry} onConfirm={confirm} {...{ note: scoreNote(activity), ...request.dialog }} {...(closed && !correcting ? TIME_UP_DIALOG : {})}>
        {all.ok && correcting && (
          <>
            <FromTo from={formatScore(correcting.from, decimals)} to={formatScore(all.total, decimals)} />
            <p className="text-sm text-prussian/75">out of 100</p>
            {wall && <DialogWallLine>{wall(all.total)}</DialogWallLine>}
            <ol aria-label="Points for each criterion, before and after" className="mt-3 max-h-[min(16rem,35dvh)] space-y-1 overflow-y-auto text-left">
              {criteria.map((c) => {
                const now = formatScore(all.breakdown[c.id], decimals);
                const was = given?.[c.id] === undefined ? "–" : formatScore(given[c.id], decimals);
                const changed = now !== was;
                return (
                  <li key={c.id} className={`flex items-baseline gap-3 rounded-lg px-3 py-1.5 ${changed ? "bg-white font-semibold ring-1 ring-regal/40" : ""}`}>
                    <span className="min-w-0 flex-1">{c.name}</span>
                    <span className="tabular">
                      {changed ? (
                        <>
                          {was} <span aria-hidden>→</span>
                          <span className="sr-only"> to </span> {now}
                        </>
                      ) : (
                        now
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
            {correcting.rescore ? (
              <RequestProblem error={request.error} />
            ) : (
              <ReasonField
                value={request.reason}
                onChange={request.setReason}
                error={request.error}
                choices={correcting.decides === "self" ? correcting.reasons : undefined}
              />
            )}
          </>
        )}
        {all.ok && !correcting && (
          <>
            <ul aria-label="Points for each criterion" className="mt-4 max-h-[min(22rem,45dvh)] space-y-1 overflow-y-auto text-left">
              {criteria.map((c) => (
                <li key={c.id} className="flex justify-between gap-4">
                  <span className="min-w-0 truncate font-semibold">{c.name}</span>
                  <span className="tabular shrink-0 font-bold">
                    {formatScore(all.breakdown[c.id], decimals)} / {formatBound(c.max)}
                  </span>
                </li>
              ))}
            </ul>
            <p className="tabular mt-3 text-6xl font-bold text-regal">{formatScore(all.total, decimals)}</p>
            <p className="text-sm text-prussian/75">out of 100</p>
            {wall && <DialogWallLine>{wall(all.total)}</DialogWallLine>}
          </>
        )}
      </ConfirmScore>
    </div>
  );
}
