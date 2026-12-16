import type { LedFinish, LedFont, LedTheme } from "./led-style";

/** Decimal places judges enter scores with. Three only for events; a pageant's sub-activities use 0 to 2. */
export type Decimals = 0 | 1 | 2 | 3;
/** Decimal places shown for averages and criteria totals in results. */
export type ResultDecimals = 0 | 1 | 2 | 3 | 4;

/**
 * draft: not started. live: judging is open. deliberation: an event without live scoring, once every entry is scored:
 * the judges review their scores and sign. ended: judging is closed.
 */
export type SessionState = "draft" | "live" | "deliberation" | "ended";

/** simple: one score per judge between min and max. criteria: judges score each criterion; totals are out of 100. */
export type ScoringMode = "simple" | "criteria";
/**
 * min: the lowest score a judge can give, in points (a score sheet's "lowest possible score", e.g. 28 of 40); none when
 * missing or 0. guide: what judges should look for, such as guide questions, shown on their screen while they score it.
 */
export type Criterion = { id: string; name: string; max: number; min?: number; guide?: string };
/** A criterion a special award counts: the event's own (`roundId` null) or one of its parts'. */
export type AwardCriterion = { roundId: string | null; criterionId: string };
/** A special award ("Best in Presentation"): entries ranked on the points of a few criteria, added up (see awards.ts). */
export type SpecialAward = { id: string; name: string; criteria: AwardCriterion[] };
/**
 * A special award as it stands, worked out on the server: what the desk, the results PDF, the live results and the LED
 * wall show. Ranks and totals only, never a judge's points.
 */
export type AwardStanding = {
  id: string;
  name: string;
  /** The criteria it counts, by name, and the most points they give together. */
  criteria: string[];
  max: number;
  /** Every judge has given points for every criterion it counts, to every entry still in. */
  complete: boolean;
  rows: { entryId: string; name: string; number: number; rank: number | null; total: number | null }[];
};
/** How criteria totals (out of 100) are shown: as a percentage, or scaled to 10. */
export type CriteriaDisplay = "percent" | "ten";

/** event: one scoring for every entry. pageant: candidates go through preliminary and pageant proper sub-activities, with cuts. */
export type ActivityKind = "event" | "pageant";
/** A pageant's two segments. Each carries a share of the overall score. */
export type Segment = "preliminary" | "proper";
/** In a cut's basis: the whole preliminary segment. Pageant proper sub-activities are listed by their ids. */
export const PRELIMINARY = "preliminary";

/**
 * A pageant sub-activity (e.g. Closed-door interview, Swimsuit, Q&A). Each has its own scoring, like a small
 * activity: the same judges score the candidates still in the running.
 */
export type Round = {
  id: string;
  segment: Segment;
  name: string;
  /** Order through the whole pageant: preliminary sub-activities first. */
  position: number;
  /**
   * Share in percent, as score sheets write it: of the overall score in the preliminary (adding up to its share) and in
   * pageant proper up to the first cut (adding up to the rest). Scores start over after a cut, so the sub-activities
   * after one add up to 100. A sub-activity's parts add up to its own share. (The math only uses shares relative to
   * the others a cut counts, so programs saved under older rules rank the same.)
   */
  weight: number;
  scoringMode: ScoringMode;
  min: number;
  max: number;
  decimals: Decimals;
  criteria: Criterion[];
  criteriaDisplay: CriteriaDisplay;
  /** Seconds judges get to score each candidate once they're shown, or null for no time limit. */
  timerSeconds: number | null;
  /** Pageant proper only: after this sub-activity, the top N candidates go through. Null for no cut. */
  cutSize: number | null;
  /** What ranks the cut: PRELIMINARY for the whole preliminary segment, and pageant proper sub-activity ids. */
  cutBasis: string[];
  /** Who went through, best first, once the organizer confirmed the cut; null until then. */
  cutEntryIds: string[] | null;
  /**
   * The chair of the board of judges' picks for each tie at this cut, which the organizer confirms it with; null until
   * they've sent them. See chairPicks. Undefined on a database without migration 048, which can't keep them: there
   * the organizer breaks the tie on the desk, as before.
   */
  cutTies: CutTie[] | null | undefined;
  /**
   * A part of a sub-activity (e.g. the Q&A of a closed-door interview), or null for a sub-activity. A sub-activity
   * with parts is only their container: judges score each part, and its weight is shared among them by theirs.
   */
  parentId: string | null;
  /**
   * Whether its scores go out as they come in (the default), or wait for a deliberation: its judges review and sign
   * them, then the organizer signs it off, and only then does the audience see them. A part follows its sub-activity.
   * True before migration 040.
   */
  liveScoring: boolean;
  /**
   * With a deliberation only: its judges score its candidates in any order, at their own pace, none shown one at a
   * time, and with no timer (see roundAtOwnPace). A part follows its sub-activity. False before migration 041.
   */
  independentScoring: boolean;
  /**
   * Scored live by criteria shown as percentages: the LED wall alone shows its totals out of 10 (see wallBoard). The
   * live results, tally and PDFs keep the percentages. A part follows its sub-activity. False before migration 042.
   */
  ledOutOfTen: boolean;
  /**
   * A preliminary sub-activity with parts judged candidate by candidate: it goes on judges' screens as a whole, and each
   * judge scores the candidate shown on every part before the next is shown (see partFor). No timer. Set on the
   * sub-activity only, never its parts. False before migration 045.
   */
  candidateOrder: boolean;
  /** When its deliberation started (ISO time), or null: the judges are reviewing it until it's signed off. */
  deliberationStartedAt: string | null;
  /** When the organizer signed off its deliberation (ISO time), or null: then its scores go out. Read with the board. */
  signedOffAt: string | null;
};

/** A name and designation printed as a signature line on the results PDF. */
export type Signatory = { name: string; designation: string };

export type DeviceStatus = "pending" | "approved" | "revoked";
export type JudgeDevice = { id: string; judgeId: string; pairingCode: string; label: string; status: DeviceStatus; createdAt: string };

export type Activity = {
  id: string;
  name: string;
  kind: ActivityKind;
  publicId: string;
  min: number;
  max: number;
  /** Decimal places judges enter scores with. */
  decimals: Decimals;
  /** Decimal places for averages and criteria totals on the live results, LED wall and PDF. Ranks tie on what is shown. */
  resultDecimals: ResultDecimals;
  /** Whether the public live results page shows ranks and sorts by placement. */
  showRank: boolean;
  /** The entry on the LED wall output, or null for an empty screen. */
  ledEntryId: string | null;
  /** LED wall shows the full-screen scoresheet instead of the green screen overlay. */
  ledFullscreen: boolean;
  /** LED wall hides scores until every judge has scored the entry on air. */
  ledHoldScores: boolean;
  /** LED wall keeps judges anonymous: a "?" in place of each judge's name and photo. */
  ledAnonymous: boolean;
  /** The LED wall's look: its font, colour theme and how rounded its panels are (see led-style.ts). */
  ledFont: LedFont;
  ledTheme: LedTheme;
  ledFinish: LedFinish;
  /**
   * The LED wall's average to its own decimal places while scores come in live, e.g. 2 with results to 1 (migration
   * 050). Null: as the results.
   */
  ledAverageDecimals: ResultDecimals | null;
  /** Special awards (migration 050): entries ranked on a few criteria. Empty before it, or with none. */
  specialAwards: SpecialAward[];
  /**
   * An event's deductions (migration 053), named when it's created: null when it has none. The organizer gives them
   * at the desk, with their points.
   */
  deductionTypes: DeductionType[] | null;
  /** The special award the LED wall shows in place of the entry on air, or null (migration 050). */
  ledAwardId: string | null;
  /**
   * A pageant's standings the LED wall shows in place of the candidate on air (migration 054): PRELIMINARY for the
   * preliminary's, or a cut sub-activity's id for that cut's; null for the candidate on air. See wallStandings.
   */
  ledStandings: string | null;
  /** The organizer who owns the activity; null when only the super admin manages it. */
  ownerId: string | null;
  scoringMode: ScoringMode;
  /** Criteria mode only; their max points add up to 100. */
  criteria: Criterion[];
  criteriaDisplay: CriteriaDisplay;
  /**
   * Live scoring (the default): the audience sees scores as they come in, and a submitted score is final. Without it the
   * audience sees no scores until the judges have signed (and there's no LED wall), a judge corrects their own score,
   * saying why, until they've signed, and the judges deliberate once every entry is scored. Events only; always true for
   * pageants.
   */
  liveScoring: boolean;
  /** In the deliberation, judges see each entry's rank and average (never each other's scores). Migration 032; off before it. */
  judgesSeeRanking: boolean;
  /** Without live scoring, judges score at their own pace, in any order (see atOwnPace). Migration 034. */
  independentScoring: boolean;
  /** Where it happens, when the organizer gave it ("Bldg 2, Room 204, 3rd floor"). Migration 035; null before it. */
  location: string | null;
  /**
   * An event's scoring timer: seconds judges get to score each entry shown (see showColumns and eventTimer), or null for
   * none. Migration 038. A pageant's are its sub-activities' (Round.timerSeconds).
   */
  timerSeconds: number | null;
  /** Judges' phones and tablets hide the screen when tilted off axis while judging. Migration 032; off before it. */
  privacyScreen: boolean;
  /** draft: not started, judges wait. live: judging is open. deliberation: judges review and sign. ended: judging is closed. */
  sessionState: SessionState;
  /** When the session ended with every judge's signature (an event without live scoring), or null. Its results show from then on. */
  signedOffAt: string | null;
  /** When the session last ended (ISO time), while it's ended; null before migration 020 or if it never has. */
  sessionEndedAt: string | null;
  /**
   * When the session first started (ISO time), or null if it never has. Resetting the scores keeps it: judging has
   * started once, so the panel of judges stays as it was (see judgesLocked).
   */
  sessionStartedAt: string | null;
  /**
   * When the activity was archived (ISO time), or null. Only an ended session can be, and for good: it can't be
   * reopened or changed after that, only read and deleted.
   */
  archivedAt: string | null;
  /** The entry every judge is scoring right now, chosen by the organizer. */
  currentEntryId: string | null;
  /**
   * The entry on screen before this one, and when judges were moved on from it (migration 028; null before then, or
   * before the first move): a score a judge confirmed just before the move still counts (see scoreWindowOpen).
   */
  previousEntryId: string | null;
  entryShownAt: string | null;
  /**
   * The sub-activity on screen, and when its scoring closed, as judges were moved on from previousEntryId (migration
   * 049): a late score counts only in that sub-activity, and only if it was given in time. Undefined on a database
   * without the migration, where the entry alone decides, as before.
   */
  previousRoundId: string | null | undefined;
  previousClosesAt: string | null | undefined;
  /** Pageant: the preliminary segment's share of the overall score, in percent. Pageant proper gets the rest. */
  preliminaryWeight: number;
  /** Pageant: the sub-activity being judged now. */
  currentRoundId: string | null;
  /**
   * Pageant: when the preliminary ended, and when pageant proper started (ISO times), or null. The preliminary runs
   * from the session's start until it ends; pageant proper from its own start to the session's end (see segmentPhase).
   * Null before migration 040.
   */
  preliminaryEndedAt: string | null;
  properStartedAt: string | null;
  /** Pageant: when it was paused in the break between the two (see pausedPageant), or null. Null before migration 047. */
  pausedAt: string | null;
  /** Pageant: when scoring closes for the candidate on screen, while a sub-activity's timer runs (ISO time). */
  scoringClosesAt: string | null;
  /**
   * Pageant: the violations the organizer can deduct points for during the preliminary, listed at setup, or null
   * when the pageant has no deductions. An empty list still allows deductions with a reason typed at the desk.
   */
  violations: Violation[] | null;
  createdAt: string;
};

/** An organizer account, as shown in the admin panel. Never includes the password hash. */
export type AdminAccount = {
  id: string;
  email: string;
  name: string;
  photoUrl: string | null;
};

/** Pageants: which segments a judge judges. all: both; or only the preliminary, or only pageant proper. */
export type JudgePanel = "all" | "preliminary" | "proper";

export type Judge = {
  id: string;
  /** Full name, e.g. "Maria Santos": on the results PDF and in the admin panel. */
  name: string;
  /** First and last name. Null for judges added before names were split; the full name stands in. */
  firstName: string | null;
  lastName: string | null;
  photoUrl: string | null;
  position: number;
  /** Chair of the board of judges: can move to the previous or next entry from their own screen. One per activity. */
  isChair: boolean;
  /** Pageants: which segments they judge. Always "all" for events. */
  panel: JudgePanel;
  /**
   * An event judged in parts whose parts have their own judges: the parts (rounds) they score. Null or missing: every
   * part (see onPanel). Migration 055.
   */
  parts?: string[] | null;
};

export type Entry = {
  id: string;
  name: string;
  /** Optional photo, shown on the LED wall and beside the name on the judges' screens. */
  photoUrl: string | null;
  position: number;
  /**
   * Its number in the full running order, when a pageant's sub-activity judges only some of the candidates:
   * candidates keep their number through every cut. Otherwise the number is the place in the list shown.
   */
  number?: number;
  /**
   * An event's details about it, as one line ("MX. IT", "Grade 10 · St. Mary's"), under its name on the LED wall.
   * Only the wall's pages add them (see withEntryDetails): judges' screens and the live results never carry them.
   */
  details?: string;
  /**
   * When the organizer marked it withdrawn (it can't go on: withdrew, fell ill, was disqualified), or null. A withdrawn
   * entry isn't ranked, isn't waited for and can't be scored; the scores it had stay on record (migration 043).
   */
  withdrawnAt?: string | null;
  /** Why, as the organizer gave it. Only the organizer's pages carry it, never the audience's. */
  withdrawnReason?: string | null;
  /** The team it represents in an overall (see overall.ts), or null. Migration 056. */
  teamId?: string | null;
};

/** A pageant violation set up in advance, e.g. "Late for call time", 1 point. */
export type Violation = { id: string; reason: string; points: number };

/**
 * An event's deduction, e.g. "Overtime". `perJudge`: its points come off each judge's score, so the result loses all of
 * them; otherwise they come off the judges' scores added up (the total raw score), so it loses its share.
 */
export type DeductionType = { id: string; name: string; perJudge: boolean };

/**
 * Points taken off a candidate's preliminary score for a violation, with its reason; or off an event entry's score,
 * named for its deduction (`perJudge` as its DeductionType's, from migration 053). Only the organizer sees them listed
 * (on the desk and the results PDFs); everyone else sees totals.
 */
export type Deduction = { id: string; entryId: string; points: number; reason: string; createdAt: string; perJudge?: boolean };

export type Score = {
  entryId: string;
  judgeId: string;
  value: number;
  /** The pageant sub-activity it was given in; null (or missing) for events. */
  roundId?: string | null;
  /**
   * Criteria scoring: the points given for each criterion, by criterion id. Loaded only for the judges' score sheets
   * (withBreakdowns); missing everywhere else.
   */
  breakdown?: Record<string, number> | null;
};

/** Everything a scoreboard needs to render one activity. */
export type Board = {
  activity: Activity;
  judges: Judge[];
  entries: Entry[];
  scores: Score[];
  /** A pageant's sub-activities in order; empty for events. */
  rounds: Round[];
  /**
   * The activity's deductions, which its rankings count. A pageant's reasons are on boards loaded for the organizer
   * (getAdminBoard) alone; elsewhere (the judges' screens, the public results) it has their points, which its standings
   * count, with the reasons blank. An event's are on every board too: on the public results without their reasons,
   * and only once the results are out.
   */
  deductions?: Deduction[];
  /**
   * The public pages while the scores are held back (an event without live scoring, before its judges sign): which judge
   * has scored which entry, without the scores. The audience can follow progress; the values stay with the judges.
   */
  scored?: ScoredMark[];
  /** The public pages: the organizer's name and logo (the photo on their account), when they've added one. */
  organizer?: { name: string; logoUrl: string } | null;
  /**
   * An event without live scoring deliberated before ties were broken by corrected scores: the ties its chair put in
   * order (see ties.ts), which still hold for it. Empty for other activities, and left off the public pages until the
   * results are out.
   */
  tieBreaks?: TieBreak[];
  /** The public pages, once the results are out: each special award's standing (see awards.ts). */
  awards?: AwardStanding[];
};

/** A tie in the ranking the chair of the board of judges broke: the tied entries in their order, highest first, and why. */
/** A tie at a cut, broken: the tied candidates (see tieKey), and the ones who go through (or all of them) in order. */
export type CutTie = { key: string; picks: string[] };

export type TieBreak = { tieKey: string; entryIds: string[]; reason: string; judgeId: string | null; createdAt: string };

/** A score that's in, without its value (see Board.scored). */
export type ScoredMark = { entryId: string; judgeId: string; roundId: string | null };

/**
 * A judge's signature after deliberating. drawn: drawn on a touchscreen, kept as SVG path data in a 600 × 200 box;
 * checked: they ticked "(Sgd.)" on a screen without touch.
 */
export type JudgeSignature = { judgeId: string; method: "drawn" | "checked"; drawing: string | null; signedAt: string };

/**
 * What an action did. A refusal can carry a `code` for the screen to act on rather than its words, which may change:
 * "draft-gone", the draft being created was already created or deleted in another window.
 */
export type ActionResult = { ok: true; message?: string } | { ok: false; error: string; code?: "draft-gone" };
