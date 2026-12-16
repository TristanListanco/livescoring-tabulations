import "server-only";
import { unstable_cache } from "next/cache";
import { connection } from "next/server";
import { cache } from "react";
import { LIVE_BOARD_TAG, liveBoardTag } from "./live-cache";
import { isUuid, normalizeCode } from "./codes";
import { codeLookup, openCode, sealCode, vaultReady } from "./code-vault";
import { log } from "./log";
import { nameParts } from "./names";
import { countFirst, readAll } from "./read-all";
import { publicRounds, withheldRounds } from "./pageant";
import { withheldScores } from "./scoring";
import { awardStandings, parseAwards } from "./awards";
import { toLedFinish, toLedFont, toLedTheme } from "./led-style";
import { db, ORGANIZER_BUCKET, photoUrl } from "./supabase/server";
import type { Correction } from "./corrections";
import { detailsLine, toEntryDetails, toEntryFields, type EntryDetails, type EntryField } from "./entry-details";
import type { BrokenTie } from "./ties";
import type { Activity, AdminAccount, Board, Criterion, Decimals, Deduction, DeductionType, Entry, Judge, JudgeDevice, JudgeSignature, ResultDecimals, Round, Score, SessionState, Signatory, Violation } from "./types";

export type ActivityRow = {
  id: string;
  name: string;
  public_id: string;
  min_score: number | string;
  max_score: number | string;
  decimals: number;
  show_rank?: boolean;
  led_entry_id?: string | null;
  led_fullscreen?: boolean;
  led_hold_scores?: boolean;
  led_anonymous?: boolean;
  led_font?: string;
  led_theme?: string;
  led_finish?: string;
  /** Migration 050. */
  led_average_decimals?: number | null;
  special_awards?: unknown;
  led_award_id?: string | null;
  /** Migration 054. */
  led_standings?: string | null;
  /** Migration 053. */
  deduction_types?: unknown;
  owner_id?: string | null;
  session_state?: string;
  /** Migration 020. */
  session_ended_at?: string | null;
  session_started_at?: string | null;
  archived_at?: string | null;
  /** Migration 021. */
  live_scoring?: boolean;
  signed_off_at?: string | null;
  /** Migration 032. */
  judges_see_ranking?: boolean;
  /** Migration 033. */
  /** Migration 034. */
  independent_scoring?: boolean;
  /** Migration 035. */
  location?: string | null;
  /** Migration 038. */
  timer_seconds?: number | null;
  privacy_screen?: boolean;
  current_entry_id?: string | null;
  /** Migration 028. */
  previous_entry_id?: string | null;
  entry_shown_at?: string | null;
  /** Migration 049. */
  previous_round_id?: string | null;
  previous_closes_at?: string | null;
  scoring_mode?: string;
  criteria?: unknown;
  criteria_display?: string;
  result_decimals?: number;
  kind?: string;
  preliminary_weight?: number | string;
  current_round_id?: string | null;
  /** Migration 040. */
  preliminary_ended_at?: string | null;
  proper_started_at?: string | null;
  /** Migration 047. */
  paused_at?: string | null;
  scoring_closes_at?: string | null;
  violations?: unknown;
  created_at: string;
};
type RoundRow = {
  id: string;
  segment: string;
  name: string;
  position: number;
  weight: number | string;
  scoring_mode: string;
  min_score: number | string;
  max_score: number | string;
  decimals: number;
  criteria: unknown;
  criteria_display: string;
  timer_seconds: number | null;
  cut_size: number | null;
  cut_basis: unknown;
  cut_entry_ids: unknown;
  /** Migration 048. */
  cut_ties?: unknown;
  parent_id?: string | null;
  /** Migration 040. */
  live_scoring?: boolean;
  deliberation_started_at?: string | null;
  independent_scoring?: boolean;
  led_out_of_ten?: boolean;
  candidate_order?: boolean;
};
type AdminRow = { id: string; email: string; name: string; photo_path: string | null };
type JudgeRow = {
  id: string;
  name: string;
  first_name?: string | null;
  last_name?: string | null;
  photo_path: string | null;
  position: number;
  is_chair?: boolean;
  panel?: string;
  part_ids?: string[] | null;
};
type EntryRow = {
  id: string;
  name: string;
  photo_path?: string | null;
  position: number;
  withdrawn_at?: string | null;
  withdrawn_reason?: string | null;
  team_id?: string | null;
};
type ScoreRow = { entry_id: string; judge_id: string; value: number | string; round_id?: string | null };
type DeductionRow = { id: string; entry_id: string; points: number | string; reason: string; created_at: string; per_judge?: boolean };

const toDeduction = (row: DeductionRow): Deduction => ({
  id: row.id,
  entryId: row.entry_id,
  points: Number(row.points),
  reason: row.reason,
  createdAt: row.created_at,
  perJudge: row.per_judge === true,
});

// "*" rather than a column list so the app keeps working on databases that
// haven't run the migrations in supabase/migrations/ yet.
const ACTIVITY_COLUMNS = "*";

function fail(error: { message: string } | null): asserts error is null {
  if (error) throw new Error(error.message);
}

/** Criteria are stored as JSON; anything malformed is dropped rather than trusted. */
function toCriteria(value: unknown): Criterion[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((c): c is { id: unknown; name: unknown; max: unknown; min?: unknown; guide?: unknown } => typeof c === "object" && c !== null)
    .map((c) => {
      const max = Number(c.max);
      const min = Number(c.min ?? 0);
      const guide = typeof c.guide === "string" ? c.guide.trim() : "";
      // A lowest score only counts when it's below the criterion's points.
      return { id: String(c.id), name: String(c.name), max, ...(min > 0 && min < max ? { min } : {}), ...(guide ? { guide } : {}) };
    })
    .filter((c) => c.id && c.name && Number.isFinite(c.max) && c.max > 0);
}

/** A pageant's violations, stored as JSON: null when it has no deductions (or before migration 015). Malformed ones are dropped. */
function toViolations(value: unknown): Violation[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .filter((v): v is { id: unknown; reason: unknown; points: unknown } => typeof v === "object" && v !== null)
    .map((v) => ({ id: String(v.id), reason: String(v.reason), points: Number(v.points) }))
    .filter((v) => v.id && v.reason && Number.isFinite(v.points) && v.points > 0);
}

/** An event's deductions, stored as JSON: null when it has none (or before migration 053). Malformed ones are dropped. */
function toDeductionTypes(value: unknown): DeductionType[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .filter((v): v is { id: unknown; name: unknown; perJudge: unknown } => typeof v === "object" && v !== null)
    .map((v) => ({ id: String(v.id ?? ""), name: String(v.name ?? ""), perJudge: v.perJudge === true }))
    .filter((v) => v.id && v.name);
}

/** A session state as stored; anything unknown reads as not started. */
export const toSessionState = (value: string | undefined): SessionState =>
  value === "live" || value === "deliberation" || value === "ended" ? value : "draft";

/** 2 on databases without migration 007. */
function toResultDecimals(value: number | undefined): ResultDecimals {
  const places = Number(value ?? 2);
  return (Number.isInteger(places) && places >= 0 && places <= 4 ? places : 2) as ResultDecimals;
}

export function toActivity(row: ActivityRow): Activity {
  return {
    id: row.id,
    name: row.name,
    publicId: row.public_id,
    min: Number(row.min_score),
    max: Number(row.max_score),
    decimals: row.decimals as Decimals,
    resultDecimals: toResultDecimals(row.result_decimals),
    showRank: row.show_rank ?? true,
    ledEntryId: row.led_entry_id ?? null,
    ledFullscreen: row.led_fullscreen ?? false,
    ledHoldScores: row.led_hold_scores ?? false,
    ledAnonymous: row.led_anonymous ?? false,
    // Databases without migration 014 show the wall's original look.
    ledFont: toLedFont(row.led_font),
    ledTheme: toLedTheme(row.led_theme),
    ledFinish: toLedFinish(row.led_finish),
    ledAverageDecimals: row.led_average_decimals === 0 || row.led_average_decimals === 1 || row.led_average_decimals === 2 || row.led_average_decimals === 3 ? row.led_average_decimals : null,
    // Before migration 050 there are none.
    specialAwards: parseAwards(row.special_awards),
    deductionTypes: row.kind === "event" ? toDeductionTypes(row.deduction_types) : null,
    ledAwardId: row.led_award_id ?? null,
    ledStandings: row.kind === "pageant" ? (row.led_standings ?? null) : null,
    ownerId: row.owner_id ?? null,
    // Pageants always score live; databases without migration 021 do too.
    liveScoring: row.kind === "pageant" ? true : (row.live_scoring ?? true),
    judgesSeeRanking: row.judges_see_ranking ?? false,
    independentScoring: row.independent_scoring ?? false,
    location: row.location ?? null,
    timerSeconds: row.kind === "pageant" ? null : (row.timer_seconds ?? null),
    privacyScreen: row.privacy_screen ?? false,
    sessionState: toSessionState(row.session_state),
    sessionEndedAt: row.session_state === "ended" ? (row.session_ended_at ?? null) : null,
    sessionStartedAt: row.session_started_at ?? null,
    signedOffAt: row.session_state === "ended" ? (row.signed_off_at ?? null) : null,
    archivedAt: row.archived_at ?? null,
    currentEntryId: row.current_entry_id ?? null,
    previousEntryId: row.previous_entry_id ?? null,
    entryShownAt: row.entry_shown_at ?? null,
    previousRoundId: row.previous_round_id,
    previousClosesAt: row.previous_closes_at,
    scoringMode: row.scoring_mode === "criteria" ? "criteria" : "simple",
    criteria: toCriteria(row.criteria),
    criteriaDisplay: row.criteria_display === "ten" ? "ten" : "percent",
    kind: row.kind === "pageant" ? "pageant" : "event",
    preliminaryWeight: Number(row.preliminary_weight ?? 0),
    currentRoundId: row.current_round_id ?? null,
    preliminaryEndedAt: row.preliminary_ended_at ?? null,
    properStartedAt: row.proper_started_at ?? null,
    pausedAt: row.paused_at ?? null,
    scoringClosesAt: row.scoring_closes_at ?? null,
    violations: toViolations(row.violations),
    createdAt: row.created_at,
  };
}

/** A JSON list of ids; anything else is dropped. */
const toIds = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

function toRound(row: RoundRow): Round {
  return {
    id: row.id,
    segment: row.segment === "proper" ? "proper" : "preliminary",
    name: row.name,
    position: row.position,
    weight: Number(row.weight),
    scoringMode: row.scoring_mode === "criteria" ? "criteria" : "simple",
    min: Number(row.min_score),
    max: Number(row.max_score),
    decimals: row.decimals as Decimals,
    criteria: toCriteria(row.criteria),
    criteriaDisplay: row.criteria_display === "ten" ? "ten" : "percent",
    timerSeconds: row.timer_seconds ?? null,
    cutSize: row.cut_size ?? null,
    cutBasis: toIds(row.cut_basis),
    cutEntryIds: Array.isArray(row.cut_entry_ids) ? toIds(row.cut_entry_ids) : null,
    // Undefined without migration 048: no column to read.
    cutTies:
      row.cut_ties === undefined
        ? undefined
        : Array.isArray(row.cut_ties)
          ? row.cut_ties.flatMap((t) => (t && typeof t === "object" && typeof t.key === "string" ? [{ key: t.key, picks: toIds(t.picks) }] : []))
          : null,
    // Null on databases without migration 012, where sub-activities have no parts.
    parentId: row.parent_id ?? null,
    liveScoring: row.live_scoring ?? true,
    independentScoring: row.independent_scoring ?? false,
    ledOutOfTen: row.led_out_of_ten ?? false,
    candidateOrder: row.candidate_order ?? false,
    deliberationStartedAt: row.deliberation_started_at ?? null,
    signedOffAt: null,
  };
}

const toJudge = (row: JudgeRow): Judge => ({
  id: row.id,
  name: row.name,
  firstName: row.first_name ?? null,
  lastName: row.last_name ?? null,
  photoUrl: photoUrl(row.photo_path),
  position: row.position,
  isChair: row.is_chair ?? false,
  // "all" on databases without migration 013.
  panel: row.panel === "preliminary" || row.panel === "proper" ? row.panel : "all",
  // Every part on databases without migration 055.
  parts: row.part_ids?.length ? row.part_ids : null,
});
const toEntry = (row: EntryRow): Entry => ({
  id: row.id,
  name: row.name,
  photoUrl: photoUrl(row.photo_path ?? null),
  position: row.position,
  // Null on databases without migration 043.
  withdrawnAt: row.withdrawn_at ?? null,
  withdrawnReason: row.withdrawn_reason ?? null,
  // Null on databases without migration 056.
  teamId: row.team_id ?? null,
});
const toScore = (row: ScoreRow): Score => ({ entryId: row.entry_id, judgeId: row.judge_id, value: Number(row.value), roundId: row.round_id ?? null });

const toAdmin = (row: AdminRow): AdminAccount => ({
  id: row.id,
  email: row.email,
  name: row.name,
  photoUrl: photoUrl(row.photo_path, ORGANIZER_BUCKET),
});

export type ActivitySummary = Activity & { judgeCount: number; entryCount: number; scoreCount: number; organizer: string | null };

/** An organizer's activities, or with null the super admin's own (activities no organizer owns). */
/**
 * The archived activities this admin owns (`ownerId`, or the super admin's own with null), newest archived first: just
 * what the sidebar lists, read when it's opened.
 */
export async function listArchivedActivities(ownerId: string | null): Promise<{ id: string; name: string }[]> {
  await connection();
  let query = db().from("activities").select("id, name").not("archived_at", "is", null).order("archived_at", { ascending: false });
  query = ownerId ? query.eq("owner_id", ownerId) : query.is("owner_id", null);
  const { data, error } = await query;
  fail(error);
  return (data ?? []) as { id: string; name: string }[];
}

/**
 * The activities still in use, newest first, with how many judges, entries and scores each has. Archived ones are left
 * to listArchivedActivities: an organizer's archive only grows, and this list is read again every few seconds while
 * shows run.
 */
export async function listActivities(ownerId: string | null): Promise<ActivitySummary[]> {
  await connection();
  let query = db()
    .from("activities")
    .select(
      `${ACTIVITY_COLUMNS}, owner:admins!activities_owner_id_fkey(name), judges!judges_activity_id_fkey(count), entries!entries_activity_id_fkey(count), scores!scores_activity_id_fkey(count)`,
    )
    .is("archived_at", null)
    .order("created_at", { ascending: false });
  query = ownerId ? query.eq("owner_id", ownerId) : query.is("owner_id", null);
  const { data, error } = await query;
  fail(error);
  type Row = ActivityRow & Record<"judges" | "entries" | "scores", { count: number }[]> & { owner: { name: string } | null };
  return (data as unknown as Row[]).map((row) => ({
    ...toActivity(row),
    organizer: row.owner?.name ?? null,
    judgeCount: row.judges[0]?.count ?? 0,
    entryCount: row.entries[0]?.count ?? 0,
    scoreCount: row.scores[0]?.count ?? 0,
  }));
}

/**
 * Something a running activity is waiting on its organizer for, on the list of activities: judges' devices to approve,
 * the first entry to show, an entry every judge has scored (show the next), every entry scored (end the session, or
 * start the deliberation), or every judge signed (end the session).
 */
export type Attention =
  | { kind: "devices"; count: number }
  | { kind: "first" }
  | { kind: "next" }
  | { kind: "end" }
  | { kind: "deliberate" }
  | { kind: "signed" };

/**
 * What each of these activities is waiting on its organizer for (see Attention), in three small reads for the whole
 * list however many rooms are running. A read that fails leaves its signal out rather than the list.
 */
export async function listAttention(activities: ActivitySummary[]): Promise<Map<string, Attention[]>> {
  const running = activities.filter((a) => !a.archivedAt && a.sessionState !== "ended");
  // Events only past the devices: a pageant's desk moves through sub-activities, not one running order.
  const live = running.filter((a) => a.kind !== "pageant" && a.sessionState === "live");
  const deliberating = running.filter((a) => a.sessionState === "deliberation");
  const onScreen = live.flatMap((a) => (a.currentEntryId ? [a.currentEntryId] : []));
  const read = async <T>(run: () => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> => {
    try {
      const { data, error } = await run();
      return error ? [] : ((data ?? []) as T[]);
    } catch {
      return [];
    }
  };
  const [devices, scores, signatures] = await Promise.all([
    running.length
      ? read<{ judges: { activity_id: string } }>(() =>
          db()
            .from("judge_devices")
            .select("judges!inner(activity_id)")
            .eq("status", "pending")
            .in(
              "judges.activity_id",
              running.map((a) => a.id),
            ),
        )
      : [],
    onScreen.length ? read<{ activity_id: string; entry_id: string }>(() => db().from("scores").select("activity_id, entry_id").in("entry_id", onScreen)) : [],
    deliberating.length
      ? read<{ activity_id: string }>(() =>
          db()
            .from("judge_signatures")
            .select("activity_id")
            .in(
              "activity_id",
              deliberating.map((a) => a.id),
            ),
        )
      : [],
  ]);
  const count = (ids: string[]) => ids.reduce((map, id) => map.set(id, (map.get(id) ?? 0) + 1), new Map<string, number>());
  const pending = count(devices.map((d) => d.judges.activity_id));
  const scoredOnScreen = count(scores.map((s) => s.activity_id));
  const signed = count(signatures.map((s) => s.activity_id));

  const attention = new Map<string, Attention[]>();
  for (const a of running) {
    const items: Attention[] = [];
    const devicesWaiting = pending.get(a.id) ?? 0;
    if (devicesWaiting) items.push({ kind: "devices", count: devicesWaiting });
    if (live.includes(a) && a.judgeCount > 0 && a.entryCount > 0) {
      if (a.scoreCount >= a.judgeCount * a.entryCount) items.push({ kind: a.liveScoring ? "end" : "deliberate" });
      else if (!a.currentEntryId) items.push({ kind: "first" });
      else if ((scoredOnScreen.get(a.id) ?? 0) >= a.judgeCount) items.push({ kind: "next" });
    }
    if (a.sessionState === "deliberation" && a.judgeCount > 0 && (signed.get(a.id) ?? 0) >= a.judgeCount) items.push({ kind: "signed" });
    if (items.length) attention.set(a.id, items);
  }
  return attention;
}

/** An organizer's activities by name, for their account page. Only these columns are read. */
export async function listOrganizerActivityNames(ownerId?: string): Promise<{ id: string; name: string; organizer: string; sessionState: SessionState }[]> {
  await connection();
  let query = db()
    .from("activities")
    .select("id, name, session_state, owner:admins!activities_owner_id_fkey(name)")
    .not("owner_id", "is", null)
    .order("created_at", { ascending: false });
  if (ownerId) query = query.eq("owner_id", ownerId);
  const { data, error } = await query;
  fail(error);
  type Row = { id: string; name: string; session_state: string | null; owner: { name: string } | null };
  return (data as unknown as Row[]).map((row) => ({ id: row.id, name: row.name, organizer: row.owner?.name ?? "", sessionState: toSessionState(row.session_state ?? undefined) }));
}

/** An organizer's activity on the super admin's activity list: how the show is going, never what was scored. */
export type OrganizerActivityStatus = {
  id: string;
  name: string;
  kind: Activity["kind"];
  organizer: string;
  sessionState: SessionState;
  /** Whether its scores show as they come in (see sessionLabel): "Live" rather than "Judging" while it runs. */
  liveScoring: boolean;
  /** A pageant's segments (see segmentStatus): the break between them isn't "Live". */
  preliminaryEndedAt: string | null;
  properStartedAt: string | null;
  judgeCount: number;
  entryCount: number;
  scoreCount: number;
  createdAt: string;
};

/** How many of organizers' activities the super admin's list shows at a time. */
export const ORGANIZER_ACTIVITIES_PAGE = 50;

/** A row's created_at as the database writes it, which a page of the list starts after. */
const isTimestamp = (value: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:\d{2})?)$/.test(value);

/**
 * Organizers' activities for the super admin's list: its name, who runs it, whether judging has started and how many
 * scores are in. Only these columns and counts are read; judges, entries and scores stay private.
 *
 * Every live one, then the rest newest first, a page at a time: those created before `before` (the last one on the page
 * before), or the newest. `older` is where the next page starts, if there is one. A page is read along an index in this
 * order (migration 023), so the counts are read for its activities alone, however many there are.
 */
export async function listOrganizerActivities(
  before?: string,
): Promise<{ live: OrganizerActivityStatus[]; activities: OrganizerActivityStatus[]; older: string | null }> {
  await connection();
  const after = before && isTimestamp(before) ? before : undefined;
  const counts =
    "session_state, live_scoring, preliminary_ended_at, proper_started_at, created_at, owner:admins!activities_owner_id_fkey(name), judges!judges_activity_id_fkey(count), entries!entries_activity_id_fkey(count), scores!scores_activity_id_fkey(count)";
  type Row = {
    id: string;
    name: string;
    kind?: string;
    session_state?: string;
    live_scoring?: boolean;
    preliminary_ended_at?: string | null;
    proper_started_at?: string | null;
    created_at: string;
    owner: { name: string } | null;
  } & Record<
    "judges" | "entries" | "scores",
    { count: number }[]
  >;
  const read = async (live: boolean): Promise<OrganizerActivityStatus[]> => {
    const query = (columns: string) => {
      const list = db().from("activities").select(columns).not("owner_id", "is", null).order("created_at", { ascending: false });
      if (live) return list.eq("session_state", "live");
      return (after ? list.lt("created_at", after) : list).neq("session_state", "live").limit(ORGANIZER_ACTIVITIES_PAGE + 1);
    };
    // With the activity's kind when the database has it (migration 011), so a pageant isn't counted like an event.
    let { data, error } = await query(`id, name, kind, ${counts}`);
    if (error && /kind/.test(error.message)) ({ data, error } = await query(`id, name, ${counts}`));
    fail(error);
    return (data as unknown as Row[]).map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind === "pageant" ? "pageant" : "event",
      organizer: row.owner?.name ?? "",
      sessionState: toSessionState(row.session_state),
      liveScoring: row.live_scoring ?? true,
      preliminaryEndedAt: row.preliminary_ended_at ?? null,
      properStartedAt: row.proper_started_at ?? null,
      judgeCount: row.judges[0]?.count ?? 0,
      entryCount: row.entries[0]?.count ?? 0,
      scoreCount: row.scores[0]?.count ?? 0,
      createdAt: row.created_at,
    }));
  };
  // Live ones lead the first page only.
  const [live, page] = await Promise.all([after ? [] : read(true), read(false)]);
  const activities = page.slice(0, ORGANIZER_ACTIVITIES_PAGE);
  return { live, activities, older: page.length > ORGANIZER_ACTIVITIES_PAGE ? activities.at(-1)!.createdAt : null };
}

// Organizer accounts -------------------------------------------------------------

export type AdminSummary = AdminAccount & { activityCount: number; createdAt: string };

export async function listAdmins(): Promise<AdminSummary[]> {
  await connection();
  const { data, error } = await db()
    .from("admins")
    .select("id, email, name, photo_path, created_at, activities!activities_owner_id_fkey(count)")
    .order("name");
  fail(error);
  type Row = AdminRow & { created_at: string; activities: { count: number }[] };
  return (data as unknown as Row[]).map((row) => ({ ...toAdmin(row), createdAt: row.created_at, activityCount: row.activities[0]?.count ?? 0 }));
}

export async function getAdmin(id: string): Promise<AdminAccount | null> {
  await connection();
  if (!isUuid(id)) return null;
  const { data, error } = await db().from("admins").select("id, email, name, photo_path").eq("id", id).maybeSingle();
  fail(error);
  return data ? toAdmin(data as AdminRow) : null;
}

/** The super admin's profile photo (migration 053), or null: none set, or no table to keep it in yet. */
export const superAdminPhoto = cache(async (): Promise<string | null> => {
  const { data, error } = await db().from("super_admin").select("photo_path").maybeSingle();
  return error ? null : photoUrl((data as { photo_path: string | null } | null)?.photo_path ?? null, ORGANIZER_BUCKET);
});

/** For signing in and checking sessions only: includes the password hash. */
export async function getAdminCredentials(idOrEmail: string): Promise<{ admin: AdminAccount; passwordHash: string } | null> {
  const column = isUuid(idOrEmail) ? "id" : "email";
  if (column === "email" && !idOrEmail.includes("@")) return null;
  const { data, error } = await db()
    .from("admins")
    .select("id, email, name, photo_path, password_hash")
    .eq(column, column === "email" ? idOrEmail.trim().toLowerCase() : idOrEmail)
    .maybeSingle();
  fail(error);
  if (!data) return null;
  const row = data as AdminRow & { password_hash: string };
  return { admin: toAdmin(row), passwordHash: row.password_hash };
}

type BoardRows = {
  judges: { data: unknown; error: { message: string } | null };
  entries: { data: unknown; error: { message: string } | null };
  scores: { data: unknown; error: { message: string } | null };
  rounds: { data: unknown; error: { message: string } | null } | null;
  tieBreaks: { data: unknown; error: { message: string } | null };
  /** Missing in boards read elsewhere (and before migration 040): no sub-activity is signed off then. */
  signoffs?: { data: unknown; error: unknown };
  /** The activity's deductions; missing in boards read elsewhere. */
  deductions?: { data: unknown; error: { message: string } | null };
};

/**
 * A board from its rows, with its sub-activities: a pageant's, or an event's parts (see event-parts.ts). An event
 * without parts has none (and a database before 011, no table).
 */
function toBoard(activity: Activity, rows: BoardRows): Board {
  fail(rows.judges.error);
  fail(rows.entries.error);
  fail(rows.scores.error);
  // Counted in an event's results, and a pageant's standings (the LED wall shows them): a read that failed fails the
  // board rather than ranking it without them.
  const pageantDeducts = activity.kind === "pageant" && activity.violations !== null;
  const deductions = (activity.deductionTypes !== null || pageantDeducts) && rows.deductions ? rows.deductions : null;
  if (deductions) fail(deductions.error);
  const pageant = activity.kind === "pageant";
  if (pageant && rows.rounds) fail(rows.rounds.error);
  return {
    activity,
    judges: (rows.judges.data as JudgeRow[]).map(toJudge),
    entries: (rows.entries.data as EntryRow[]).map(toEntry),
    scores: (rows.scores.data as unknown as ScoreRow[]).map(toScore),
    rounds: rows.rounds && !rows.rounds.error ? withSignoffs((rows.rounds.data as RoundRow[]).map(toRound), rows.signoffs ?? null) : [],
    tieBreaks:
      activity.kind === "event" && !activity.liveScoring && !rows.tieBreaks.error
        ? (rows.tieBreaks.data as TieBreakRow[]).map((r) => ({ tieKey: r.tie_key, entryIds: r.entry_ids, reason: r.reason, judgeId: r.judge_id, createdAt: r.created_at }))
        : [],
    // A pageant's with their points alone: what they were for is the organizer's (getAdminBoard reads them whole).
    ...(deductions ? { deductions: (deductions.data as DeductionRow[]).map((r) => (pageantDeducts ? { ...toDeduction(r), reason: "" } : toDeduction(r))) } : {}),
  };
}

type TieBreakRow = { tie_key: string; entry_ids: string[]; reason: string; judge_id: string | null; created_at: string };

/** Each sub-activity's sign-off of its deliberation, from round_signoffs. None before migration 040. */
function withSignoffs(rounds: Round[], signoffs: { data: unknown; error: unknown } | null): Round[] {
  if (!signoffs || signoffs.error || !Array.isArray(signoffs.data)) return rounds;
  const at = new Map((signoffs.data as { round_id: string; signed_at: string }[]).map((s) => [s.round_id, s.signed_at]));
  return rounds.map((r) => ({ ...r, signedOffAt: at.get(r.id) ?? null }));
}

/** An activity's judges, entries, scores and sub-activities, read together. */
function boardRows(activityId: string) {
  return Promise.all([
    // "*" so judges, entries and scores load on databases without the newer columns (migrations 007, 008 and 011).
    db().from("judges").select("*").eq("activity_id", activityId).order("position").order("created_at"),
    db().from("entries").select("*").eq("activity_id", activityId).order("position").order("created_at"),
    // A big pageant has more scores than one read returns: they come a page at a time, oldest first.
    readAll((from, to) => db().from("scores").select("*", { count: countFirst(from) }).eq("activity_id", activityId).order("created_at").order("id").range(from, to)),
    db().from("rounds").select("*").eq("activity_id", activityId).order("position").order("created_at"),
    // An event's broken ties (migration 026). Missing before it, when there's nowhere to keep them.
    db().from("tie_breaks").select("tie_key, entry_ids, reason, judge_id, created_at").eq("activity_id", activityId),
    // A pageant's sub-activities signed off after their deliberation (migration 040).
    db().from("round_signoffs").select("round_id, signed_at").eq("activity_id", activityId),
    // Its deductions, which an event's results and a pageant's standings count ("*": per_judge comes with migration
    // 053). A pageant's reasons are the organizer's alone (see toBoard and getAdminBoard).
    db().from("deductions").select("*").eq("activity_id", activityId).order("created_at"),
  ]).then(([judges, entries, scores, rounds, tieBreaks, signoffs, deductions]) => ({ judges, entries, scores, rounds, tieBreaks, signoffs, deductions }));
}

async function loadBoard(activity: Activity): Promise<Board> {
  return toBoard(activity, await boardRows(activity.id));
}

export async function getActivity(id: string): Promise<Activity | null> {
  await connection();
  if (!isUuid(id)) return null;
  const { data, error } = await db().from("activities").select(ACTIVITY_COLUMNS).eq("id", id).maybeSingle();
  fail(error);
  return data ? toActivity(data as ActivityRow) : null;
}

/**
 * An activity with its judges, entries and scores. The activity and the rest are read at once, one round trip to the
 * database rather than two: every admin page, judge's screen and refresh reads a board.
 */
export const getBoard = cache(async (id: string): Promise<Board | null> => {
  await connection();
  if (!isUuid(id)) return null;
  const [activity, rows] = await Promise.all([db().from("activities").select(ACTIVITY_COLUMNS).eq("id", id).maybeSingle(), boardRows(id)]);
  fail(activity.error);
  return activity.data ? toBoard(toActivity(activity.data as ActivityRow), rows) : null;
});

/**
 * A board for the organizer: with a pageant's deductions and their reasons, which only the desk, the results PDFs and
 * the organizer's actions see. Judges' screens and the public pages use getBoard and getLiveBoard, with their points
 * alone.
 */
export const getAdminBoard = cache(async (id: string): Promise<Board | null> => {
  // The deductions are read alongside the board, not after it (an event's come with every board; before migration
  // 015, no table).
  const [board, deductions] = await Promise.all([
    getBoard(id),
    isUuid(id) ? db().from("deductions").select("id, entry_id, points, reason, created_at").eq("activity_id", id).order("created_at") : null,
  ]);
  if (!board || board.activity.violations === null || !deductions) return board;
  const { data, error } = deductions;
  fail(error);
  return { ...board, deductions: (data as DeductionRow[]).map(toDeduction) };
});

/**
 * The board with each score's points per criterion, for the judges' score sheets and the special awards. Only the
 * server reads them (the exports, the awards' standings and ties): the boards the judges' screens and public pages
 * are sent never carry them.
 */
export function withBreakdowns(board: Board): Promise<Board> {
  // Once per board: a download can want them more than once (the judges' sheets, the special awards).
  let loaded = breakdowns.get(board);
  if (!loaded) breakdowns.set(board, (loaded = readBreakdowns(board)));
  return loaded;
}
const breakdowns = new WeakMap<Board, Promise<Board>>();

async function readBreakdowns(board: Board): Promise<Board> {
  // A pageant's points are each sub-activity's, and so are an event's in parts.
  const pageant = board.activity.kind === "pageant" || board.rounds.length > 0;
  const { data, error } = await readAll((from, to) =>
    db()
      .from("scores")
      .select(pageant ? "entry_id, judge_id, round_id, breakdown" : "entry_id, judge_id, breakdown", { count: countFirst(from) })
      .eq("activity_id", board.activity.id)
      .order("created_at")
      .order("id")
      .range(from, to),
  );
  fail(error);
  const key = (entryId: string, judgeId: string, roundId: string | null | undefined) => `${entryId}|${judgeId}|${roundId ?? ""}`;
  const points = new Map<string, Record<string, number>>();
  for (const row of data as unknown as (ScoreRow & { breakdown: Record<string, number | string> | null })[]) {
    if (!row.breakdown) continue;
    points.set(key(row.entry_id, row.judge_id, row.round_id), Object.fromEntries(Object.entries(row.breakdown).map(([id, v]) => [id, Number(v)])));
  }
  return { ...board, scores: board.scores.map((s) => ({ ...s, breakdown: points.get(key(s.entryId, s.judgeId, s.roundId)) ?? null })) };
}

/** A judge's note on an entry (see judge_notes): read by that judge and the organizer. */
export type JudgeNote = { judgeId: string; entryId: string; body: string; updatedAt: string };
type NoteRow = { judge_id: string; entry_id: string; body: string; updated_at: string };

/**
 * One judge's notes, by entry id. Null when notes can't be read (before migration 018), so their screen leaves notes
 * out rather than failing.
 */
export async function getJudgeNotes(judgeId: string): Promise<Record<string, string> | null> {
  const { data, error } = await db().from("judge_notes").select("entry_id, body").eq("judge_id", judgeId);
  if (error) return null;
  return Object.fromEntries((data as Pick<NoteRow, "entry_id" | "body">[]).map((r) => [r.entry_id, r.body]));
}

/** Every judge's notes on an activity, for the organizer: null before migration 018. */
export async function getActivityNotes(activityId: string): Promise<JudgeNote[] | null> {
  // A page at a time in the order of their key, which an edit doesn't move, then oldest edit first.
  const { data, error } = await readAll((from, to) =>
    db()
      .from("judge_notes")
      .select("judge_id, entry_id, body, updated_at", { count: countFirst(from) })
      .eq("activity_id", activityId)
      .order("judge_id")
      .order("entry_id")
      .range(from, to),
  );
  if (error) return null;
  return (data as NoteRow[])
    .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
    .map((r) => ({ judgeId: r.judge_id, entryId: r.entry_id, body: r.body, updatedAt: r.updated_at }));
}

type CorrectionRow = {
  id: string;
  judge_id: string;
  entry_id: string;
  round_id: string | null;
  old_value: number | string;
  new_value: number | string;
  old_breakdown: Record<string, number | string> | null;
  new_breakdown: Record<string, number | string> | null;
  reason: string;
  status: string;
  decided_by: string | null;
  created_at: string;
  decided_at: string | null;
  /** Migration 036. */
  broke_tie?: unknown;
};
/** A correction's broken tie, as kept: anything unreadable is none. */
const toBrokenTie = (value: unknown): BrokenTie | null => {
  const v = value as { place?: unknown; entryIds?: unknown } | null;
  return v && Number.isInteger(v.place) && Array.isArray(v.entryIds) && v.entryIds.every((id) => typeof id === "string")
    ? { place: v.place as number, entryIds: v.entryIds as string[] }
    : null;
};
const toBreakdown = (b: Record<string, number | string> | null) => (b ? Object.fromEntries(Object.entries(b).map(([id, v]) => [id, Number(v)])) : null);

/**
 * A judge's points per criterion for every entry they've scored (events), by entry id: what they review in
 * deliberation, and where a correction there starts from.
 */
export async function getOwnBreakdowns(judgeId: string, roundId: string | null = null): Promise<Record<string, Record<string, number>>> {
  const scores = db().from("scores").select("entry_id, breakdown").eq("judge_id", judgeId);
  const { data } = await (roundId ? scores.eq("round_id", roundId) : scores.is("round_id", null));
  const rows = (data ?? []) as { entry_id: string; breakdown: Record<string, number | string> | null }[];
  return Object.fromEntries(rows.flatMap((r) => (r.breakdown ? [[r.entry_id, toBreakdown(r.breakdown)!]] : [])));
}

/**
 * An activity's entry details (see entry-details.ts): its fields, and each entry's values by entry id. For the organizer's
 * pages, the results and the LED wall (withEntryDetails): never part of a board as it's read, which judges and the live
 * results are sent. Null before migration 033.
 */
export async function getEntryDetails(activityId: string): Promise<{ fields: EntryField[]; byEntry: Record<string, EntryDetails> } | null> {
  const [activity, entries] = await Promise.all([
    db().from("activities").select("entry_fields").eq("id", activityId).maybeSingle(),
    db().from("entries").select("id, details").eq("activity_id", activityId),
  ]);
  if (activity.error || entries.error) return null;
  const fields = toEntryFields((activity.data as { entry_fields?: unknown } | null)?.entry_fields);
  const byEntry = Object.fromEntries((entries.data as { id: string; details: unknown }[]).map((e) => [e.id, toEntryDetails(e.details)]));
  return { fields, byEntry };
}

/**
 * A board with each entry's (or candidate's) details as one line, for the LED wall, which shows them under the name:
 * added only by the wall's own pages (its page and the LED wall tab's preview).
 */
export async function withEntryDetails(board: Board): Promise<Board> {
  const details = await getEntryDetails(board.activity.id);
  if (!details?.fields.length) return board;
  return { ...board, entries: board.entries.map((e) => ({ ...e, details: detailsLine(details.fields, details.byEntry[e.id]) || undefined })) };
}

/** The organizer's sign-off of a pageant sub-activity's deliberation (see round_signoffs). */
export type RoundSignoff = { signedBy: string; method: "drawn" | "checked"; drawing: string | null; signedAt: string };

/**
 * A pageant sub-activity's (or part's) deliberation as signed: its judges' signatures and the organizer's sign-off.
 * Null before migration 040.
 */
export async function getRoundSignatures(roundId: string): Promise<{ signatures: JudgeSignature[]; signoff: RoundSignoff | null } | null> {
  if (!isUuid(roundId)) return null;
  const [signatures, signoff] = await Promise.all([
    db().from("round_signatures").select("judge_id, method, drawing, signed_at").eq("round_id", roundId),
    db().from("round_signoffs").select("signed_by, method, drawing, signed_at").eq("round_id", roundId).maybeSingle(),
  ]);
  if (signatures.error || signoff.error) return null;
  const off = signoff.data as { signed_by: string; method: string; drawing: string | null; signed_at: string } | null;
  return {
    signatures: (signatures.data as { judge_id: string; method: string; drawing: string | null; signed_at: string }[]).map((r) => ({
      judgeId: r.judge_id,
      method: r.method === "drawn" && r.drawing ? "drawn" : "checked",
      drawing: r.method === "drawn" ? r.drawing : null,
      signedAt: r.signed_at,
    })),
    signoff: off && { signedBy: off.signed_by, method: off.method === "drawn" && off.drawing ? "drawn" : "checked", drawing: off.method === "drawn" ? off.drawing : null, signedAt: off.signed_at },
  };
}

/** The judges' signatures on an activity (see judge_signatures). Null before migration 021. */
export async function getSignatures(activityId: string): Promise<JudgeSignature[] | null> {
  const { data, error } = await db().from("judge_signatures").select("judge_id, method, drawing, signed_at").eq("activity_id", activityId);
  if (error) return null;
  return (data as { judge_id: string; method: string; drawing: string | null; signed_at: string }[]).map((r) => ({
    judgeId: r.judge_id,
    method: r.method === "drawn" && r.drawing ? "drawn" : "checked",
    drawing: r.method === "drawn" ? r.drawing : null,
    signedAt: r.signed_at,
  }));
}

/** A judge's points per criterion for one entry (in a pageant, one sub-activity): where their correction starts from. */
export async function getOwnBreakdown(judgeId: string, entryId: string, roundId: string | null): Promise<Record<string, number> | null> {
  const query = db().from("scores").select("breakdown").eq("judge_id", judgeId).eq("entry_id", entryId);
  const { data } = await (roundId ? query.eq("round_id", roundId) : query.is("round_id", null)).maybeSingle();
  return toBreakdown((data as { breakdown: Record<string, number | string> | null } | null)?.breakdown ?? null);
}

/**
 * An activity's score corrections, oldest first, each with its votes. Null when they can't be read (before migration
 * 019), so judges aren't offered corrections.
 */
export async function getCorrections(activityId: string): Promise<Correction[] | null> {
  // A page at a time, as scores are: one read stops at Supabase's Max rows without a word, and a correction left out
  // could never be voted on, nor hold up a cut while it waits.
  const [corrections, votes] = await Promise.all([
    readAll((from, to) =>
      db().from("score_corrections").select("*", { count: countFirst(from) }).eq("activity_id", activityId).order("created_at").order("id").range(from, to),
    ),
    readAll((from, to) =>
      db()
        .from("correction_votes")
        .select("correction_id, judge_id, agree", { count: countFirst(from) })
        .eq("activity_id", activityId)
        .order("correction_id")
        .order("judge_id")
        .range(from, to),
    ),
  ]);
  if (corrections.error || votes.error) return null;
  const votesOf = new Map<string, Correction["votes"]>();
  for (const v of votes.data as { correction_id: string; judge_id: string; agree: boolean }[]) {
    votesOf.set(v.correction_id, [...(votesOf.get(v.correction_id) ?? []), { judgeId: v.judge_id, agree: v.agree }]);
  }
  return (corrections.data as CorrectionRow[]).map((r) => ({
    id: r.id,
    judgeId: r.judge_id,
    entryId: r.entry_id,
    roundId: r.round_id,
    oldValue: Number(r.old_value),
    newValue: Number(r.new_value),
    oldBreakdown: toBreakdown(r.old_breakdown),
    newBreakdown: toBreakdown(r.new_breakdown),
    reason: r.reason,
    status: r.status === "approved" || r.status === "rejected" || r.status === "withdrawn" ? r.status : "open",
    decidedBy: r.decided_by === "judge" || r.decided_by === "judges" || r.decided_by === "organizer" ? r.decided_by : null,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    brokeTie: toBrokenTie(r.broke_tie),
    votes: votesOf.get(r.id) ?? [],
  }));
}

const isPublicId = (publicId: string) => /^[a-z0-9]{6,32}$/.test(publicId);

/**
 * Whether the audience sees an activity's scores yet: always with live scoring; without it, only once the session has
 * ended with every judge's signature.
 */
export const resultsReleased = (activity: Pick<Activity, "liveScoring" | "signedOffAt">) => activity.liveScoring || activity.signedOffAt !== null;

/**
 * Judges as the public pages show them, and no more: a first name with a last initial (the avatar's initials, and
 * telling two Marias apart) and a photo. Full names stay with the organizer, the judges and the PDFs. When the
 * organizer keeps judges anonymous, not even that: the LED wall draws a "?" for each and the live results number them,
 * so neither page carries anything to read around it.
 */
function publicJudges(judges: Judge[], anonymous: boolean): Judge[] {
  return judges.map((j) => {
    if (anonymous) return { ...j, name: "", firstName: null, lastName: null, photoUrl: null };
    const { first, last } = nameParts(j);
    const initial = last.trim().charAt(0);
    return { ...j, name: initial ? `${first} ${initial}` : first, firstName: first || null, lastName: initial || null };
  });
}

/** An activity by its public link, for the audience: the live results and the LED wall. */
async function loadPublicBoard(publicId: string): Promise<Board | null> {
  const { data, error } = await db()
    .from("activities")
    .select(`${ACTIVITY_COLUMNS}, owner:admins!activities_owner_id_fkey(name, photo_path)`)
    .eq("public_id", publicId)
    .maybeSingle();
  fail(error);
  if (!data) return null;
  const row = data as ActivityRow & { owner: { name: string; photo_path: string | null } | null };
  const loaded = await loadBoard(toActivity(row));
  // That an entry withdrew shows; why is the organizer's to know.
  const board = { ...loaded, entries: loaded.entries.map((e) => (e.withdrawnReason ? { ...e, withdrawnReason: null } : e)) };
  const judges = publicJudges(board.judges, board.activity.ledAnonymous);
  // A pageant's list of violations is the organizer's business, never on screen for the audience; of the organizer,
  // only the logo heads their activity's results.
  const activity = { ...board.activity, ownerId: null, violations: null };
  const logoUrl = photoUrl(row.owner?.photo_path ?? null, ORGANIZER_BUCKET);
  const organizer = row.owner && logoUrl ? { name: row.owner.name, logoUrl } : null;
  // Scores are held back on the server, so they never reach the audience's screens before they're released: only
  // which judge has scored which entry does. A pageant holds back each sub-activity (or part) that deliberates, until
  // it's signed off (see roundReleased).
  if (board.activity.kind === "pageant") return { ...withheldRounds(board), activity, judges, organizer, rounds: publicRounds(board.rounds, board.activity.ledStandings) };
  // Its special awards, once the results are out: their standings alone, never the points behind them (see awards.ts).
  if (resultsReleased(board.activity)) {
    const awards = board.activity.kind === "event" && board.activity.specialAwards.length ? awardStandings(await withBreakdowns(board)) : undefined;
    // Its deductions' points count in the averages shown; what they were for is the organizer's to know.
    const deductions = board.deductions?.map((d) => ({ ...d, reason: "" }));
    return { ...board, activity, judges, organizer, ...(awards ? { awards } : {}), ...(deductions ? { deductions } : {}) };
  }
  // A broken tie says which entries were level, and a deduction who lost points: those wait for the results too.
  return { ...withheldScores(board), activity, judges, organizer, tieBreaks: [], deductions: undefined };
}

/** The activity behind a public link. A link never changes activity, so it's cached for a long while (null: none). */
const activityIdFor = (publicId: string) =>
  unstable_cache(
    async () => {
      const { data, error } = await db().from("activities").select("id").eq("public_id", publicId).maybeSingle();
      fail(error);
      return (data as { id: string } | null)?.id ?? null;
    },
    ["public-activity", publicId],
    { revalidate: 3600 },
  )();

/**
 * When an activity last changed (activity_changes), for a page to read before anything else of it: the page's own
 * checks compare with it (see LiveSince). Undefined when it can't be read (before migration 016), and the page's first
 * check then reloads anyway; null before the activity's first change.
 */
export async function activityChangedAt(activityId: string): Promise<string | null | undefined> {
  if (!isUuid(activityId)) return undefined;
  const { data, error } = await db().from("activity_changes").select("changed_at").eq("activity_id", activityId).maybeSingle();
  if (error) return undefined;
  return (data as { changed_at: string } | null)?.changed_at ?? null;
}

/**
 * When an activity last changed (activity_changes, kept up to date by triggers on everything that shows), or "none"
 * before its first change. One row, read by its key.
 */
async function liveBoardVersion(activityId: string): Promise<string> {
  const { data } = await db().from("activity_changes").select("changed_at").eq("activity_id", activityId).maybeSingle();
  return (data as { changed_at: string } | null)?.changed_at ?? "none";
}

/**
 * The public live results and the LED wall, cached and shared by everyone watching: a crowd of phones (or LED walls)
 * refreshing after a score costs one database read, not one each. The cache is keyed by when the activity last changed, so a page asked for after a
 * change only ever comes from an entry made after it: never the board from before, even when the change reached the
 * database before its action cleared the cache (an action that writes several times, or a slow reply), when a phone
 * that noticed the change in between would otherwise have kept the old board until the next change. Each action also
 * clears its activity's entries (changed() in live-cache.ts), and an entry expires on its own after 15 seconds.
 */
export const getLiveBoard = cache(async (publicId: string): Promise<Board | null> => {
  await connection();
  if (!isPublicId(publicId)) return null;
  // A link that isn't an activity's: nothing more is cached for it.
  const activityId = await activityIdFor(publicId);
  if (!activityId) return null;
  const version = await liveBoardVersion(activityId);
  return unstable_cache(() => loadPublicBoard(publicId), ["live-board", publicId, version], {
    tags: [LIVE_BOARD_TAG, liveBoardTag(publicId)],
    revalidate: 15,
  })();
});

/** A pageant's sub-activities, in the order they were saved. Empty when there are none (or before migration 011). */
export async function getRounds(activityId: string): Promise<Round[]> {
  if (!isUuid(activityId)) return [];
  const { data, error } = await db().from("rounds").select("*").eq("activity_id", activityId).order("position").order("created_at");
  if (error) return [];
  return (data as RoundRow[]).map(toRound);
}

type AccessRow = { judge_id: string; code: string | null; code_lookup?: string | null; code_sealed?: string | null };

/**
 * judgeId → access code for an activity's judges, found through the activity so they're read alongside its board.
 * Sealed codes are opened (see code-vault.ts); one still kept in the clear is sealed now, while it's at hand.
 */
export async function getActivityAccessCodes(activityId: string): Promise<Map<string, string>> {
  if (!isUuid(activityId)) return new Map();
  // "*" so this works on databases without migration 044's code_lookup and code_sealed.
  const { data, error } = await db().from("judge_access").select("*, judges!inner(activity_id)").eq("judges.activity_id", activityId);
  if (error) return new Map();
  const rows = data as unknown as AccessRow[];
  const codes = new Map<string, string>();
  for (const r of rows) {
    const code = r.code ?? (r.code_sealed ? openCode(r.code_sealed, r.judge_id) : null);
    if (code) codes.set(r.judge_id, code);
  }
  const clear = rows.filter((r) => r.code && "code_sealed" in r);
  if (clear.length && vaultReady()) {
    const sealed = await Promise.all(
      clear.map((r) =>
        db()
          .from("judge_access")
          .update({ code_lookup: codeLookup(r.code!), code_sealed: sealCode(r.code!, r.judge_id), code: null })
          .eq("judge_id", r.judge_id)
          .eq("code", r.code!),
      ),
    );
    const failed = sealed.find((r) => r.error);
    if (failed?.error) log("warn", "codes_not_sealed", { activity: activityId, code: failed.error.code, error: failed.error.message });
  }
  return codes;
}

/** The judge a typed code is for: by its keyed hash (a sealed code), or as typed (one still kept in the clear). */
export async function findJudgeIdByCode(input: string): Promise<string | null> {
  const code = normalizeCode(input);
  if (code.length !== 6) return null;
  const lookup = codeLookup(code);
  const [sealed, clear] = await Promise.all([
    lookup ? db().from("judge_access").select("judge_id").eq("code_lookup", lookup).maybeSingle() : null,
    db().from("judge_access").select("judge_id").eq("code", code).maybeSingle(),
  ]);
  // Before migration 044 there's no code_lookup to look in: only codes kept in the clear.
  if (sealed?.error && sealed.error.code !== "42703") fail(sealed.error);
  const found = (sealed?.data as { judge_id: string } | null | undefined) ?? null;
  if (found) return found.judge_id;
  fail(clear.error);
  return (clear.data as { judge_id: string } | null)?.judge_id ?? null;
}

/** The judge and the activity they belong to, or null if either was deleted. */
export async function getJudgeContext(judgeId: string): Promise<{ judge: Judge; activityId: string } | null> {
  await connection();
  if (!isUuid(judgeId)) return null;
  const { data, error } = await db().from("judges").select("*").eq("id", judgeId).maybeSingle();
  fail(error);
  if (!data) return null;
  const row = data as JudgeRow & { activity_id: string };
  return { judge: toJudge(row), activityId: row.activity_id };
}

/**
 * What every judge action checks first, read at once: the judge, their activity, and the device this browser signed
 * in as (null without one). Null when the judge is gone. One trip to the database rather than three in a row: with
 * many activities running at once, every judge's every tap pays for each trip.
 */
export async function getJudgeSeat(judgeId: string, deviceId: string | null): Promise<{ judge: Judge; activity: Activity; device: JudgeDevice | null } | null> {
  await connection();
  if (!isUuid(judgeId)) return null;
  const [{ data, error }, device] = await Promise.all([
    db().from("judges").select("*, activity:activities(*)").eq("id", judgeId).maybeSingle(),
    deviceId ? getDevice(deviceId) : null,
  ]);
  fail(error);
  const row = data as (JudgeRow & { activity: ActivityRow | null }) | null;
  if (!row?.activity) return null;
  return { judge: toJudge(row), activity: toActivity(row.activity), device };
}

// Judge devices ---------------------------------------------------------------------

type DeviceRow = { id: string; judge_id: string; pairing_code: string; label: string; status: string; created_at: string };
const DEVICE_COLUMNS = "id, judge_id, pairing_code, label, status, created_at";
const toDevice = (row: DeviceRow): JudgeDevice => ({
  id: row.id,
  judgeId: row.judge_id,
  pairingCode: row.pairing_code,
  label: row.label,
  status: row.status === "approved" || row.status === "revoked" ? row.status : "pending",
  createdAt: row.created_at,
});

export async function getDevice(deviceId: string): Promise<JudgeDevice | null> {
  if (!isUuid(deviceId)) return null;
  const { data, error } = await db().from("judge_devices").select(DEVICE_COLUMNS).eq("id", deviceId).maybeSingle();
  if (error) return null; // Before migration 006 there are no devices.
  return data ? toDevice(data as DeviceRow) : null;
}

/** These judges' devices, newest first: approved, waiting, and recently signed out (to explain an empty slot). */
/**
 * Every judge device of an activity, newest first, found through its judges: read alongside the board rather than
 * after it, as listDevices would need the judges first.
 */
export async function listActivityDevices(activityId: string): Promise<JudgeDevice[]> {
  if (!isUuid(activityId)) return [];
  // Approved and waiting in full (a few per judge at most), and only the newest turned away: however many those are,
  // they never push a judge's approved device off the list the start checks.
  const devices = (live: boolean) => {
    const query = db().from("judge_devices").select(`${DEVICE_COLUMNS}, judges!inner(activity_id)`).eq("judges.activity_id", activityId);
    return (live ? query.neq("status", "revoked") : query.eq("status", "revoked").limit(100)).order("created_at", { ascending: false });
  };
  const [current, revoked] = await Promise.all([devices(true), devices(false)]);
  if (current.error || revoked.error) return [];
  return [...(current.data as unknown as DeviceRow[]), ...(revoked.data as unknown as DeviceRow[])]
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map(toDevice);
}

export async function listDevices(judgeIds: string[]): Promise<JudgeDevice[]> {
  if (judgeIds.length === 0) return [];
  const { data, error } = await db()
    .from("judge_devices")
    .select(DEVICE_COLUMNS)
    .in("judge_id", judgeIds)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) return [];
  return (data as DeviceRow[]).map(toDevice);
}

// Report signatories --------------------------------------------------------------------

function toSignatories(value: unknown): Signatory[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((s): s is { name: unknown; designation: unknown } => typeof s === "object" && s !== null)
    .map((s) => ({ name: String(s.name ?? "").trim(), designation: String(s.designation ?? "").trim() }))
    .filter((s) => s.name);
}

/**
 * The names and designations an activity prints as signature lines on its results PDFs (the Board of Tabulators and
 * whoever else signs them), set on its Settings tab. Before migration 027 they were the organizer's, for all their
 * activities: those, read through the activity. Null when there's no such activity.
 */
export async function getActivitySignatories(activityId: string): Promise<Signatory[] | null> {
  if (!isUuid(activityId)) return null;
  const { data, error } = await db().from("activities").select("signatories").eq("id", activityId).maybeSingle();
  if (!error) return data ? toSignatories((data as { signatories: unknown }).signatories) : null;
  const before = await db().from("activities").select("owner:admins!activities_owner_id_fkey(signatories)").eq("id", activityId).maybeSingle();
  if (before.error || !before.data) return null;
  const owner = (before.data as unknown as { owner: { signatories: unknown } | null }).owner;
  return owner ? toSignatories(owner.signatories) : [];
}

// Drafts ------------------------------------------------------------------------------------

/** An activity still being set up, saved from the create form. `data` is the form's own state, as JSON. */
export type ActivityDraft = { id: string; kind: "event" | "pageant"; name: string; data: unknown; updatedAt: string };

type DraftRow = { id: string; kind: string; name: string; data?: unknown; updated_at: string };
const toDraft = (row: DraftRow): ActivityDraft => ({
  id: row.id,
  kind: row.kind === "pageant" ? "pageant" : "event",
  name: row.name,
  data: row.data ?? null,
  updatedAt: row.updated_at,
});

/** An admin's drafts, newest first: an organizer's own, or with null the super admin's. Empty before migration 012. */
export async function listDrafts(ownerId: string | null): Promise<ActivityDraft[]> {
  await connection();
  const query = db().from("activity_drafts").select("id, kind, name, updated_at").order("updated_at", { ascending: false });
  const { data, error } = await (ownerId ? query.eq("owner_id", ownerId) : query.is("owner_id", null));
  if (error) return [];
  return (data as DraftRow[]).map(toDraft);
}

/** One of an admin's drafts, with its form state, or null when it isn't theirs (or is gone). */
export async function getDraft(id: string, ownerId: string | null): Promise<ActivityDraft | null> {
  await connection();
  if (!isUuid(id)) return null;
  const query = db().from("activity_drafts").select("id, kind, name, data, updated_at").eq("id", id);
  const { data, error } = await (ownerId ? query.eq("owner_id", ownerId) : query.is("owner_id", null)).maybeSingle();
  if (error || !data) return null;
  return toDraft(data as DraftRow);
}

// Overalls ----------------------------------------------------------------------------------

/** Before migration 056: no overalls table, or no column for an entry's team. */
export const lacksOveralls = (error: { code?: string } | null) => !!error && ["PGRST205", "PGRST204", "42P01", "42703"].includes(error.code ?? "");

/** An overall as the activities list shows it: its quests and teams counted, and how many quests are final. */
export type OverallSummary = { id: string; name: string; questCount: number; finalCount: number; teamCount: number };

/** The overalls an admin manages, newest first: an organizer's own, or with null the super admin's. Null before migration 056. */
export async function listOveralls(ownerId: string | null): Promise<OverallSummary[] | null> {
  await connection();
  const query = db()
    .from("overalls")
    .select("id, name, activities(session_state, live_scoring, signed_off_at), overall_teams(count)")
    .order("created_at", { ascending: false });
  const { data, error } = await (ownerId ? query.eq("owner_id", ownerId) : query.is("owner_id", null));
  if (lacksOveralls(error)) return null;
  fail(error);
  type Row = {
    id: string;
    name: string;
    activities: { session_state: string; live_scoring: boolean; signed_off_at: string | null }[];
    overall_teams: { count: number }[];
  };
  return (data as Row[]).map((r) => ({
    id: r.id,
    name: r.name,
    questCount: r.activities.length,
    finalCount: r.activities.filter((a) => a.session_state === "ended" && (a.live_scoring || a.signed_off_at !== null)).length,
    teamCount: r.overall_teams[0]?.count ?? 0,
  }));
}

/** An overall with its teams and quests (each its board), and the owner's events that could join it. */
export type Overall = {
  id: string;
  name: string;
  ownerId: string | null;
  teams: { id: string; name: string }[];
  quests: { board: Board; weight: number }[];
  /** The owner's events in no overall, not archived: what Add a quest offers. */
  open: { id: string; name: string }[];
};

/** An overall (see overall.ts), or null when there's none, or before migration 056. */
export async function getOverall(id: string): Promise<Overall | null> {
  await connection();
  if (!isUuid(id)) return null;
  const [overall, teams, quests] = await Promise.all([
    db().from("overalls").select("id, name, owner_id").eq("id", id).maybeSingle(),
    db().from("overall_teams").select("id, name").eq("overall_id", id).order("position").order("id"),
    db().from("activities").select("id, overall_weight").eq("overall_id", id).order("created_at"),
  ]);
  if (lacksOveralls(overall.error) || !overall.data) return null;
  fail(overall.error);
  fail(teams.error);
  fail(quests.error);
  const row = overall.data as { id: string; name: string; owner_id: string | null };
  const open = db().from("activities").select("id, name").eq("kind", "event").is("overall_id", null).is("archived_at", null).order("created_at");
  const [boards, others] = await Promise.all([
    Promise.all((quests.data as { id: string; overall_weight: number | string | null }[]).map(async (q) => ({ board: await getBoard(q.id), weight: Number(q.overall_weight ?? 0) }))),
    row.owner_id ? open.eq("owner_id", row.owner_id) : open.is("owner_id", null),
  ]);
  fail(others.error);
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    teams: teams.data as { id: string; name: string }[],
    quests: boards.filter((q): q is { board: Board; weight: number } => q.board !== null),
    open: others.data as { id: string; name: string }[],
  };
}
