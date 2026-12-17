"use server";

import { changed } from "@/lib/live-cache";
import { cleanSignatories } from "@/lib/signatories";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { isUuid, newAccessCode, newFileTag, newPublicId } from "@/lib/codes";
import { codeLookup, sealCode, vaultReady } from "@/lib/code-vault";
import { BOT_REFUSED, signInByBot } from "@/lib/bot-check";
import { randomUUID } from "node:crypto";
import {
  getActivity,
  getAdminBoard,
  getAdminCredentials,
  getBoard,
  getRounds,
  getCorrections,
  getRoundSignatures,
  getSignatures,
  listActivityDevices,
  listArchivedActivities,
  toActivity,
  toSessionState,
  withBreakdowns,
  type ActivityRow,
} from "@/lib/data";
import { cleanSignature, unsignedJudges } from "@/lib/deliberation";
import { beginDeliberation, DELIBERATION_HINT } from "@/lib/deliberation-server";
import { listNames } from "@/lib/names";
import { shuffle } from "@/lib/shuffle";
import { detailsFor, GENERAL_DETAILS, MAX_ENTRY_FIELDS, MAX_FIELD_NAME, parseEntryLine, toEntryFields, type EntryDetails, type EntryField } from "@/lib/entry-details";
import { getAlertActivityIds, getOpenAssistance, getWaitingDevices, type AssistanceRequest, type WaitingDevice } from "@/lib/assistance";
import { settleCorrection } from "@/lib/correction-settle";
import { correctionVoters } from "@/lib/corrections";
import { HashingBusy, hashPassword, needsRehash, verifyPassword } from "@/lib/password";
import { MAX_PASSWORD_LENGTH } from "@/lib/password-rules";
import { checkScoring, cleanGuide, type Scoring, type ScoringInput } from "@/lib/scoring-rules";
import {
  canManageActivity,
  checkSuperAdminPassword,
  currentAdmin,
  endAdminSession,
  renewAdminSession,
  requireAdmin,
  requireSuperAdmin,
  startOrganizerSession,
  startSuperAdminSession,
  type AdminSession,
} from "@/lib/session";
import { touchJudge } from "@/lib/devices";
import { DRAFT_GONE } from "@/lib/draft-messages";
import { inUseMessage } from "@/lib/in-use";
import { accountInUse } from "@/lib/in-use-server";
import { testToolsAllowed } from "@/lib/environment";
import { sampleForm, type SampleKind } from "@/lib/sample-activity";
import { clientAddress, countedTry, LIMITS, TOO_MANY } from "@/lib/sign-in-limits";
import { confirmPassword, passwordMatches } from "@/lib/step-up";
import { asShown, eventTimer, judgesLocked, showColumns, showEntryColumns, signInGap } from "@/lib/judging";
import { canApprove, canMove, canMoveSegment, canReset, editable, pausedPageant, segmentPhase, type DeviceStatus, type ResetScope, type SegmentMove } from "@/lib/lifecycle";
import { combinedBoard, eventParts, partGap } from "@/lib/event-parts";
import { awardTies, checkAwards } from "@/lib/awards";
import { toLedFinish, toLedFont, toLedTheme, type LedFinish, type LedFont, type LedTheme } from "@/lib/led-style";
import { standingsChoices } from "@/lib/led";
import {
  awaitingSignoff,
  byCandidate,
  chairPicks,
  cutChair,
  cutPlan,
  cutResult,
  deductionsOpen,
  deliberatingRound,
  judgesFor,
  partsOf,
  preliminaryEndGap,
  programOrder,
  roundDeliberationGap,
  roundLabel,
  roundPool,
  segmentClosed,
  unitOf,
} from "@/lib/pageant";
import { MAX_WITHDRAWN_REASON, reinstateGap, relabelGap, withdrawGap } from "@/lib/withdrawn";
import { chairGap, checkDeductionTypes, checkEventParts, checkPageant, deductionPoints, draftFromRounds, MAX_DEDUCTION, MAX_REASON, panelGap, parsePageantDraft, parsePartDrafts, segmentLabel, type CheckedPart, type CheckedRound } from "@/lib/pageant-setup";
import { eventDeductions, formatBound, isWithdrawn, rankEntries, scoreProgress } from "@/lib/scoring";
import { unbrokenTies } from "@/lib/ties";
import { fullName, isPersonName, MAX_NAME_PART } from "@/lib/names";
import { db, PHOTO_BUCKET } from "@/lib/supabase/server";
import { photoExtension, photoFile, PHOTOS_PER_REQUEST, type Photo } from "@/lib/photo-file";
import { removeActivityPhotos } from "@/lib/photo-storage";
import { tallyPath, unlockTally } from "@/lib/tally-access";
import { deviceLabel } from "@/lib/device-label";
import { headers } from "next/headers";
import { newFileTag as newCriterionId } from "@/lib/codes";
import {
  PRELIMINARY,
  type ActionResult,
  type Activity,
  type Board,
  type CriteriaDisplay,
  type JudgePanel,
  type ResultDecimals,
  type Round,
  type SessionState,
  type Signatory,
} from "@/lib/types";
import { traced } from "@/lib/observe";
import { log, messageOf } from "@/lib/log";

export type FormResult = ActionResult | null;

const MAX_JUDGES = 20;
const MAX_ENTRIES = 300;
const MAX_NAME = 120;

const ok = (message?: string): ActionResult => ({ ok: true, message });
const err = (error: string): ActionResult => ({ ok: false, error });
/**
 * A database that's missing a migration. The super admin is the developer, so they get the exact file to run;
 * an organizer can't run it, so they're told who can, and the file goes to the server log.
 */
async function needsMigration(hint: string): Promise<ActionResult> {
  if ((await currentAdmin())?.kind === "super") return err(hint);
  log("error", "needs_migration", { hint });
  return err("This needs a database update. Ask your Tabulous administrator to apply it, then try again.");
}

/** A database failure the organizer can't fix from the panel: the details go to the server log, not the screen. */
const dbErr = (error: { message: string; code?: string }): ActionResult => {
  log("error", "db_failed", { code: error.code, error: error.message });
  return err("That didn’t save. Check the connection and try again.");
};
const NOT_FOUND = err("Activity not found.");

function check(error: { message: string } | null) {
  if (error) throw new Error(error.message);
}

function cleanName(value: FormDataEntryValue | null): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME);
}

/** An activity's location, as typed ("Bldg 2, Room 204"): one line, or null when left blank. */
function cleanLocation(value: FormDataEntryValue | null): string | null {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || null;
}

/** An event's scoring timer as typed: null for none, or seconds from 5 to 3600 (as a pageant sub-activity's). */
function readTimer(value: FormDataEntryValue | null): number | null | { error: string } {
  const typed = String(value ?? "").trim();
  if (!typed) return null;
  const seconds = Number(typed);
  return Number.isInteger(seconds) && seconds >= 5 && seconds <= 3600 ? seconds : { error: "Set the timer from 5 to 3600 seconds, or turn it off." };
}

/** Where an event's timer needs migration 038. */
const TIMER_HINT = "This needs a database update. Run supabase/migrations/038_event_timer.sql in the Supabase SQL editor.";

/** Where a location needs migration 035. */
const LOCATION_HINT = "This needs a database update. Run supabase/migrations/035_activity_location.sql in the Supabase SQL editor.";

/** An entries list, one per line: each name, and with entry fields its details after it (see parseEntryLine). */
function entryLines(value: FormDataEntryValue | null, fields: EntryField[]): { name: string; details: EntryDetails }[] {
  return String(value ?? "")
    .split(/\r?\n/)
    .map((line) => parseEntryLine(line, fields.length))
    .map(({ name, values }) => ({ name: name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME), details: detailsFor(fields, values) }))
    .filter((e) => e.name);
}

/** Entry fields named on a form (`entry_field`, up to three; blanks dropped), each given an id. */
function newEntryFields(formData: FormData): EntryField[] {
  return formData
    .getAll("entry_field")
    .map((v) => String(v).replace(/\s+/g, " ").trim().slice(0, MAX_FIELD_NAME))
    .filter(Boolean)
    .slice(0, MAX_ENTRY_FIELDS)
    .map((name) => ({ id: newCriterionId(), name }));
}

/** An activity's entry fields (none before migration 033). */
async function entryFieldsOf(activityId: string): Promise<EntryField[]> {
  const { data } = await db().from("activities").select("*").eq("id", activityId).maybeSingle();
  return toEntryFields((data as { entry_fields?: unknown } | null)?.entry_fields);
}

/**
 * An activity's entry fields, given the general one (GENERAL_DETAILS) the first time details are typed for one of its
 * entries. `created`: whether it was just made, so the form's values for it come under "detail-general".
 */
async function fieldsWithDetails(activityId: string, wanted: boolean): Promise<{ fields: EntryField[]; created: boolean }> {
  const fields = await entryFieldsOf(activityId);
  if (fields.length || !wanted) return { fields, created: false };
  const general = [{ id: newCriterionId(), name: GENERAL_DETAILS }];
  const { error } = await db().from("activities").update({ entry_fields: general }).eq("id", activityId);
  return error ? { fields, created: false } : { fields: general, created: true };
}

/**
 * Simple scoring (min to max) or criteria (max points per criterion, adding up to 100; judges' totals
 * are then out of 100), from the create form. The rules themselves live in checkScoring.
 */
function readScoring(formData: FormData): { scoring: Scoring } | { error: string } {
  const displayValue = formData.get("criteria_display");
  const display: CriteriaDisplay | null = displayValue === "ten" ? "ten" : displayValue === "percent" ? "percent" : null;
  const mode = formData.get("scoring_mode") === "criteria" ? "criteria" : "simple";
  let criteria: unknown = [];
  if (mode === "criteria") {
    try {
      criteria = JSON.parse(String(formData.get("criteria") ?? "[]"));
    } catch {
      return { error: "The criteria couldn’t be read. Try again." };
    }
    if (!Array.isArray(criteria)) return { error: "Add at least one criterion." };
  }
  return checkScoring(
    {
      mode,
      min: String(formData.get("min") ?? ""),
      max: String(formData.get("max") ?? ""),
      decimals: Number(formData.get("decimals")),
      criteria: criteria as ScoringInput["criteria"],
      display,
    },
    newCriterionId,
    { maxDecimals: 3 },
  );
}

/** Columns for the scoring rules. The criteria columns are only written when they matter, so simple activities work on databases without migration 006. */
function scoringColumns(scoring: Scoring): Record<string, unknown> {
  const columns: Record<string, unknown> = { min_score: scoring.rules.min, max_score: scoring.rules.max, decimals: scoring.rules.decimals };
  if (scoring.mode === "criteria") {
    columns.scoring_mode = scoring.mode;
    columns.criteria = scoring.criteria;
    if (scoring.display) columns.criteria_display = scoring.display;
  }
  return columns;
}

const SCORING_HINT =
  "Criteria scoring needs a database update. Run supabase/migrations/006_devices_criteria_signatories.sql in the Supabase SQL editor.";
/** The database hasn't run migration 008 yet: PostgREST can't find its columns. Other errors about them are real errors. */
const missingJudgeColumns = (message: string) => /first_name|last_name|is_chair/.test(message) && /schema cache|does not exist/.test(message);
const JUDGES_HINT =
  "Judges’ first and last names and the chair need a database update. Run supabase/migrations/008_judge_names_and_chair.sql in the Supabase SQL editor.";
/** A judge's first and last name from a form, and the full name built from them. */
function readJudgeName(formData: FormData, prefix: string, who: string): { first: string; last: string; name: string } | { error: string } {
  const part = (key: string) => String(formData.get(`${prefix}${key}`) ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_PART);
  const first = part("first_name");
  const last = part("last_name");
  if (!first || !last) return { error: `Enter ${who}’s first and last name.` };
  // Names are letters (with the spaces, hyphens, apostrophes and periods names carry), never digits or symbols.
  if (!isPersonName(first)) return { error: `Use letters only for ${who}’s first name.` };
  if (!isPersonName(last)) return { error: `Use letters only for ${who}’s last name.` };
  return { first, last, name: fullName(first, last) };
}

const PANELS_HINT = "Separate boards of judges need a database update. Run supabase/migrations/013_judge_panels.sql in the Supabase SQL editor.";

/** A judge's panel from a form: both segments unless it says the preliminary or pageant proper. */
const readPanel = (value: FormDataEntryValue | null): JudgePanel => (value === "preliminary" || value === "proper" ? value : "all");

/** Columns for a judge's name. */
const nameColumns = (n: { first: string; last: string; name: string }) => ({ name: n.name, first_name: n.first, last_name: n.last });
const PHOTOS_AND_PLACES_HINT =
  "This needs a database update. Run supabase/migrations/007_entry_photos_result_decimals.sql in the Supabase SQL editor.";

/** Decimal places for averages and totals in results, 0 to 4. A missing field (older forms) keeps 2. */
function readResultDecimals(formData: FormData): ResultDecimals | { error: string } {
  const text = String(formData.get("result_decimals") ?? "2").trim();
  return /^[0-4]$/.test(text) ? (Number(text) as ResultDecimals) : { error: "Decimal places shown in results must be a whole number from 0 to 4." };
}

/**
 * The signed-in admin, when they may manage this activity: an organizer their own activities, the super
 * admin only activities no organizer owns. Every action that touches an activity goes through here.
 *
 * An archived activity can't be changed: a page that still offers a change goes back to the activity's read-only view
 * instead. Only deleting it lets `archived` through.
 */
async function manage(activityId: string | null | undefined, options: { archived?: boolean } = {}): Promise<AdminSession | null> {
  return (await manageActivity(activityId, options))?.session ?? null;
}

/**
 * manage(), with the activity it read: actions the organizer repeats all show long (showing the next entry) use it
 * rather than reading the activity again. The admin's session and the activity are read at once, then the activity
 * checked against who may manage it: one trip to the database before the action rather than two.
 */
async function manageActivity(
  activityId: string | null | undefined,
  { archived = false }: { archived?: boolean } = {},
): Promise<{ session: AdminSession; activity: Activity } | null> {
  if (!activityId || !isUuid(activityId)) {
    await requireAdmin();
    return null;
  }
  // Every column, so archived_at comes back once the database has it (migration 020) and nothing breaks before.
  const [session, { data, error }] = await Promise.all([requireAdmin(), db().from("activities").select("*").eq("id", activityId).maybeSingle()]);
  check(error);
  const row = data as ActivityRow | null;
  if (!row || !canManageActivity(session, row.owner_id ?? null)) return null;
  if (row.archived_at && !archived) redirect(`/admin/${activityId}`);
  return { session, activity: toActivity(row) };
}

/** The signed-in admin's archived activities, for the sidebar's Archived list. */
export async function archivedActivities(): Promise<{ id: string; name: string }[]> {
  const session = await requireAdmin();
  return listArchivedActivities(session.kind === "super" ? null : session.admin.id);
}

/**
 * Opens an activity's private tally on this browser (see tally-access.ts; an event without live scoring, or a pageant): with the signed-in admin's own password, every
 * time, counted against the same limits as signing in. Every opening and every refusal is logged with who and on what
 * device, so a leak can be traced.
 */
export const openTally = traced("openTally", async function openTally(activityId: string, _prev: FormResult, formData: FormData): Promise<FormResult> {
  const managed = await manageActivity(activityId);
  if (!managed) return NOT_FOUND;
  const { session, activity } = managed;
  if (activity.kind === "event" && activity.liveScoring) return err("This event scores live: its live results already show every score.");
  if (activity.archivedAt) return err("The private tally closed when this activity was archived.");
  const admin = session.kind === "super" ? "super" : session.admin.id;
  // The same keys as signing in, so a wrong password here is one there too.
  const address = `admin-ip:${await clientAddress()}`;
  const accountKey = session.kind === "super" ? "admin:super" : `admin:${session.admin.email}`;
  const counted = await countedTry([[address, LIMITS.adminAddress], [accountKey, LIMITS.adminAccount]]);
  if (!counted) return err(TOO_MANY);
  const password = String(formData.get("password") ?? "").slice(0, MAX_PASSWORD_LENGTH + 1);
  if (!(await passwordMatches(session, password))) {
    log("warn", "tally_refused", { activity: activityId, admin });
    return err("That password isn’t right.");
  }
  await counted.succeeded();
  await unlockTally(session, activityId);
  log("info", "tally_opened", { activity: activityId, admin, device: deviceLabel((await headers()).get("user-agent")) });
  redirect(tallyPath(activityId));
});

/** The activity a judge or entry belongs to, so actions addressed by judge or entry can be authorized. */
async function parentActivity(table: "judges" | "entries", id: string): Promise<string | null> {
  if (!isUuid(id)) return null;
  const { data, error } = await db().from(table).select("activity_id").eq("id", id).maybeSingle();
  check(error);
  return (data as { activity_id: string } | null)?.activity_id ?? null;
}

const SESSION_HINT = "Judging sessions need a database update. Run supabase/migrations/005_judging_session.sql in the Supabase SQL editor.";
const JUDGES_LOCKED = err("The session has started, so the panel of judges is locked.");
const ENTRIES_ENDED = err("Judging has ended, so entries can’t be changed.");

/**
 * The activity's judging session. Databases without migration 005 behave as "not started". Any other failure to read it
 * stops the action rather than guessing "not started", which would unlock the panel of judges on a database blip.
 */
async function sessionOf(activityId: string): Promise<{ state: SessionState; currentEntryId: string | null; startedAt: string | null }> {
  const { data, error } = await db().from("activities").select("session_state, current_entry_id, session_started_at").eq("id", activityId).maybeSingle();
  if (error && /session_state|current_entry_id|session_started_at/.test(error.message) && /schema cache|does not exist/.test(error.message)) {
    return { state: "draft", currentEntryId: null, startedAt: null };
  }
  check(error);
  const row = data as { session_state: string; current_entry_id: string | null; session_started_at: string | null } | null;
  return { state: toSessionState(row?.session_state), currentEntryId: row?.current_entry_id ?? null, startedAt: row?.session_started_at ?? null };
}

/** Whether the activity's panel of judges can't change: judging is on, or has been before its scores were reset. */
/**
 * Whether the panel of judges is locked: once judging has started. `panel`: the judge's segments, for a pageant's own
 * pageant proper judges, who can still change until pageant proper starts.
 */
async function panelLocked(activityId: string, panel: JudgePanel = "all"): Promise<boolean> {
  if (panel === "proper") {
    const activity = await getActivity(activityId);
    if (activity && editable(activity, "judges", "proper")) return false;
  }
  const { state, startedAt } = await sessionOf(activityId);
  return judgesLocked({ sessionState: state, sessionStartedAt: startedAt });
}

/** Whether this judge's row is locked (see panelLocked), by the segments they judge. */
async function judgeLocked(activityId: string, judgeId: string): Promise<boolean> {
  const { data } = await db().from("judges").select("*").eq("id", judgeId).maybeSingle();
  return panelLocked(activityId, readPanel((data as { panel?: string } | null)?.panel ?? null));
}

/**
 * Insert judges' access codes, regenerating on the (rare) collision. Sealed when DATA_KEY is set (see code-vault.ts),
 * kept in the clear otherwise, and on databases without migration 044.
 */
async function assignCodes(judgeIds: string[]) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const codes = judgeIds.map((judge_id) => ({ judge_id, code: newAccessCode() }));
    const sealed = vaultReady()
      ? codes.map(({ judge_id, code }) => ({ judge_id, code_lookup: codeLookup(code), code_sealed: sealCode(code, judge_id) }))
      : null;
    if (sealed) {
      // Sealed codes and those still kept in the clear are looked up apart: a new one mustn't match an old one.
      const { data: taken } = await db().from("judge_access").select("judge_id").in("code", codes.map((c) => c.code)).limit(1);
      if (taken?.length) continue;
    }
    let { error } = await db().from("judge_access").insert((sealed ?? codes) as Record<string, string | null>[]);
    // Before migration 044 there's nowhere to keep a sealed code.
    if (sealed && error && /code_lookup|code_sealed/.test(error.message)) ({ error } = await db().from("judge_access").insert(codes));
    if (!error) return;
    if (error.code !== "23505") throw new Error(error.message);
  }
  throw new Error("Could not generate unique judge codes. Try again.");
}

/** Judge and entry photos live in the activity's folder, so deleting the activity removes them all. */
async function uploadPhoto(activityId: string, ownerId: string, photo: Photo): Promise<string> {
  const path = `${activityId}/${ownerId}-${newFileTag()}.${photoExtension(photo.type)}`;
  const { error } = await db()
    .storage.from(PHOTO_BUCKET)
    .upload(path, photo.file, { contentType: photo.type, cacheControl: "31536000", upsert: false });
  check(error);
  return path;
}

/** Photos no longer used go once the response has been sent: nothing waits for them, and one left behind only takes space. */
function removeFiles(paths: (string | null | undefined)[]) {
  const list = paths.filter((p): p is string => Boolean(p));
  if (!list.length) return;
  after(async () => {
    await db().storage.from(PHOTO_BUCKET).remove(list);
  });
}

async function nextPosition(table: "judges" | "entries", activityId: string): Promise<number> {
  const { data, error } = await db().from(table).select("position").eq("activity_id", activityId).order("position", { ascending: false }).limit(1);
  check(error);
  return ((data as { position: number }[])[0]?.position ?? -1) + 1;
}

// Session ---------------------------------------------------------------------

// Checked when an email has no account, so a wrong email takes as long as a wrong password.
let decoyHash: Promise<string> | undefined;

export const login = traced("login", async function login(_prev: FormResult, formData: FormData): Promise<FormResult> {
  if (await signInByBot("admin")) return err(BOT_REFUSED);
  const password = String(formData.get("password") ?? "");
  // Guessing is limited per network address and per account (see sign-in-limits).
  const address = `admin-ip:${await clientAddress()}`;

  if (formData.get("as") === "super") {
    const counted = await countedTry([[address, LIMITS.adminAddress], ["admin:super", LIMITS.adminAccount]]);
    if (!counted) return err(TOO_MANY);
    if (!checkSuperAdminPassword(password)) return err("That password isn’t right.");
    await counted.succeeded();
    await startSuperAdminSession();
    redirect("/admin");
  }

  const email = String(formData.get("email") ?? "")
    .trim()
    .toLowerCase()
    .slice(0, 254);
  const accountKey = `admin:${email}`;
  const counted = await countedTry([[address, LIMITS.adminAddress], [accountKey, LIMITS.adminAccount]]);
  if (!counted) return err(TOO_MANY);
  const account = email ? await getAdminCredentials(email) : null;
  decoyHash ??= hashPassword("decoy password");
  // No organizer's password is longer than MAX_PASSWORD_LENGTH (see password-rules), so a longer one is wrong: only
  // that much is hashed, as hashing megabytes on every try would slow the server for everyone.
  let valid: boolean;
  try {
    valid = await verifyPassword(password.slice(0, MAX_PASSWORD_LENGTH + 1), account?.passwordHash ?? (await decoyHash), { signedIn: false });
  } catch (error) {
    if (!(error instanceof HashingBusy)) throw error;
    // Not a wrong password: it was never checked.
    await counted.succeeded();
    return err("The server is busy signing people in. Try again in a moment.");
  }
  if (!account || !valid) return err("That email and password don’t match an organizer account.");
  await counted.succeeded();
  await startOrganizerSession(account.admin.id, await rehashed(account.admin.id, account.passwordHash, password));
  redirect("/admin");
});

/**
 * The organizer's stored hash, made again at today's cost when it was made with less (see needsRehash), now that their
 * password is at hand. Only if it's still the one read, so a password changed meanwhile stays. Their other devices are
 * signed out once, as a new hash means a new session version; this sign-in starts with it. On any failure the old hash
 * stands, and sign-in goes on.
 */
async function rehashed(adminId: string, stored: string, password: string): Promise<string> {
  if (!needsRehash(stored)) return stored;
  const fresh = await hashPassword(password);
  const { error, count } = await db().from("admins").update({ password_hash: fresh }, { count: "exact" }).eq("id", adminId).eq("password_hash", stored);
  if (error || !count) return stored;
  log("info", "password_rehashed", { admin: adminId });
  return fresh;
}

/**
 * Signing out, unless judges are on one of this account's activities: the show (or the judges waiting for it) would be
 * left with no one at the desk. Said with the activity's name, to go and end it, or sign the devices out, first.
 */
export const logout = traced("logout", async function logout(): Promise<ActionResult> {
  const session = await currentAdmin();
  if (session) {
    const inUse = await accountInUse(session.kind === "organizer" ? session.admin.id : null);
    if (inUse) return err(inUseMessage(inUse, "sign out"));
  }
  await endAdminSession();
  redirect("/admin/login");
});

/** Keep the signed-in admin's session open while their panel is in use (see renewAdminSession). */
export const keepAdminSession = traced("keepAdminSession", async function keepAdminSession(): Promise<void> {
  await renewAdminSession();
});

// Pageant programs ------------------------------------------------------------------

const PAGEANT_HINT = "Pageant mode needs a database update. Run supabase/migrations/011_pageant_mode.sql in the Supabase SQL editor.";

const PARTS_HINT =
  "Sub-activities with parts need a database update. Run supabase/migrations/012_pageant_parts_and_drafts.sql in the Supabase SQL editor.";

/** Segments run on their own, and sub-activities that deliberate (migration 040). */
const SEGMENTS_HINT = "This needs a database update. Run supabase/migrations/040_pageant_segments_and_deliberation.sql in the Supabase SQL editor.";
const ROUND_OWN_PACE_HINT = "Judging at their own pace needs a database update. Run supabase/migrations/041_round_own_pace.sql in the Supabase SQL editor.";
const ROUND_ORDER_HINT = "Judging candidate by candidate needs a database update. Run supabase/migrations/045_round_candidate_order.sql in the Supabase SQL editor.";
const LED_OUT_OF_TEN_HINT = "Scores out of 10 on the LED wall need a database update. Run supabase/migrations/042_round_led_out_of_ten.sql in the Supabase SQL editor.";
const EVENT_DEDUCTIONS_HINT = "Deductions need a database update. Run supabase/migrations/053_event_deductions_and_admin_photo.sql in the Supabase SQL editor.";
const DEDUCTIONS_HINT = "Deductions need a database update. Run supabase/migrations/015_deductions_and_themes.sql in the Supabase SQL editor.";

/**
 * Write a pageant's sub-activities and their parts. `ids` maps the form's keys to saved ids; new ones get fresh
 * ids, so cut bases (which name sub-activities by key) and parts (which name their sub-activity) can be written in
 * the same go. Upserts, so a saved program is updated in place.
 */
async function insertProgram(activityId: string, rounds: CheckedRound[], ids: Map<string, string>, saved: Round[] = []) {
  for (const r of rounds) {
    if (!ids.has(r.key)) ids.set(r.key, randomUUID());
    for (const p of r.parts) if (!ids.has(p.key)) ids.set(p.key, randomUUID());
  }
  type Scored = Pick<CheckedRound, "scoring" | "timerSeconds">;
  const scoring = (r: Scored) => ({
    scoring_mode: r.scoring.mode,
    min_score: r.scoring.rules.min,
    max_score: r.scoring.rules.max,
    decimals: r.scoring.rules.decimals,
    criteria: r.scoring.criteria,
    criteria_display: r.scoring.display ?? "percent",
    timer_seconds: r.timerSeconds,
  });
  // parent_id is only sent when there are parts, so pageants without parts save on databases without migration 012;
  // live_scoring only when a sub-activity deliberates (or did), so programs that score live save without migration 040;
  // independent_scoring only when one is judged at its judges' own pace (or was), so others save without migration 041;
  // led_out_of_ten only when one shows out of 10 on the wall (or did), so others save without migration 042;
  // candidate_order only when one is judged candidate by candidate (or was), so others save without migration 045.
  const withParts = rounds.some((r) => r.parts.length > 0);
  const deliberated = saved.some((r) => !r.liveScoring) || rounds.some((x) => !x.liveScoring);
  const paced = saved.some((r) => r.independentScoring) || rounds.some((x) => x.independentScoring);
  const outOfTen = saved.some((r) => r.ledOutOfTen) || rounds.some((x) => x.ledOutOfTen);
  const byCandidate = saved.some((r) => r.candidateOrder) || rounds.some((x) => x.candidateOrder);
  // A part's results are its own (the sub-activity's unless set for each part), and only a live part shows out of 10
  // on the wall; the sub-activity keeps the choice as made.
  const live = (r: CheckedRound, part?: CheckedPart) => ({
    ...(deliberated ? { live_scoring: part ? part.liveScoring : r.liveScoring } : {}),
    ...(paced ? { independent_scoring: r.independentScoring } : {}),
    ...(outOfTen ? { led_out_of_ten: r.ledOutOfTen && (!part || part.liveScoring) } : {}),
  });
  const rows = rounds.flatMap((r) => [
    {
      id: ids.get(r.key)!,
      activity_id: activityId,
      segment: r.segment,
      name: r.name,
      position: r.position,
      weight: r.weight,
      ...scoring(r),
      cut_size: r.cutSize,
      cut_basis: r.cutBasis.map((k) => (k === PRELIMINARY ? k : ids.get(k))).filter(Boolean),
      ...(withParts ? { parent_id: null } : {}),
      ...live(r),
      ...(byCandidate ? { candidate_order: r.candidateOrder } : {}),
    },
    ...r.parts.map((p) => ({
      id: ids.get(p.key)!,
      activity_id: activityId,
      segment: r.segment,
      name: p.name,
      position: p.position,
      weight: p.weight,
      ...scoring(p),
      cut_size: null,
      cut_basis: [],
      parent_id: ids.get(r.key)!,
      // A part follows its sub-activity, but for its own results (and the order is the sub-activity's alone).
      ...live(r, p),
      ...(byCandidate ? { candidate_order: false } : {}),
    })),
  ]);
  check((await db().from("rounds").upsert(rows)).error);
}

/** The pageant an action addresses, as a board, when the signed-in admin manages it. */
async function managedPageant(activityId: string): Promise<{ session: AdminSession; board: Board } | null> {
  const found = await managedBoard(activityId);
  return found?.board.activity.kind === "pageant" ? found : null;
}

/** The activity an action addresses, as the organizer's board (with its deductions), when the signed-in admin manages it. */
async function managedBoard(activityId: string): Promise<{ session: AdminSession; board: Board } | null> {
  const session = await manage(activityId);
  if (!session) return null;
  // With its deductions: cuts that count the preliminary rank by its score after them.
  const board = await getAdminBoard(activityId);
  return board ? { session, board } : null;
}

const PAGEANT_NOT_FOUND = err("Pageant not found.");

/**
 * Save a pageant's program from the Segments tab: segment shares, sub-activities, their scoring, timers and cuts.
 * Each segment's only until it starts, so the rules can't change once anyone has scored by them: the whole program
 * before the preliminary starts, then pageant proper's until it starts.
 */
export const savePageant = traced("savePageant", async function savePageant(activityId: string, json: string): Promise<ActionResult> {
  const found = await managedPageant(activityId);
  if (!found) return PAGEANT_NOT_FOUND;
  const { board } = found;
  if (!editable(board.activity, "program", "proper")) return err("Pageant proper has started, so the program is final and can’t be changed.");
  const sent = parsePageantDraft(json);
  if (!sent) return err("The program couldn’t be read. Try again.");
  // Once the preliminary has started, its part (its sub-activities, its share and its deductions) stays as saved,
  // whatever the form sends: only pageant proper's comes from it.
  const started = editable(board.activity, "program") ? null : draftFromRounds(board.activity.preliminaryWeight, board.rounds, board.activity.violations);
  const draft = started
    ? {
        ...sent,
        preliminaryWeight: started.preliminaryWeight,
        violations: started.violations,
        rounds: [...started.rounds.filter((r) => r.segment === "preliminary"), ...sent.rounds.filter((r) => r.segment === "proper")],
      }
    : sent;
  const checked = checkPageant(draft, board.entries.length, newCriterionId);
  if (!checked.ok) return err(checked.error);
  const given = board.deductions?.length ?? 0;
  if (checked.violations === null && given > 0) {
    return err(`Take back the ${given === 1 ? "deduction" : `${given} deductions`} already given on the Session tab before turning deductions off.`);
  }

  // Saved sub-activities and parts come back keyed by their ids, so they're updated in place; insertProgram names the new ones.
  const saved = new Set(board.rounds.map((r) => r.id));
  const keys = draft.rounds.flatMap((r) => [r.key, ...(r.parts ?? []).map((p) => p.key)]);
  const ids = new Map(keys.filter((k) => saved.has(k)).map((k) => [k, k]));
  try {
    await insertProgram(activityId, checked.rounds, ids, board.rounds);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/parent_id/.test(message)) return needsMigration(PARTS_HINT);
    if (/live_scoring/.test(message)) return needsMigration(SEGMENTS_HINT);
    if (/independent_scoring/.test(message)) return needsMigration(ROUND_OWN_PACE_HINT);
    if (/led_out_of_ten/.test(message)) return needsMigration(LED_OUT_OF_TEN_HINT);
    if (/candidate_order/.test(message)) return needsMigration(ROUND_ORDER_HINT);
    return dbErr({ message });
  }
  const kept = new Set(ids.values());
  const removed = board.rounds.filter((r) => !kept.has(r.id)).map((r) => r.id);
  if (removed.length) {
    const { error } = await db().from("rounds").delete().in("id", removed);
    if (error) return dbErr(error);
  }
  // Violations are only written when deductions are (or were) on, so other programs save on databases without migration 015.
  const deductions = checked.violations !== null || board.activity.violations !== null;
  const { error } = await db()
    .from("activities")
    .update({ preliminary_weight: checked.preliminaryWeight, ...(deductions ? { violations: checked.violations } : {}) })
    .eq("id", activityId);
  if (error) return /violations/.test(error.message) ? needsMigration(DEDUCTIONS_HINT) : dbErr(error);
  changed();
  return ok("Program saved.");
});

/**
 * Every judge's device on an activity signed out, and their screens told: judges enter their codes and pair again. For
 * a reset, an archive, and a pageant paused between its segments.
 */
async function signOutJudgeDevices(activityId: string) {
  const { data: judgeRows } = await db().from("judges").select("id").eq("activity_id", activityId);
  if (!judgeRows?.length) return;
  await db().from("judge_devices").delete().in("judge_id", judgeRows.map((j) => j.id as string));
  await db().from("judges").update({ devices_updated_at: new Date().toISOString() }).eq("activity_id", activityId);
}

/**
 * A pageant paused in the break (`pause`), or resumed: only from where it stood when this was decided, not after another
 * desk has moved it. Pausing signs every judge's device out, so nobody's left waiting while the organizer is away.
 */
async function pauseOrResume(activity: Activity, pause: boolean, done: string): Promise<ActionResult> {
  const write = db()
    .from("activities")
    .update({ paused_at: pause ? new Date().toISOString() : null }, { count: "exact" })
    .eq("id", activity.id)
    .eq("session_state", "live")
    .eq("preliminary_ended_at", activity.preliminaryEndedAt!)
    .is("proper_started_at", null);
  const { error, count } = await (pause ? write.is("paused_at", null) : write.eq("paused_at", activity.pausedAt!));
  if (error) return /paused_at/.test(error.message) ? needsMigration(PAUSE_HINT) : dbErr(error);
  if (!count) return err("The pageant moved on meanwhile, so nothing was changed. Check where it stands now.");
  if (pause) await signOutJudgeDevices(activity.id);
  changed(activity.publicId);
  return ok(done);
}

const PAUSE_HINT = "Pausing a pageant needs a database update. Run supabase/migrations/047_activity_paused.sql in the Supabase SQL editor.";

/**
 * Judge another sub-activity (or none, to have judges wait). Judges' screens wait for the first candidate.
 * Refused while an earlier cut is waiting to be confirmed, because it decides who is judged.
 */
export const setCurrentRound = traced("setCurrentRound", async function setCurrentRound(activityId: string, roundId: string | null): Promise<ActionResult> {
  // A pageant's sub-activity, or the part of an event judged in parts (see event-parts.ts).
  if (!(await manage(activityId))) return NOT_FOUND;
  const board = await getAdminBoard(activityId);
  if (!board || board.rounds.length === 0) return PAGEANT_NOT_FOUND;
  if (board.activity.sessionState !== "live") return err("Start the session first.");
  // The judges are reviewing one: their screens stay on it until it's signed off.
  const deliberating = deliberatingRound(board);
  if (deliberating && deliberating.id !== roundId) return err(`The judges are deliberating ${roundLabel(board.rounds, deliberating)}. Sign it off first.`);
  if (roundId !== null) {
    const round = board.rounds.find((r) => r.id === roundId);
    if (!round) return err("Sub-activity not found.");
    // A sub-activity with parts is judged part by part, unless it's judged candidate by candidate: then as a whole.
    if (partsOf(board.rounds, round.id).length && !byCandidate(board.rounds, round)) return err(`Choose which part of ${round.name} to judge.`);
    const unit = unitOf(board.rounds, round);
    if (unit !== round && byCandidate(board.rounds, unit)) return err(`${unit.name} is judged candidate by candidate. Put ${unit.name} on judges’ screens.`);
    const { blockedBy } = roundPool(board, round.id);
    if (blockedBy) return err(`Confirm the ${blockedBy.name} cut first. It decides who is judged in ${round.name}.`);
    // Only the segment running now: the preliminary until it ends, then pageant proper once it has started.
    const closed = segmentClosed(board.activity, round);
    if (closed) return err(closed);
  }
  // Only while the segment it was decided in still runs: not after another desk has ended the preliminary.
  const { preliminaryEndedAt, properStartedAt } = board.activity;
  const write = (segments: boolean) => {
    let update = db()
      .from("activities")
      .update({ current_round_id: roundId, current_entry_id: null, led_entry_id: null, scoring_closes_at: null }, { count: "exact" })
      .eq("id", activityId)
      .eq("session_state", "live");
    if (segments) {
      update = preliminaryEndedAt ? update.eq("preliminary_ended_at", preliminaryEndedAt) : update.is("preliminary_ended_at", null);
      update = properStartedAt ? update.eq("proper_started_at", properStartedAt) : update.is("proper_started_at", null);
    }
    // Nor over a sub-activity another desk put on judges' screens meanwhile (its deliberation, say).
    const { currentRoundId } = board.activity;
    return currentRoundId ? update.eq("current_round_id", currentRoundId) : update.is("current_round_id", null);
  };
  let { error, count } = await write(true);
  // Before migration 040 there are no segments to hold to: the preliminary runs as it did.
  if (error && /preliminary_ended_at|proper_started_at/.test(error.message)) ({ error, count } = await write(false));
  if (error) return dbErr(error);
  if (!count) {
    changed();
    // Pressed twice: the first already put it on.
    const now = await getActivity(activityId);
    if (now?.sessionState === "live" && now.currentRoundId === roundId) return ok();
    return err("The pageant moved on meanwhile, so nothing was changed. Check where it stands now.");
  }
  changed();
  return ok();
});

/**
 * Restart the timer for the entry or candidate on screen, or give judges 15 more seconds. Reopens scoring once it has
 * closed. A pageant's timer is its sub-activity's; an event's, its own (see eventTimer).
 */
export const extendScoring = traced("extendScoring", async function extendScoring(activityId: string, how: "restart" | "more"): Promise<ActionResult> {
  const session = await manage(activityId);
  if (!session) return NOT_FOUND;
  // The new closing time is worked out from what was read, so it's written only if nothing has moved since: not the
  // entry on screen (showing the next one starts its own timer, which this would otherwise cut short or stretch), nor
  // the closing time (two quick +15 s each count). If something has, it's worked out again.
  for (let attempt = 0; attempt < 3; attempt++) {
    const board = await getAdminBoard(activityId);
    if (!board) return NOT_FOUND;
    const { activity, rounds } = board;
    const pageant = activity.kind === "pageant";
    // A pageant's sub-activity, or an event's part (see event-parts.ts): its own timer.
    const inRounds = rounds.length > 0;
    const round = inRounds ? rounds.find((r) => r.id === activity.currentRoundId) : undefined;
    if (activity.sessionState !== "live" || (inRounds && !round) || !activity.currentEntryId) return err(pageant ? "Show a candidate first." : "Show an entry first.");
    const seconds = inRounds ? round!.timerSeconds : eventTimer(activity);
    if (!seconds) return err(`${inRounds ? round!.name : activity.name} has no timer.`);
    const now = Date.now();
    const from = Math.max(now, activity.scoringClosesAt ? Date.parse(activity.scoringClosesAt) : now);
    const closesAt = how === "restart" ? now + seconds * 1000 : from + 15_000;
    const update = db()
      .from("activities")
      .update({ scoring_closes_at: new Date(closesAt).toISOString() })
      .eq("id", activityId)
      .eq("session_state", "live")
      .eq("current_entry_id", activity.currentEntryId);
    const unchanged = activity.scoringClosesAt ? update.eq("scoring_closes_at", activity.scoringClosesAt) : update.is("scoring_closes_at", null);
    const { data, error } = await (round ? unchanged.eq("current_round_id", round.id) : unchanged).select("id");
    if (error) return dbErr(error);
    if (data.length) {
      changed();
      return ok();
    }
  }
  return err("The timer changed just as you pressed that. Check it, and try again if you still need to.");
});

/**
 * Confirm a cut once every score in its basis is in, and any tie at it is broken by the chair of the board of judges
 * (see breakCutTie): in their order. The candidates who go through are the only ones judged from the next sub-activity
 * on, and the final cut's order is the final placement. `shown`: the picks the desk showed, one list per tie (see
 * cutResult). They must still be the chair's, so a change the desk hadn't shown yet isn't confirmed unseen; on a
 * database without migration 048, which can't keep the chair's, they're the organizer's own, as before.
 */
export const confirmCut = traced("confirmCut", async function confirmCut(activityId: string, roundId: string, shown?: string[][]): Promise<ActionResult> {
  const found = await managedPageant(activityId);
  if (!found) return PAGEANT_NOT_FOUND;
  const { board } = found;
  if (board.activity.sessionState === "draft") return err("Start the session first.");
  if (board.activity.sessionState === "ended") return CUTS_FINAL;
  const round = board.rounds.find((r) => r.id === roundId);
  if (!round || round.cutSize === null) return err("That cut isn’t part of this pageant.");
  const plan = cutPlan(board, round);
  const shownPicks = Array.isArray(shown) ? shown.map((p) => (Array.isArray(p) ? p.map(String) : [])) : null;
  const organizerBreaks = round.cutTies === undefined;
  const picks = organizerBreaks ? shownPicks : chairPicks(plan, round.cutTies);
  const result = cutResult(plan, picks ?? []);
  const next = programOrder(board.rounds)[programOrder(board.rounds).findIndex((r) => r.id === roundId) + 1];
  const done = (ids: string[]) =>
    ok(plan.final ? "Final results confirmed." : `Top ${ids.length} confirmed.${next ? ` ${next.name} judges these ${ids.length} candidates.` : ""}`);
  // Confirmed already: pressed twice, or sent again after its reply was lost, it's done; with other picks, it says so.
  const same = (ids: string[] | null) => result.ok && ids !== null && ids.join() === result.entryIds.join();
  if (round.cutEntryIds !== null) return same(round.cutEntryIds) ? done(round.cutEntryIds) : err("That cut is already confirmed.");
  // A correction still open could change the scores the cut ranks by: it's settled first.
  if ((await getCorrections(activityId))?.some((c) => c.status === "open")) {
    return err("A score correction is still waiting. Settle it before confirming the cut.");
  }
  const chair = cutChair(board, round);
  const who = chair ? `${chair.name}, the chair of the board of judges,` : "The chair of the board of judges";
  if (!result.ok) return err(organizerBreaks || picks !== null || !plan.ready ? result.error : `${who} hasn’t broken the tie yet.`);
  if (!organizerBreaks && shownPicks && JSON.stringify(shownPicks) !== JSON.stringify(picks)) {
    return err(`${who} changed the picks just now. Check them, and confirm again.`);
  }
  const { error, count } = await db().from("rounds").update({ cut_entry_ids: result.entryIds }, { count: "exact" }).eq("id", roundId).is("cut_entry_ids", null);
  if (error) return dbErr(error);
  changed();
  if (!count) {
    // Confirmed from another screen meanwhile: the same candidates is done, others are its call.
    const { data } = await db().from("rounds").select("cut_entry_ids").eq("id", roundId).maybeSingle();
    const ids = (data as { cut_entry_ids: string[] | null } | null)?.cut_entry_ids ?? null;
    return same(ids) ? done(result.entryIds) : err("That cut was confirmed meanwhile, from another screen. Check who went through.");
  }
  return done(result.entryIds);
});

const CUTS_FINAL = err("The pageant has ended, so its cuts are final. Reopen it to change them.");

const MAX_DEDUCTIONS = 500;

/** Why deductions can't change now, or null when they can. */
function deductionsClosed(board: Board): string | null {
  if (board.activity.kind === "event") {
    if (board.activity.deductionTypes === null) return "This event has no deductions. They’re set up when it’s created.";
    if (deductionsOpen(board)) return null;
    return board.activity.sessionState === "deliberation" ? "The deliberation has started, so deductions are final." : "Judging has ended, so deductions are final.";
  }
  if (board.activity.violations === null) return "This pageant has no deductions. Turn them on on the Segments tab before the session starts.";
  // Paused between the segments, nothing moves until it's resumed.
  if (pausedPageant(board.activity)) return "The pageant is paused. Resume it to record deductions.";
  if (deductionsOpen(board)) return null;
  return board.activity.sessionState === "ended" ? "The session has ended, so deductions are final." : "Pageant proper has started, so deductions are final.";
}

/**
 * Take points off a candidate's preliminary score for a violation: one listed at setup (`violationId`, whose reason
 * and points are used), or another with its reason and points typed at the desk. Until pageant proper starts.
 * An event's: one of its deductions (`violationId`, whose name and kind are used), with the points typed at the desk,
 * until judging ends.
 */
export const addDeduction = traced("addDeduction", async function addDeduction(
  activityId: string,
  entryId: string,
  violationId: string | null,
  reason: string,
  points: string,
  deductionId: string,
): Promise<ActionResult> {
  const found = await managedBoard(activityId);
  if (!found) return NOT_FOUND;
  const { board } = found;
  const closed = deductionsClosed(board);
  if (closed) return err(closed);
  const event = board.activity.kind === "event";
  const entry = board.entries.find((e) => e.id === entryId);
  if (!entry) return err(event ? "Choose the entry." : "Choose the candidate.");
  if (!isUuid(deductionId)) return err("That deduction wasn’t sent correctly. Try again.");
  if (event) {
    const type = board.activity.deductionTypes?.find((t) => t.id === violationId);
    if (!type) return err("Choose one of this event’s deductions.");
    if (isWithdrawn(entry)) return err(`${entry.name} has withdrawn, so their score doesn’t count.`);
    const off = deductionPoints(String(points ?? ""));
    if (Number.isNaN(off)) return err(`Give the points off, from 0.01 to ${MAX_DEDUCTION}.`);
    const done = ok(`${formatBound(off)} ${off === 1 ? "point" : "points"} off ${entry.name}’s score: ${type.name}.`);
    if (board.deductions?.some((d) => d.id === deductionId)) return done;
    if ((board.deductions?.length ?? 0) >= MAX_DEDUCTIONS) return err(`An event can have up to ${MAX_DEDUCTIONS} deductions.`);
    const { error } = await db()
      .from("deductions")
      .insert({ id: deductionId, activity_id: activityId, entry_id: entry.id, points: off, reason: type.name, per_judge: type.perJudge });
    if (error?.code === "23505") return done;
    if (error) return /per_judge/.test(error.message) ? needsMigration(EVENT_DEDUCTIONS_HINT) : dbErr(error);
    changed(board.activity.publicId);
    return done;
  }
  let why: string;
  let off: number;
  if (violationId) {
    const violation = board.activity.violations?.find((v) => v.id === violationId);
    if (!violation) return err("That violation isn’t on this pageant’s list.");
    why = violation.reason;
    off = violation.points;
  } else {
    why = String(reason ?? "").replace(/\s+/g, " ").trim();
    if (!why) return err("Give the reason for the deduction.");
    if (why.length > MAX_REASON) return err(`Keep the reason to ${MAX_REASON} characters.`);
    off = deductionPoints(String(points ?? ""));
    if (Number.isNaN(off)) return err(`Give the points off the preliminary score, from 0.01 to ${MAX_DEDUCTION}.`);
  }
  const done = ok(`${formatBound(off)} ${off === 1 ? "point" : "points"} off ${entry.name}’s preliminary score: ${why}.`);
  // Sent again (the reply to the first was lost, say): it's in already, and the points don't come off twice.
  if (board.deductions?.some((d) => d.id === deductionId)) return done;
  if ((board.deductions?.length ?? 0) >= MAX_DEDUCTIONS) return err(`A pageant can have up to ${MAX_DEDUCTIONS} deductions.`);
  const { error } = await db().from("deductions").insert({ id: deductionId, activity_id: activityId, entry_id: entry.id, points: off, reason: why });
  if (error?.code === "23505") return done;
  if (error) return /deductions/.test(error.message) ? needsMigration(DEDUCTIONS_HINT) : dbErr(error);
  changed();
  return done;
});

/** Take back a deduction, until pageant proper starts (an event's, until judging ends). */
export const removeDeduction = traced("removeDeduction", async function removeDeduction(activityId: string, deductionId: string): Promise<ActionResult> {
  const found = await managedBoard(activityId);
  if (!found) return NOT_FOUND;
  const { board } = found;
  const closed = deductionsClosed(board);
  if (closed) return err(closed);
  const deduction = board.deductions?.find((d) => d.id === deductionId);
  if (!deduction) return err("That deduction was already taken back.");
  const { error } = await db().from("deductions").delete().eq("id", deduction.id).eq("activity_id", activityId);
  if (error) return dbErr(error);
  // An event's results count them, so its live results change too.
  changed(board.activity.kind === "event" ? board.activity.publicId : undefined);
  const name = board.entries.find((e) => e.id === deduction.entryId)?.name ?? (board.activity.kind === "event" ? "The entry" : "The candidate");
  return ok(`Took back ${name}’s deduction for ${deduction.reason}.`);
});

/** Take back a confirmed cut, as long as nobody has scored the sub-activities after it yet. */
export const undoCut = traced("undoCut", async function undoCut(activityId: string, roundId: string): Promise<ActionResult> {
  const found = await managedPageant(activityId);
  if (!found) return PAGEANT_NOT_FOUND;
  const { board } = found;
  if (board.activity.sessionState === "ended") return CUTS_FINAL;
  const order = programOrder(board.rounds);
  const index = order.findIndex((r) => r.id === roundId);
  if (index < 0 || order[index].cutSize === null) return err("That cut isn’t part of this pageant.");
  // Pressed twice, or sent again: it's open.
  if (order[index].cutEntryIds === null) return ok("The cut is open again.");
  const later = [...new Set(order.slice(index + 1).flatMap((r) => [r.id, ...partsOf(board.rounds, r.id).map((p) => p.id)]))];
  const scoredAfter = "Judges have already scored after this cut, so it can’t be taken back.";
  if (board.scores.some((s) => s.roundId && later.includes(s.roundId))) return err(scoredAfter);
  if (later.length) {
    // Nobody can be judged after an unconfirmed cut: a later sub-activity on screen goes back to waiting first, so no
    // score lands in it as the cut opens. Then it's checked again, for one that came in meanwhile.
    const { currentRoundId } = board.activity;
    if (currentRoundId && later.includes(currentRoundId)) {
      await db()
        .from("activities")
        .update({ current_round_id: null, current_entry_id: null, led_entry_id: null, scoring_closes_at: null })
        .eq("id", activityId)
        .eq("current_round_id", currentRoundId);
    }
    const { count, error } = await db().from("scores").select("id", { count: "exact", head: true }).eq("activity_id", activityId).in("round_id", later);
    if (error) return dbErr(error);
    if (count) {
      changed();
      return err(scoredAfter);
    }
  }
  const { error } = await db().from("rounds").update({ cut_entry_ids: null }).eq("id", roundId);
  if (error) return dbErr(error);
  changed();
  return ok("The cut is open again.");
});

// Activities ------------------------------------------------------------------

/**
 * Create an event, or (kind=pageant) a pageant: candidates, judges and a program of sub-activities from the
 * pageant setup, sent as JSON in `pageant`.
 */
export const createActivity = traced("createActivity", async function createActivity(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const result = await createFromForm(formData);
  if (!("activityId" in result)) return result;
  // The list of activities, if the browser has it cached, now has one more.
  changed();
  redirect(`/admin/${result.activityId}`);
});

/**
 * A sample event or pageant with made-up judges and entries, nothing scored, for trying the app out: test sites only
 * (see testToolsAllowed). Made through the create form's own path, so it's set up as one an organizer typed.
 */
export const createSample = traced("createSample", async function createSample(kind: SampleKind): Promise<ActionResult> {
  if (!testToolsAllowed()) return err("Sample activities are only made on a test site.");
  const result = await createFromForm(sampleForm(kind === "pageant" ? "pageant" : "event"));
  if (!("activityId" in result)) return result.ok ? err("That didn’t save. Try again.") : result;
  changed();
  redirect(`/admin/${result.activityId}`);
});

/** A new activity: where to find it, and its entries' ids in running order (for adding their photos next). */
type Created = { activityId: string; entryIds: string[] };
export type CreateResult = ({ ok: true } & Created) | Extract<ActionResult, { ok: false }>;

/**
 * Create a pageant without leaving the page, so the setup can then upload each candidate's photo on its own:
 * together they can be more than one request may carry. The page goes to the pageant once they're up.
 */
export const createPageant = traced("createPageant", async function createPageant(formData: FormData): Promise<CreateResult> {
  const result = await createFromForm(formData);
  if ("activityId" in result) return { ok: true, ...result };
  return result.ok ? { ok: false, error: "That didn’t save. Try again." } : result;
});

async function createFromForm(formData: FormData): Promise<ActionResult | Created> {
  const session = await requireAdmin();
  const pageant = formData.get("kind") === "pageant";
  // The organizer confirms they have the consent of the people they name in it (see ConsentField).
  if (formData.get("consent") !== "on") return err("Confirm you have the consent of the people named here.");

  const name = cleanName(formData.get("name"));
  if (!name) return err(pageant ? "Give the pageant a name." : "Give the activity a name.");
  const resultDecimals = readResultDecimals(formData);
  if (typeof resultDecimals !== "number") return err(resultDecimals.error);

  // The entries' (or candidates') one general field of details, when any were typed, and each one's after its name.
  const entryFields = newEntryFields(formData);
  const entryRows = entryLines(formData.get("entries"), entryFields);
  const entries = entryRows.map((e) => e.name);
  if (entries.length > MAX_ENTRIES) return err(`An activity can have up to ${MAX_ENTRIES} entries.`);

  // An event's scoring, or a pageant's program; a pageant scores in its sub-activities, so its own range is a placeholder.
  let columns: Record<string, unknown>;
  let program: CheckedRound[] = [];
  if (pageant) {
    if (entries.length < 2) return err("A pageant needs at least two candidates.");
    const draft = parsePageantDraft(String(formData.get("pageant") ?? ""));
    if (!draft) return err("The pageant’s program couldn’t be read. Try again.");
    const checked = checkPageant(draft, entries.length, newCriterionId);
    if (!checked.ok) return err(checked.error);
    program = checked.rounds;
    columns = {
      kind: "pageant",
      preliminary_weight: checked.preliminaryWeight,
      min_score: 0,
      max_score: 100,
      decimals: 2,
      // Only written with deductions on, so pageants without them create on databases without migration 015.
      ...(checked.violations !== null ? { violations: checked.violations } : {}),
    };
  } else if (formData.get("parts")) {
    // Judged in parts (e.g. Presentation 80%, Other matter 20%), each with its own scoring: the event's own scoring is
    // its whole score out of 100, worked out from the parts (see combinedBoard).
    let raw: unknown;
    try {
      raw = JSON.parse(String(formData.get("parts")));
    } catch {
      return err("The parts couldn’t be read. Try again.");
    }
    const live = formData.get("live_scoring") === "on";
    const checked = checkEventParts(
      parsePartDrafts(raw) ?? [],
      { byEntry: formData.get("part_order") !== "part", liveScoring: live, ownPace: !live && formData.get("independent_scoring") === "on" },
      newCriterionId,
    );
    if (!checked.ok) return err(checked.error);
    program = [checked.round];
    columns = { min_score: 0, max_score: 100, decimals: 2 };
  } else {
    const parsed = readScoring(formData);
    if ("error" in parsed) return err(parsed.error);
    columns = scoringColumns(parsed.scoring);
  }
  if (!pageant) {
    // Live scoring is off unless the form says on (the database's default is on, so it's written only when off). Judges
    // seeing the ranking while they deliberate is written only when on, so events without it create before migration 032.
    if (formData.get("live_scoring") !== "on") {
      columns.live_scoring = false;
      if (formData.get("judges_see_ranking") === "on") columns.judges_see_ranking = true;
      if (formData.get("independent_scoring") === "on") columns.independent_scoring = true;
    }
    // Its deductions, named here and given at the desk: written only when it has them, so others create before 053.
    let sentDeductions: unknown = null;
    try {
      sentDeductions = formData.get("deductions") ? JSON.parse(String(formData.get("deductions"))) : null;
    } catch {
      return err("The deductions couldn’t be read. Try again.");
    }
    const deductions = checkDeductionTypes(sentDeductions, () => crypto.randomUUID());
    if (!deductions.ok) return err(deductions.error);
    if (deductions.types) columns.deduction_types = deductions.types;
  }
  // Written only with fields, so activities without them create before migration 033.
  if (entryFields.length) columns.entry_fields = entryFields;
  // Who signs the results on paper, added on the create form (and changed later in Settings). Written only when there
  // are some, as an activity without them has always been created.
  let sent: unknown;
  try {
    sent = JSON.parse(String(formData.get("signatories") ?? "[]"));
  } catch {
    return err("The signatories couldn’t be read. Try again.");
  }
  const signatories = cleanSignatories(sent);
  if ("error" in signatories) return err(signatories.error);
  // At least one signs the results under "Certified correct", after the judges: an activity is set up with them.
  if (!signatories.length) return err("Add at least one signatory: who tabulated the results and signs them.");
  columns.signatories = signatories;
  // Written only when given, so activities without one create before migration 035.
  const location = cleanLocation(formData.get("location"));
  if (location) columns.location = location;
  // An event's scoring timer, written only when set, so events create before migration 038.
  if (!pageant && !program.length) {
    const timer = readTimer(formData.get("timer_seconds"));
    if (timer !== null && typeof timer === "object") return err(timer.error);
    if (timer !== null) columns.timer_seconds = timer;
  }

  const judgeCount = Number(formData.get("judgeCount"));
  if (!Number.isInteger(judgeCount) || judgeCount < 1 || judgeCount > MAX_JUDGES) {
    return err(`An activity needs 1 to ${MAX_JUDGES} judges.`);
  }
  const judges: { name: { first: string; last: string; name: string }; photo: Photo | null; panel: JudgePanel }[] = [];
  for (let i = 0; i < judgeCount; i++) {
    const judgeName = readJudgeName(formData, `judge-${i}-`, `judge ${i + 1}`);
    if ("error" in judgeName) return err(judgeName.error.replace(/\bjudge (\d+)/, "Judge $1"));
    const photo = await photoFile(formData.get(`judge-${i}-photo`));
    if (photo === "invalid") return err(`The photo for ${judgeName.name} must be an image under 2 MB.`);
    judges.push({ name: judgeName, photo, panel: pageant ? readPanel(formData.get(`judge-${i}-panel`)) : "all" });
  }
  // The chair of the board of judges, by position in the list; a pageant with separate boards has one per board
  // ("0,3"). Another judge can take over until the session starts (setChair). An event with live scoring has none:
  // only the organizer moves between entries.
  const liveEvent = !pageant && formData.get("live_scoring") === "on";
  const chairs = new Set(
    String(liveEvent ? "" : (formData.get("chair") ?? ""))
      .split(",")
      .filter((t) => /^\d+$/.test(t) && Number(t) < judgeCount)
      .map(Number),
  );
  if (pageant) {
    const gap = panelGap(judges.map((j) => j.panel)) ?? chairGap(judges.map((j, i) => ({ panel: j.panel, isChair: chairs.has(i) })));
    if (gap) return err(gap);
  } else if (!liveEvent && chairs.size !== 1) {
    return err("Choose the chair of the board of judges.");
  }
  // Only sent when a judge sits out a segment, so pageants with one board save on databases without migration 013.
  const panels = judges.some((j) => j.panel !== "all");

  const owner_id = session.kind === "organizer" ? session.admin.id : null;
  // The form's id for this submission (see newRequestId) is the new activity's.
  const requestId = String(formData.get("requestId") ?? "");
  const id = isUuid(requestId) ? requestId : randomUUID();

  // The draft it was set up from is claimed first, in one step: of two windows creating from the same draft, only one
  // does. Taken back if the activity then can't be created, so nothing typed into it is lost.
  const draftId = String(formData.get("draftId") ?? "");
  let claimed: Record<string, unknown> | null = null;
  if (isUuid(draftId)) {
    const { data: taken } = await ownDrafts(session, db().from("activity_drafts").delete().eq("id", draftId)).select("*");
    claimed = (taken as Record<string, unknown>[] | null)?.[0] ?? null;
    if (!claimed) {
      // A resend of this same form, whose first send created the activity (and used the draft): that activity.
      const { data: made } = await db().from("activities").select("id").eq("id", id).maybeSingle();
      if (made) return createdBefore(id, owner_id);
      return { ok: false, error: DRAFT_GONE, code: "draft-gone" };
    }
  }
  const insert = async (): Promise<ActionResult | Created> => {
    let activityId: string | null = null;
    for (let attempt = 0; attempt < 5 && !activityId; attempt++) {
      const { data, error } = await db()
        .from("activities")
        .insert({
          id,
          name,
          owner_id,
          public_id: newPublicId(),
          ...columns,
          // Only written when changed, so databases without migration 007 can still create activities.
          ...(resultDecimals === 2 ? {} : { result_decimals: resultDecimals }),
        })
        .select("id")
        .single();
      if (error && /kind|preliminary_weight/.test(error.message)) return needsMigration(PAGEANT_HINT);
      if (error && /violations/.test(error.message)) return needsMigration(DEDUCTIONS_HINT);
      if (error && /deduction_types/.test(error.message)) return needsMigration(EVENT_DEDUCTIONS_HINT);
      if (error && /scoring_mode|criteria/.test(error.message)) return needsMigration(SCORING_HINT);
      if (error && /result_decimals/.test(error.message)) return needsMigration(PHOTOS_AND_PLACES_HINT);
      // Before migration 021: no live_scoring column, and three decimal places break the old check.
      if (error && /live_scoring|activities_decimals_check/.test(error.message)) return needsMigration(DELIBERATION_HINT);
      if (error && /judges_see_ranking/.test(error.message)) return needsMigration(OPTIONS_HINT);
      if (error && /entry_fields/.test(error.message)) return needsMigration(REASONS_HINT);
      if (error && /independent_scoring/.test(error.message)) return needsMigration(OWN_PACE_HINT);
      if (error && /location/.test(error.message)) return needsMigration(LOCATION_HINT);
      if (error && /timer_seconds/.test(error.message)) return needsMigration(TIMER_HINT);
      // This form was sent before and made it (the reply was lost, say): that's the activity, not a second copy.
      if (error?.code === "23505" && /activities_pkey/.test(error.message)) return createdBefore(id, owner_id);
      // Otherwise its public link was taken: another try, with another.
      if (error && error.code !== "23505") return dbErr(error);
      activityId = (data as { id: string } | null)?.id ?? null;
    }
    if (!activityId) return err("Could not create the activity. Try again.");

    const uploaded: string[] = [];
    let entryIds: string[] = [];
    try {
      if (program.length) await insertProgram(activityId, program, new Map());
      const { data, error } = await db()
        .from("judges")
        // Every row has the same keys: in a bulk insert a missing key becomes null, not the column's default.
        .insert(
          judges.map((j, position) => ({ activity_id: activityId, position, ...nameColumns(j.name), is_chair: chairs.has(position), ...(panels ? { panel: j.panel } : {}) })),
        )
        .select("id, position");
      check(error);
      const rows = (data as { id: string; position: number }[]).sort((a, b) => a.position - b.position);
      await assignCodes(rows.map((r) => r.id));

      // The judges' photos go up together. Every upload finishes before a failure is raised, so the clean-up below
      // removes all that made it.
      const photoUploads = await Promise.allSettled(
        rows.map(async (row) => {
          const photo = judges[row.position].photo;
          if (!photo) return;
          const path = await uploadPhoto(activityId, row.id, photo);
          uploaded.push(path);
          check((await db().from("judges").update({ photo_path: path }).eq("id", row.id)).error);
        }),
      );
      const failedUpload = photoUploads.find((r) => r.status === "rejected");
      if (failedUpload) throw failedUpload.reason;

      if (entries.length) {
        const { data: rows, error: entriesError } = await db()
          .from("entries")
          .insert(entryRows.map((e, position) => ({ activity_id: activityId, name: e.name, position, ...(entryFields.length ? { details: e.details } : {}) })))
          .select("id, position");
        check(entriesError);
        entryIds = (rows as { id: string; position: number }[]).sort((a, b) => a.position - b.position).map((r) => r.id);
      }
    } catch (e) {
      await db().from("activities").delete().eq("id", activityId);
      removeFiles(uploaded);
      const message = e instanceof Error ? e.message : "unknown error";
      if (missingJudgeColumns(message)) return needsMigration(JUDGES_HINT);
      // Before migration 013 an activity has one chair, so separate boards' two chairs break judges_one_chair_idx.
      if (/panel|one_chair/.test(message)) return needsMigration(PANELS_HINT);
      if (/parent_id/.test(message)) return needsMigration(PARTS_HINT);
      if (/live_scoring/.test(message)) return needsMigration(SEGMENTS_HINT);
      // Before /rounds/: a missing column's message names the table.
      if (/independent_scoring/.test(message)) return needsMigration(ROUND_OWN_PACE_HINT);
      if (/led_out_of_ten/.test(message)) return needsMigration(LED_OUT_OF_TEN_HINT);
      if (/candidate_order/.test(message)) return needsMigration(ROUND_ORDER_HINT);
      if (/rounds/.test(message)) return needsMigration(PAGEANT_HINT);
      log("error", "create_failed", { kind: pageant ? "pageant" : "event", error: message });
      return err(`The ${pageant ? "pageant" : "activity"} couldn’t be created, and nothing was saved. Check the connection and try again.`);
    }
    return { activityId, entryIds };
  };
  const created = await insert();
  if (claimed && !("activityId" in created)) await db().from("activity_drafts").insert(claimed);
  return created;
}

/** The activity an earlier send of the same form created: its entries' ids in running order, as when it was made. */
async function createdBefore(activityId: string, ownerId: string | null): Promise<ActionResult | Created> {
  const [{ data: activity }, { data: entries, error }] = await Promise.all([
    db().from("activities").select("owner_id").eq("id", activityId).maybeSingle(),
    db().from("entries").select("id").eq("activity_id", activityId).order("position").order("created_at"),
  ]);
  if (!activity || (activity as { owner_id: string | null }).owner_id !== ownerId || error) return err("Could not create the activity. Try again.");
  return { activityId, entryIds: (entries as { id: string }[]).map((e) => e.id) };
}

/**
 * Only the name can change. Scoring (mode, range or criteria, decimal places, how totals and results show)
 * is fixed when the activity is created, so results can't be changed by changing the rules afterwards.
 */
export const updateSettings = traced("updateSettings", async function updateSettings(activityId: string, _prev: FormResult, formData: FormData): Promise<FormResult> {
  if (!(await manage(activityId))) return NOT_FOUND;
  const name = cleanName(formData.get("name"));
  if (!name) return err("Give the activity a name.");
  // The location is written only when it changes, so the name saves before migration 035 too.
  const location = cleanLocation(formData.get("location"));
  const before = formData.has("location") ? await getActivity(activityId) : null;
  const update = before && (before.location ?? null) !== location ? { name, location } : { name };
  const { error } = await db().from("activities").update(update).eq("id", activityId);
  if (error && /location/.test(error.message)) return needsMigration(LOCATION_HINT);
  if (error) return dbErr(error);
  changed();
  return ok("location" in update ? "Saved." : "Name saved.");
});

/**
 * Live scoring on or off for an event, until judging starts (after that, judges and the audience would see the rules
 * change mid-show).
 */
export const setLiveScoring = traced("setLiveScoring", async function setLiveScoring(activityId: string, on: boolean): Promise<ActionResult> {
  if (typeof on !== "boolean") return err("Choose whether scores show live.");
  if (!(await manage(activityId))) return NOT_FOUND;
  const activity = await getActivity(activityId);
  if (!activity || activity.kind !== "event") return err("Only an event’s live scoring can change.");
  if (!editable(activity, "rules")) return err("Live scoring can’t change once judging has started.");
  // Parts with their own judges: no judge has a total to show live (see ownJudges), so the results wait for a deliberation.
  if (on) {
    const { data: own } = await db().from("judges").select("id").eq("activity_id", activityId).not("part_ids", "is", null).limit(1);
    if (own?.length) return err("Each part has its own judges, so the results come after a deliberation. Set every judge to score every part first.");
  }
  const { error } = await db().from("activities").update({ live_scoring: on }).eq("id", activityId).eq("session_state", "draft");
  if (error) return /live_scoring/.test(error.message) ? needsMigration(DELIBERATION_HINT) : dbErr(error);
  // With live scoring there's no chair: only the organizer moves between entries. Turned off again, one is chosen on
  // the Judges tab before the session starts.
  if (on) await db().from("judges").update({ is_chair: false }).eq("activity_id", activityId).eq("is_chair", true);
  // Judged in parts, its parts' results go out as its own do (see event-parts.ts).
  const parts = await db().from("rounds").update({ live_scoring: on }).eq("activity_id", activityId);
  if (parts.error) return dbErr(parts.error);
  changed();
  return ok(on ? "Live scoring is on." : "Live scoring is off. The judges deliberate and sign before the results show.");
});

/**
 * An event's scoring timer (seconds judges get for each entry shown, or null for none), until the session starts: it's
 * one of the rules judges score by, with simple or criteria scoring (see eventTimer).
 */
export const setEventTimer = traced("setEventTimer", async function setEventTimer(activityId: string, seconds: number | null): Promise<ActionResult> {
  if (seconds !== null && !(Number.isInteger(seconds) && seconds >= 5 && seconds <= 3600)) return err("Set the timer from 5 to 3600 seconds, or turn it off.");
  if (!(await manage(activityId))) return NOT_FOUND;
  const activity = await getActivity(activityId);
  if (!activity || activity.kind !== "event") return err("Only an event has a timer of its own: a pageant’s are its sub-activities’.");
  if (!editable(activity, "rules")) return err("The timer can’t change once judging has started.");
  if ((await getRounds(activityId)).length) return err("Each part of this event has its own timer, set when it was created.");
  const { error } = await db().from("activities").update({ timer_seconds: seconds }).eq("id", activityId).eq("session_state", "draft");
  if (error) return /timer_seconds/.test(error.message) ? needsMigration(TIMER_HINT) : dbErr(error);
  changed();
  return ok(seconds ? `Judges get ${seconds} seconds per entry.` : "No time limit.");
});

/**
 * The decimal places judges score with (an event's; a pageant's are its sub-activities') and those its results show,
 * until judging first starts: one of the rules, like the timer. The rules as they stand must still hold with the new
 * places (a range like 7.5 to 10 needs a decimal place, as on the create form). Only while it's still not started.
 */
export const setScoringPlaces = traced("setScoringPlaces", async function setScoringPlaces(
  activityId: string,
  decimals: number | null,
  resultDecimals: number,
  // An event's by criteria: how its totals show (as a percentage, or scaled to 10).
  display: CriteriaDisplay | null = null,
): Promise<ActionResult> {
  if (!(await manage(activityId))) return NOT_FOUND;
  const activity = await getActivity(activityId);
  if (!activity) return NOT_FOUND;
  if (!editable(activity, "rules")) return err("Judging has started, so the decimal places can’t change.");
  if (!Number.isInteger(resultDecimals) || resultDecimals < 0 || resultDecimals > 4) return err("Decimal places shown in results must be a whole number from 0 to 4.");
  const update: Record<string, number | string> = { result_decimals: resultDecimals };
  const totals = activity.kind === "event" && activity.scoringMode === "criteria" && (display === "percent" || display === "ten") ? display : null;
  if (totals) update.criteria_display = totals;
  if (activity.kind === "event" && decimals !== null) {
    const checked = checkScoring(
      {
        mode: activity.scoringMode,
        min: String(activity.min),
        max: String(activity.max),
        decimals,
        criteria: activity.criteria,
        display: totals ?? activity.criteriaDisplay,
      },
      newCriterionId,
      { maxDecimals: 3 },
    );
    if ("error" in checked) return err(checked.error);
    update.decimals = decimals;
  }
  const { error, count } = await db()
    .from("activities")
    .update(update, { count: "exact" })
    .eq("id", activityId)
    .eq("session_state", "draft")
    .is("session_started_at", null);
  if (error) return /result_decimals/.test(error.message) ? needsMigration(PHOTOS_AND_PLACES_HINT) : dbErr(error);
  if (!count) return err("Judging has started, so the decimal places can’t change.");
  changed();
  return ok(totals ? "Scoring saved." : "Decimal places saved.");
});

/**
 * A pageant sub-activity's (or part's) decimal places and, by criteria, how its totals show, from Settings: as on the
 * Segments tab, and only until its segment starts, so no one has scored by them yet.
 */
export const setRoundScoring = traced("setRoundScoring", async function setRoundScoring(
  activityId: string,
  roundId: string,
  decimals: number,
  display: CriteriaDisplay | null,
): Promise<ActionResult> {
  const found = await managedPageant(activityId);
  if (!found) return PAGEANT_NOT_FOUND;
  const { board } = found;
  const round = board.rounds.find((r) => r.id === roundId);
  if (!round) return err("Sub-activity not found.");
  if (!editable(board.activity, "program", round.segment)) return err(`${segmentLabel(round.segment)} has started, so its scoring is final.`);
  const criteria = round.scoringMode === "criteria";
  const totals = criteria && (display === "percent" || display === "ten") ? display : round.criteriaDisplay;
  const checked = checkScoring(
    { mode: round.scoringMode, min: String(round.min), max: String(round.max), decimals, criteria: round.criteria, display: totals },
    newCriterionId,
  );
  if ("error" in checked) return err(checked.error);
  const { error } = await db()
    .from("rounds")
    .update({ decimals, ...(criteria ? { criteria_display: totals } : {}) })
    .eq("id", roundId)
    .eq("activity_id", activityId);
  if (error) return dbErr(error);
  changed();
  return ok("Scoring saved.");
});

/** Where judges seeing the ranking, the privacy screen and judges' calls for help need migration 032. */
const OPTIONS_HINT = "This needs a database update. Run supabase/migrations/032_assistance_ranking_privacy.sql in the Supabase SQL editor.";
/** Where judges scoring at their own pace needs migration 034. */
const OWN_PACE_HINT = "This needs a database update. Run supabase/migrations/034_independent_scoring.sql in the Supabase SQL editor.";
/** Where correction reasons from a list and entry details need migration 033. */
const REASONS_HINT = "This needs a database update. Run supabase/migrations/033_entry_details_and_reasons.sql in the Supabase SQL editor.";

/**
 * An activity's options for judges' screens, changed straight away:
 * - judgesSeeRanking: in the deliberation, judges see each entry's rank and average (an event without live scoring),
 *   until the session ends;
 * - privacyScreen: judges' phones and tablets hide the screen when tilted off axis while judging, until it's archived;
 * - independentScoring: judges score at their own pace, in any order (an event without live scoring), until the
 *   session starts.
 */
export const setActivityOption = traced("setActivityOption", async function setActivityOption(
  activityId: string,
  option: "judgesSeeRanking" | "privacyScreen" | "independentScoring",
  on: boolean,
): Promise<ActionResult> {
  const columns = {
    judgesSeeRanking: "judges_see_ranking",
    privacyScreen: "privacy_screen",
    independentScoring: "independent_scoring",
  } as const;
  if (typeof on !== "boolean" || !Object.hasOwn(columns, option)) return err("Choose on or off.");
  const managed = await manageActivity(activityId);
  if (!managed) return NOT_FOUND;
  const { activity } = managed;
  if (option !== "privacyScreen") {
    // A pageant's sub-activities can deliberate too: its judges can see the standings of the one being deliberated.
    const pageantRanking = option === "judgesSeeRanking" && activity.kind === "pageant";
    if (!pageantRanking && (activity.kind !== "event" || activity.liveScoring)) return err("Only an event without live scoring has corrections and a deliberation.");
    if (!editable(activity, "judgeOptions")) return err("Judging has ended, so this can’t change.");
    // How judges move through the entries is set before judging starts.
    if (option === "independentScoring" && !editable(activity, "rules")) return err("Judging has started, so this can’t change.");
  }
  const column = columns[option];
  const { error } = await db().from("activities").update({ [column]: on }).eq("id", activityId);
  const hint = option === "independentScoring" ? OWN_PACE_HINT : OPTIONS_HINT;
  if (error) return new RegExp(column).test(error.message) ? needsMigration(hint) : dbErr(error);
  // In parts, its parts follow it (see roundAtOwnPace): at their own pace each judge picks the part, so none goes
  // entry by entry (see checkEventParts), and turned off again it's judged part by part.
  if (option === "independentScoring" && (await getRounds(activityId)).length) {
    const parts = await db().from("rounds").update(on ? { independent_scoring: true, candidate_order: false } : { independent_scoring: false }).eq("activity_id", activityId);
    if (parts.error) return /independent_scoring|candidate_order/.test(parts.error.message) ? needsMigration(ROUND_OWN_PACE_HINT) : dbErr(parts.error);
  }
  changed();
  if (option === "judgesSeeRanking") return ok(on ? "Judges see the ranking while they deliberate." : "Judges see only their own scores while they deliberate.");
  if (option === "independentScoring") return ok(on ? "Judges score at their own pace." : "Judges score the entry on screen.");
  return ok(on ? "The privacy screen is on." : "The privacy screen is off.");
});

/**
 * Judges' calls for help in this admin's activities, for the alert on every page of the panel (see AssistanceAlerts):
 * the calls still waiting, and (with `withIds`) which activities to listen to for new ones. Null calls: before migration
 * 032, when judges can't call.
 */
export const assistanceAlerts = traced("assistanceAlerts", async function assistanceAlerts(
  withIds: boolean,
): Promise<{ requests: AssistanceRequest[] | null; devices: WaitingDevice[] | null; activityIds: string[] | null }> {
  const session = await requireAdmin();
  const [requests, devices, activityIds] = await Promise.all([
    getOpenAssistance(session),
    getWaitingDevices(session),
    withIds ? getAlertActivityIds(session) : null,
  ]);
  return { requests, devices, activityIds };
});

/** "On my way": the organizer answers a judge's call. Their screen says so, and the call leaves every alert. */
export const answerAssistance = traced("answerAssistance", async function answerAssistance(requestId: string): Promise<ActionResult> {
  if (!isUuid(requestId)) return err("That call wasn’t found.");
  const { data } = await db().from("assistance_requests").select("activity_id").eq("id", requestId).maybeSingle();
  const activityId = (data as { activity_id: string } | null)?.activity_id;
  if (!activityId || !(await manage(activityId, { archived: true }))) return err("That call wasn’t found.");
  // Still open: a call the judge has cancelled stays cancelled, not answered as well.
  const { error } = await db()
    .from("assistance_requests")
    .update({ answered_at: new Date().toISOString() })
    .eq("id", requestId)
    .is("answered_at", null)
    .is("cancelled_at", null);
  if (error) return dbErr(error);
  changed();
  return ok();
});

/**
 * Names and designations printed as signature lines on this activity's results PDFs: its Board of Tabulators and
 * whoever else signs them. Each activity has its own; they can change until it's archived.
 */
export const saveSignatories = traced("saveSignatories", async function saveSignatories(activityId: string, signatories: Signatory[]): Promise<ActionResult> {
  if (!(await manage(activityId))) return NOT_FOUND;
  const activity = await getActivity(activityId);
  if (!activity) return NOT_FOUND;
  if (activity.archivedAt) return err("This activity is archived, so its signatories can’t change.");
  const clean = cleanSignatories(signatories);
  if ("error" in clean) return err(clean.error);
  const { error } = await db().from("activities").update({ signatories: clean }).eq("id", activityId);
  if (error) return /signatories/.test(error.message) ? needsMigration("Signatories for each activity need a database update. Run supabase/migrations/027_activity_signatories.sql.") : dbErr(error);
  changed();
  return ok(clean.length ? `Saved. ${clean.length} ${clean.length === 1 ? "signatory prints" : "signatories print"} on the results PDF.` : "Saved. No signatories will print.");
});

/**
 * A criteria event's guides for judges, one per criterion (fields guide-<criterion id>). The scoring itself is fixed
 * once the activity exists; the guides can change until judging starts, so every entry is judged against the same ones.
 */
export const updateCriterionGuides = traced("updateCriterionGuides", async function updateCriterionGuides(activityId: string, _prev: FormResult, formData: FormData): Promise<FormResult> {
  if (!(await manage(activityId))) return NOT_FOUND;
  const activity = await getActivity(activityId);
  if (!activity || activity.kind !== "event" || activity.scoringMode !== "criteria") return err("This activity isn’t scored by criteria.");
  if (!editable(activity, "guides")) return err("The guides can’t change once judging has started.");
  // A blank guide is left out of the stored criteria (JSON drops undefined).
  const criteria = activity.criteria.map((c) => ({ ...c, guide: cleanGuide(formData.get(`guide-${c.id}`)) || undefined }));
  const { error } = await db().from("activities").update({ criteria }).eq("id", activityId);
  if (error) return dbErr(error);
  changed();
  return ok(criteria.some((c) => c.guide) ? "Guides saved. Judges see each one while they score its criterion." : "Guides saved.");
});

/**
 * A score correction from a judge alone on their panel, who has no other judge to agree with them: the organizer
 * approves it (changing the score) or turns it down. Corrections other judges vote on are theirs alone to decide.
 */
export const decideCorrection = traced("decideCorrection", async function decideCorrection(activityId: string, correctionId: string, approve: boolean): Promise<ActionResult> {
  if (typeof approve !== "boolean") return err("Approve or turn down the correction.");
  if (!(await manage(activityId))) return NOT_FOUND;
  if (!isUuid(correctionId)) return err("That correction no longer exists.");
  const [board, corrections] = await Promise.all([getBoard(activityId), getCorrections(activityId)]);
  const correction = corrections?.find((c) => c.id === correctionId);
  if (!board || !correction) return err("That correction no longer exists.");
  if (correction.status !== "open") return err("That correction has already been settled.");
  if (correctionVoters(board, correction).length > 0) return err("The other judges decide this correction, not the organizer.");
  try {
    await settleCorrection(board, correction, { outcome: approve ? "approved" : "rejected", by: "organizer" });
  } catch (e) {
    log("error", "correction_not_settled", { error: messageOf(e) });
    return err("The correction didn’t go through. Try again.");
  }
  changed();
  return ok(approve ? "Correction approved. The score has changed." : "Correction turned down. The score stays as it was.");
});

export const setShowRank = traced("setShowRank", async function setShowRank(activityId: string, show: boolean): Promise<ActionResult> {
  if (typeof show !== "boolean") return err("Choose whether ranks show.");
  if (!(await manage(activityId))) return NOT_FOUND;
  const { error } = await db().from("activities").update({ show_rank: show }).eq("id", activityId);
  if (error) return dbErr(error);
  changed();
  return ok(show ? "Rankings are showing on the live results page." : "Rankings are hidden on the live results page.");
});

/**
 * Hand one of the super admin's own activities to an organizer. From then on it is private to them: the
 * super admin can no longer open it, so this goes back to the activity list.
 */
export const setActivityOwner = traced("setActivityOwner", async function setActivityOwner(activityId: string, ownerId: string, password: string): Promise<ActionResult> {
  const session = await requireSuperAdmin();
  if (!(await manage(activityId))) return NOT_FOUND;
  if (!isUuid(ownerId)) return err("Choose an organizer from the list.");
  const { data: organizer } = await db().from("admins").select("id").eq("id", ownerId).maybeSingle();
  if (!organizer) return err("That organizer account no longer exists.");
  // It can't be taken back: the password again.
  const refused = await confirmPassword(session, password);
  if (refused) return refused;
  const { error } = await db().from("activities").update({ owner_id: ownerId }).eq("id", activityId).is("owner_id", null);
  if (error) return dbErr(error);
  changed();
  redirect("/admin");
});

// Judging session ------------------------------------------------------------------

/** Where a deliberated session's sign-off needs migration 026. */
const SIGNOFF_HINT = "Signing the results needs a database update. Run supabase/migrations/026_tie_breaks_and_organizer_signoff.sql.";

/**
 * Start (draft or ended → live), deliberate (live → deliberation, or ended → deliberation again) or end (live or
 * deliberation → ended) judging. Starting locks the judges and the running order; judges' screens open as soon as it is
 * live. An event without live scoring deliberates once every entry is scored, and ends only once every tie in its
 * ranking is broken, every judge has signed, and the organizer signs the results (`signature`: drawn, or null for
 * "(Sgd.)"): then its results show.
 */
export const setSessionState = traced("setSessionState", async function setSessionState(
  activityId: string,
  state: "live" | "deliberation" | "ended",
  password: string = "",
  signature?: string | null,
): Promise<ActionResult> {
  // An action can be called with anything, not just what the desk sends: only these three. Above all never "draft", which
  // would reopen the judges, running order and program of a session with scores in it (only Reset scores, on a test
  // site, starts a session over, and only once its scores are gone; the database holds to that too).
  if (state !== "live" && state !== "deliberation" && state !== "ended") return err("That isn’t a change the session can make.");
  const session = await manage(activityId);
  if (!session) return NOT_FOUND;
  if (state === "deliberation") {
    // An ended deliberation deliberates again; otherwise the deliberation starts.
    if ((await sessionOf(activityId)).state === "ended") return redeliberate(activityId, session, password);
    return beginDeliberation(activityId);
  }
  // Ending judging is final for the judges, so it takes the signed-in admin's password.
  if (state === "ended") {
    const refused = await confirmPassword(session, password);
    if (refused) return refused;
  }
  const now = await getActivity(activityId);
  if (!now) return NOT_FOUND;
  const current = { state: now.sessionState, startedAt: now.sessionStartedAt };
  // An ended session stays ended: nothing reopens it (a signed-off one is deliberated again; scores can be reset).
  if (state === "live" && current.state === "ended") return err("Judging has ended, so it can’t be reopened.");
  // Which move this is, and whether it exists from where the session stands (see SESSION_MOVES in lifecycle.ts).
  const move = state === "ended" ? "end" : "start";
  // Started already (a second click, or a request sent again): nothing to do, and it says so as the first did.
  if (move === "start" && current.state === "live") return ok("The session has started. Show the first entry when you’re ready.");
  if (!canMove(now, move)) {
    if (now.archivedAt) return err("An archived activity can’t be changed.");
    if (move === "end") return err("The session isn’t running.");
    if (current.state === "deliberation") return err("The judges are deliberating. The session ends once they’ve all signed.");
    return err("That isn’t a change the session can make now.");
  }
  if (move === "start") {
    const [judges, entries] = await Promise.all([
      db().from("judges").select("id", { count: "exact", head: true }).eq("activity_id", activityId),
      db().from("entries").select("id", { count: "exact", head: true }).eq("activity_id", activityId),
    ]);
    if (!judges.count) return err("Add at least one judge before starting the session.");
    if (!entries.count) return err("Add at least one entry before starting the session.");
    const board = await getBoard(activityId);
    // A pageant starts with its preliminary: only that board needs to be ready (pageant proper's can change until it starts).
    if (board?.activity.kind === "pageant") {
      const gap = panelGap(board.judges.map((j) => j.panel), "preliminary") ?? chairGap(board.judges, "preliminary");
      if (gap) return err(gap);
    }
    // Without live scoring the chair moves between entries and starts the deliberation from their screen.
    if (board?.activity.kind === "event" && !board.activity.liveScoring && !board.judges.some((j) => j.isChair)) {
      return err("Choose the chair of the board of judges on the Judges tab first.");
    }
    // Parts with their own judges: each part has someone to judge it.
    const nobody = board && partGap(board);
    if (nobody) return err(nobody);
    // Every judge whose screen opens is signed in first: a pageant's preliminary board, or an event's every judge.
    const notIn = board && signInGap(board.judges, await listActivityDevices(activityId), board.activity.kind === "pageant" ? "preliminary" : "session");
    if (notIn) return err(notIn);
  }
  // Without live scoring, a fully scored session ends through the deliberation, once every judge has signed.
  let signedOff = false;
  // When this request signed the results: if the session changed meanwhile, only this signature is taken back, never
  // one another desk wrote as it ended the session.
  let signedAt: string | null = null;
  if (state === "ended") {
    const board = await getBoard(activityId);
    // A pageant ends with pageant proper: the preliminary ends on its own first (see moveSegment).
    if (board?.activity.kind === "pageant" && current.state === "live" && segmentPhase(board.activity, "proper") !== "live") {
      return err("Pageant proper hasn’t started. End the preliminary and start pageant proper first.");
    }
    // Its deliberated sub-activities are signed off first: their judges sign while the session runs.
    const unsigned = board?.activity.kind === "pageant" ? awaitingSignoff(board, programOrder(board.rounds).filter((r) => r.segment === "proper")) : [];
    if (board && unsigned.length && current.state === "live") {
      const gap = roundDeliberationGap(board, unsigned[0]);
      return err(`Sign off the deliberation of ${roundLabel(board.rounds, unsigned[0])} first.${gap && !/deliberating/.test(gap) ? ` ${gap}` : ""}`);
    }
    if (board && !board.activity.liveScoring && current.state === "live" && scoreProgress(combinedBoard(board)).complete) {
      return err("Every entry is scored, so the judges deliberate first. Start the deliberation.");
    }
    if (board && current.state === "deliberation") {
      const signatures = await getSignatures(activityId);
      const waiting = unsignedJudges(board.judges, signatures ?? []);
      if (waiting.length) return err(`${listNames(waiting)} ${waiting.length === 1 ? "hasn’t" : "haven’t"} signed yet.`);
      const ranked = combinedBoard(board);
      const ranking = rankEntries(ranked.entries, ranked.judges, ranked.scores, ranked.activity, eventDeductions(ranked));
      if (unbrokenTies(ranking, ranked.tieBreaks ?? []).length) return err("A tie in the ranking isn’t broken yet. The chair breaks it on their screen.");
      const awardTie = board.activity.specialAwards.length ? awardTies(await withBreakdowns(board))[0] : undefined;
      if (awardTie) return err(`A tie in ${awardTie.award} isn’t broken yet. A judge corrects a score to break it.`);
      // The organizer signs the results as they end the session: drawn, or "(Sgd.)".
      if (signature === undefined) return err("Sign the results to end the session.");
      const drawn = signature === null ? null : cleanSignature(signature);
      if (signature !== null && !drawn) return err("Draw your signature in the box, then end the session.");
      signedAt = new Date().toISOString();
      const { error: signing } = await db()
        .from("activity_signoffs")
        .upsert(
          { activity_id: activityId, signed_by: session.kind === "organizer" ? session.admin.name : "Super admin", method: drawn ? "drawn" : "checked", drawing: drawn, signed_at: signedAt },
          { onConflict: "activity_id" },
        );
      if (signing) return signing.code === "42P01" || signing.code === "PGRST205" ? needsMigration(SIGNOFF_HINT) : dbErr(signing);
      signedOff = true;
    }
  }

  const update: Record<string, string | null> = { session_state: state };
  // When judging first started: kept through a reset of the scores, so the panel of judges stays locked (judgesLocked).
  if (state === "live" && current.state === "draft" && !current.startedAt) update.session_started_at = new Date().toISOString();
  // When it ended, for the live results ("Ended" with the time).
  update.session_ended_at = state === "ended" ? new Date().toISOString() : null;
  // Signed off: the audience sees the results from now on.
  if (signedOff) update.signed_off_at = update.session_ended_at;
  // An event judged in parts starts on its parts: entry by entry, all of them at once (each judge goes through them for
  // the entry shown); part by part, the first.
  if (state === "live" && now.kind === "event") {
    const rounds = await getRounds(activityId);
    const container = rounds.find((r) => r.parentId === null);
    const first = container && rounds.filter((r) => r.parentId === container.id).sort((a, b) => a.position - b.position)[0];
    if (container && first) update.current_round_id = container.candidateOrder ? container.id : first.id;
  }
  // Only from the state this was decided on: if someone else changed the session meanwhile (the chair started the
  // deliberation, another tab ended it), nothing changes and the organizer sees where it stands now.
  const write = () => db().from("activities").update(update, { count: "exact" }).eq("id", activityId).eq("session_state", current.state);
  let { error, count } = await write();
  // Before migration 020 there's no end time to keep: the session changes all the same.
  if (error && /session_ended_at/.test(error.message)) {
    delete update.session_ended_at;
    ({ error, count } = await write());
  }
  if (error || !count) {
    // Not ended after all: the organizer's signature waits for the next try. Only the one this request wrote.
    if (signedOff && signedAt) await db().from("activity_signoffs").delete().eq("activity_id", activityId).eq("signed_at", signedAt);
    if (!error) {
      changed();
      return err("The session changed meanwhile, so nothing was changed. Check where it stands now.");
    }
    if (error.code === "55000") return err(error.message);
    return /session_/.test(error.message) ? needsMigration(SESSION_HINT) : dbErr(error);
  }
  changed();
  if (state === "ended") return ok(signedOff ? "The session has ended, signed by every judge and by you. The results are out." : "The session has ended. Judges can no longer submit scores.");
  return ok("The session has started. Show the first entry when you’re ready.");
});

/**
 * Move a live pageant between its segments (see SegmentMove in lifecycle.ts): end the preliminary, once every score in
 * it is in (with the password: its judges' part is over); reopen it, until pageant proper starts; or start pageant
 * proper, once its own board of judges is ready. Judges' screens wait for the next sub-activity either way.
 */
export const moveSegment = traced("moveSegment", async function moveSegment(activityId: string, move: SegmentMove, password: string = ""): Promise<ActionResult> {
  if (!["endPreliminary", "reopenPreliminary", "startProper", "pause", "resume"].includes(move)) return err("That isn’t a change the pageant can make.");
  const found = await managedPageant(activityId);
  if (!found) return PAGEANT_NOT_FOUND;
  const { session, board } = found;
  const { activity } = board;
  // Ending the preliminary, and pausing or resuming the pageant, take the organizer's password.
  if (move === "endPreliminary" || move === "pause" || move === "resume") {
    const refused = await confirmPassword(session, password);
    if (refused) return refused;
  }
  const DONE: Record<SegmentMove, string> = {
    endPreliminary: "The preliminary has ended, and its judges are done. Start pageant proper when you’re ready.",
    reopenPreliminary: "The preliminary is open again. Choose a sub-activity to judge.",
    startProper: "Pageant proper has started. Choose its first sub-activity when you’re ready.",
    pause: "The pageant is paused, and every judge’s device is signed out. You can sign out; resume it when you’re back to start pageant proper.",
    resume: "The pageant has resumed. Pair pageant proper’s judges, then start it.",
  };
  if (!canMoveSegment(activity, move)) {
    // Done already (a second click, or a request sent again): it says so as the first did.
    if (move === "endPreliminary" && segmentPhase(activity, "preliminary") === "ended") return ok(DONE.endPreliminary);
    if (move === "startProper" && segmentPhase(activity, "proper") === "live") return ok(DONE.startProper);
    if (move === "reopenPreliminary" && segmentPhase(activity, "preliminary") === "live") return ok(DONE.reopenPreliminary);
    if (move === "pause" && pausedPageant(activity)) return ok(DONE.pause);
    if (move === "resume" && !activity.pausedAt && segmentPhase(activity, "proper") === "setup" && segmentPhase(activity, "preliminary") === "ended") return ok(DONE.resume);
    if (activity.sessionState !== "live") return err("The session isn’t running.");
    if (pausedPageant(activity)) return err("The pageant is paused. Resume it first.");
    if (move === "pause" || move === "resume") return err("A pageant can be paused only between the preliminary and pageant proper.");
    return err(move === "reopenPreliminary" ? "Pageant proper has started, so the preliminary can’t be reopened." : "End the preliminary first.");
  }
  if (move === "pause" || move === "resume") return pauseOrResume(activity, move === "pause", DONE[move]);
  const now = new Date().toISOString();
  // Whatever was on judges' screens goes: the next sub-activity is chosen from the program.
  const cleared = { current_round_id: null, current_entry_id: null, led_entry_id: null, scoring_closes_at: null };
  let update: Record<string, string | null>;
  if (move === "endPreliminary") {
    const gap = preliminaryEndGap(board);
    if (gap) return err(gap);
    update = { ...cleared, preliminary_ended_at: now };
  } else if (move === "reopenPreliminary") {
    update = { ...cleared, preliminary_ended_at: null };
  } else {
    const gap =
      panelGap(board.judges.map((j) => j.panel), "proper") ?? chairGap(board.judges, "proper") ?? signInGap(board.judges, await listActivityDevices(activityId), "proper");
    if (gap) return err(gap);
    update = { ...cleared, proper_started_at: now };
  }
  // Only from where the pageant stood when this was decided: not after another desk has moved it on.
  const write = db().from("activities").update(update, { count: "exact" }).eq("id", activityId).eq("session_state", "live").is("proper_started_at", null);
  const { error, count } = await (activity.preliminaryEndedAt ? write.eq("preliminary_ended_at", activity.preliminaryEndedAt) : write.is("preliminary_ended_at", null));
  if (error) return /preliminary_ended_at|proper_started_at/.test(error.message) ? needsMigration(SEGMENTS_HINT) : dbErr(error);
  changed(activity.publicId);
  if (!count) return err("The pageant moved on meanwhile, so nothing was changed. Check where it stands now.");
  return ok(DONE[move]);
});

/**
 * Start the deliberation of a pageant sub-activity (or part) whose results come after one, once every judge on its
 * panel has scored every candidate in it (see roundDeliberationGap). Judges' screens go to its review: it's on them
 * until it's signed off, with no candidate shown.
 */
export const startRoundDeliberation = traced("startRoundDeliberation", async function startRoundDeliberation(activityId: string, roundId: string): Promise<ActionResult> {
  const found = await managedPageant(activityId);
  if (!found) return PAGEANT_NOT_FOUND;
  const { board } = found;
  const round = board.rounds.find((r) => r.id === roundId);
  if (!round) return err("Sub-activity not found.");
  if (board.activity.sessionState !== "live") return err("Judging isn’t running.");
  const closed = segmentClosed(board.activity, round);
  if (closed) return err(closed);
  // Started already (a second click): done all the same.
  if (round.deliberationStartedAt && !round.signedOffAt) return ok(`The judges are deliberating ${roundLabel(board.rounds, round)}.`);
  const gap = roundDeliberationGap(board, round);
  if (gap) return err(gap);
  const { error, count } = await db()
    .from("rounds")
    .update({ deliberation_started_at: new Date().toISOString() }, { count: "exact" })
    .eq("id", round.id)
    .is("deliberation_started_at", null);
  if (error) return /deliberation_started_at/.test(error.message) ? needsMigration(SEGMENTS_HINT) : dbErr(error);
  if (count) {
    await db()
      .from("activities")
      .update({ current_round_id: round.id, current_entry_id: null, led_entry_id: null, scoring_closes_at: null })
      .eq("id", activityId)
      .eq("session_state", "live");
  }
  changed(board.activity.publicId);
  return ok(`The judges are deliberating ${roundLabel(board.rounds, round)}. Each one reviews their scores, then signs.`);
});

/**
 * The organizer signs off a sub-activity's (or part's) deliberation once every judge on its panel has signed: drawn,
 * or null for "(Sgd.)", with their password. Its scores go out on the live results and the LED wall.
 */
export const signOffRound = traced("signOffRound", async function signOffRound(
  activityId: string,
  roundId: string,
  signature: string | null,
  password: string,
): Promise<ActionResult> {
  const found = await managedPageant(activityId);
  if (!found) return PAGEANT_NOT_FOUND;
  const { session, board } = found;
  // It sends scores out to the audience, with the organizer's signature: their password, as ending a session asks.
  const refused = await confirmPassword(session, password);
  if (refused) return refused;
  const round = board.rounds.find((r) => r.id === roundId);
  if (!round) return err("Sub-activity not found.");
  const name = roundLabel(board.rounds, round);
  if (round.signedOffAt) return ok(`${name} is signed off. Its scores are out.`);
  if (!round.deliberationStartedAt) return err(`Start the deliberation of ${name} first.`);
  const signed = await getRoundSignatures(round.id);
  if (!signed) return needsMigration(SEGMENTS_HINT);
  const waiting = unsignedJudges(judgesFor(board, round), signed.signatures);
  if (waiting.length) return err(`${listNames(waiting)} ${waiting.length === 1 ? "hasn’t" : "haven’t"} signed yet.`);
  const drawn = signature === null ? null : cleanSignature(signature);
  if (signature !== null && !drawn) return err("Draw your signature in the box, then sign.");
  const { error } = await db()
    .from("round_signoffs")
    .insert({ round_id: round.id, activity_id: activityId, signed_by: session.kind === "organizer" ? session.admin.name : "Super admin", method: drawn ? "drawn" : "checked", drawing: drawn });
  if (error && error.code !== "23505") return dbErr(error);
  changed(board.activity.publicId);
  return ok(`${name} is signed off. Its scores are on the live results and the LED wall now.`);
});

/**
 * Deliberating again once a deliberated session has ended. It takes the admin's password, as ending did, because it
 * reopens the official record: the judges' signatures and the organizer's are cleared, and the results come off the
 * live results page until every judge has signed again and the organizer has. The judges' screens go back to their
 * scores; a judge whose device was signed out signs in again with their code, and the organizer approves it.
 */
async function redeliberate(activityId: string, session: AdminSession, password: string): Promise<ActionResult> {
  const refused = await confirmPassword(session, password);
  if (refused) return refused;
  const board = await getBoard(activityId);
  if (!board) return NOT_FOUND;
  const { activity } = board;
  if (activity.archivedAt) return err("An archived activity can’t be changed.");
  if (!canMove(activity, "redeliberate")) return err("Only a session the judges signed in a deliberation can be deliberated again.");
  const { error, count } = await db()
    .from("activities")
    .update({ session_state: "deliberation", signed_off_at: null, session_ended_at: null }, { count: "exact" })
    .eq("id", activityId)
    .eq("session_state", "ended");
  if (error) return dbErr(error);
  // Changed meanwhile (a second click, another desk): the signatures judges have given since stay.
  if (!count) {
    changed(activity.publicId);
    return err("The session changed meanwhile, so nothing was changed. Check where it stands now.");
  }
  // Everyone signs again: the judges, once they've reviewed, then the organizer.
  await db().from("judge_signatures").delete().eq("activity_id", activityId);
  await db().from("activity_signoffs").delete().eq("activity_id", activityId);
  changed(activity.publicId);
  return ok("The judges are deliberating again. Each one reviews their scores and signs, then you sign to end the session.");
}

/**
 * Show judges the entry to score next, or null to have them wait. Only while the session is live. The organizer does
 * this after every entry, so it's three trips to the database: the activity (with the admin's session), the entry (and
 * a pageant's program) together, then the change.
 */
export const setCurrentEntry = traced("setCurrentEntry", async function setCurrentEntry(activityId: string, entryId: string | null): Promise<ActionResult> {
  const managed = await manageActivity(activityId);
  if (!managed) return NOT_FOUND;
  const { activity } = managed;
  if (activity.sessionState !== "live") return err("Start the session first.");
  if (entryId !== null && !isUuid(entryId)) return err("Entry not found.");
  // A pageant shows only candidates in the sub-activity being judged, and starts its timer; an event with a timer starts its own.
  const [entry, board] = await Promise.all([
    // "*" so this works on databases without migration 043's withdrawn_at.
    entryId === null ? null : db().from("entries").select("*").eq("id", entryId).eq("activity_id", activityId).maybeSingle(),
    // An event judged in parts has a part (or its container) on screen from the start (see event-parts.ts).
    activity.kind === "pageant" || activity.currentRoundId !== null || eventTimer(activity) ? getBoard(activityId) : null,
  ]);
  if (entryId !== null && !entry?.data) return err("That entry isn’t part of this activity.");
  const shown = entry?.data as { name: string; withdrawn_at?: string | null } | undefined;
  if (shown?.withdrawn_at) return err(`${shown.name} has withdrawn, so they can’t be judged.`);
  const show = board ? showColumns(board, entryId, Date.now()) : { columns: showEntryColumns(entryId) };
  if ("error" in show) return err(show.error);
  // Only while it's still live: a click from a desk that hasn't caught up mustn't move a session that has moved on. A
  // pageant's, only over what it was decided on: not after the chair or another desk has moved judges on meanwhile.
  const write = db().from("activities").update(show.columns, { count: "exact" }).eq("id", activityId).eq("session_state", "live");
  // An event's parts: only over the part it was decided on, not one another desk put on screens meanwhile.
  const inParts = board?.activity.kind === "event" && board.activity.currentRoundId !== null;
  const { error, count } = await (board?.activity.kind === "pageant"
    ? asShown(write, board.activity)
    : inParts
      ? write.eq("current_round_id", board.activity.currentRoundId!)
      : write);
  if (error) return /current_entry_id/.test(error.message) ? needsMigration(SESSION_HINT) : dbErr(error);
  changed(activity.publicId);
  if (!count) {
    if (inParts) return err("Judges were moved to another part meanwhile, so nothing changed. Check which part is on their screens.");
    if (board?.activity.kind !== "pageant") return err("The session isn’t live any more. Check where it stands now.");
    // Pressed twice: the first already showed it.
    const now = await getActivity(activityId);
    if (now?.sessionState === "live" && now.currentRoundId === board.activity.currentRoundId && now.currentEntryId === entryId) return ok();
    return err("Judges were moved on meanwhile, so nothing changed. Check who’s on their screens now.");
  }
  return ok();
});

// Judge devices -----------------------------------------------------------------------

/** The judge and activity a device belongs to, if the signed-in admin manages that activity. */
async function managedDevice(deviceId: string): Promise<{ judgeId: string; status: DeviceStatus } | null> {
  if (!isUuid(deviceId)) return null;
  const { data } = await db().from("judge_devices").select("judge_id, status").eq("id", deviceId).maybeSingle();
  const row = data as { judge_id: string; status: DeviceStatus } | null;
  if (!row?.judge_id || !(await manage(await parentActivity("judges", row.judge_id)))) return null;
  return { judgeId: row.judge_id, status: row.status };
}

/** Let this device score for its judge. Every other device of that judge is signed out, so only one can record scores. */
export const approveDevice = traced("approveDevice", async function approveDevice(deviceId: string): Promise<ActionResult> {
  const device = await managedDevice(deviceId);
  if (!device) return err("That device request is gone. The judge may have signed in again.");
  // Only a request still waiting: a stale one on another screen mustn't sign the judge out of the device they're using.
  if (!canApprove(device.status)) {
    return err(device.status === "approved" ? "That device is already approved." : "That request was turned away or replaced. Ask the judge to sign in again.");
  }
  const now = new Date().toISOString();
  const { error } = await db()
    .from("judge_devices")
    .update({ status: "revoked", decided_at: now })
    .eq("judge_id", device.judgeId)
    .neq("id", deviceId)
    .neq("status", "revoked");
  if (error) return dbErr(error);
  const approved = await db().from("judge_devices").update({ status: "approved", decided_at: now }, { count: "exact" }).eq("id", deviceId).eq("status", "pending");
  if (!approved.error && !approved.count) return err("That request changed meanwhile. Check the Judges tab.");
  if (approved.error?.code === "23505") return err("Another device was approved for this judge just now. Check which one is approved.");
  if (approved.error) return dbErr(approved.error);
  await touchJudge(device.judgeId);
  changed();
  return ok("Device approved.");
});

/** Turn a request away, or sign out an approved device. The judge can ask for approval again. */
export const revokeDevice = traced("revokeDevice", async function revokeDevice(deviceId: string): Promise<ActionResult> {
  const device = await managedDevice(deviceId);
  if (!device) return err("That device request is gone.");
  const { error } = await db().from("judge_devices").update({ status: "revoked", decided_at: new Date().toISOString() }).eq("id", deviceId);
  if (error) return dbErr(error);
  await touchJudge(device.judgeId);
  changed();
  return ok();
});

// LED wall ----------------------------------------------------------------------

const MIGRATION_HINT = "The LED wall needs a database update. Run supabase/migrations/004_organizer_accounts.sql in the Supabase SQL editor.";

/**
 * Full screen or green screen overlay, whether scores wait until every judge has scored, whether judges stay
 * anonymous, and the wall's look: font, colour theme and corners.
 */
export const setLedOptions = traced("setLedOptions", async function setLedOptions(
  activityId: string,
  options: {
    fullscreen?: boolean;
    holdScores?: boolean;
    anonymous?: boolean;
    font?: LedFont;
    theme?: LedTheme;
    finish?: LedFinish;
    averageDecimals?: number | null;
    /** A special award to show in place of the entry on air (see awards.ts), or null for the entry. */
    awardId?: string | null;
    /** A pageant's standings to show in place of the candidate on air (see wallStandings), or null for the candidate. */
    standings?: string | null;
  },
): Promise<ActionResult> {
  if (!(await manage(activityId))) return NOT_FOUND;
  const update: Record<string, boolean | string | number | null> = {};
  if (options.standings === null) update.led_standings = null;
  else if (options.standings !== undefined) {
    const board = await getBoard(activityId);
    if (board?.activity.kind !== "pageant" || !standingsChoices(board.rounds).some((c) => c.value === options.standings)) {
      return err("Those standings aren’t this pageant’s. Reload and try again.");
    }
    update.led_standings = options.standings;
  }
  if (options.awardId === null) update.led_award_id = null;
  else if (options.awardId !== undefined) {
    const activity = await getActivity(activityId);
    if (!activity?.specialAwards.some((a) => a.id === options.awardId)) return err("That award isn’t this event’s. Reload and try again.");
    update.led_award_id = options.awardId;
  }
  if (typeof options.fullscreen === "boolean") update.led_fullscreen = options.fullscreen;
  if (typeof options.holdScores === "boolean") update.led_hold_scores = options.holdScores;
  if (typeof options.anonymous === "boolean") update.led_anonymous = options.anonymous;
  // Only the choices the wall knows; anything else is ignored.
  if (options.font !== undefined && toLedFont(options.font) === options.font) update.led_font = options.font;
  if (options.theme !== undefined && toLedTheme(options.theme) === options.theme) update.led_theme = options.theme;
  if (options.finish !== undefined && toLedFinish(options.finish) === options.finish) update.led_finish = options.finish;
  // The wall's average to 0 to 3 places, or null for as the results.
  if (options.averageDecimals === null || [0, 1, 2, 3].includes(options.averageDecimals as number)) update.led_average_decimals = options.averageDecimals ?? null;
  if (Object.keys(update).length === 0) return ok();
  const { error } = await db().from("activities").update(update).eq("id", activityId);
  if (error && /led_(font|theme|shape)/.test(error.message)) {
    return needsMigration("The LED wall’s look needs a database update. Run supabase/migrations/014_led_look.sql in the Supabase SQL editor.");
  }
  if (error && /led_average_decimals|led_award_id/.test(error.message)) {
    return needsMigration("The LED wall’s average places need a database update. Run supabase/migrations/050_parts_awards_no_reopen.sql in the Supabase SQL editor.");
  }
  if (error && /led_standings/.test(error.message)) {
    return needsMigration("Standings on the LED wall need a database update. Run supabase/migrations/054_led_standings.sql in the Supabase SQL editor.");
  }
  if (error && /led_finish/.test(error.message)) {
    return needsMigration("The LED wall’s finish needs a database update. Run supabase/migrations/046_led_finish.sql in the Supabase SQL editor.");
  }
  if (error && /led_anonymous/.test(error.message)) {
    return needsMigration("Anonymous judges on the LED wall need a database update. Run supabase/migrations/010_led_anonymous_judges.sql in the Supabase SQL editor.");
  }
  if (error) return /led_(fullscreen|hold_scores)/.test(error.message) ? needsMigration(MIGRATION_HINT) : dbErr(error);
  changed();
  return ok();
});

/**
 * An event's special awards (see awards.ts): each a name and the criteria it counts, checked against the event's. They
 * change no scores, so they can change until its deliberation starts (see the lock table in lifecycle.ts), or with live
 * scoring until it's archived. The LED wall stops showing one that's gone.
 */
export const setSpecialAwards = traced("setSpecialAwards", async function setSpecialAwards(activityId: string, awards: unknown): Promise<ActionResult> {
  if (!(await manage(activityId))) return NOT_FOUND;
  const [activity, rounds] = await Promise.all([getActivity(activityId), getRounds(activityId)]);
  if (!activity) return NOT_FOUND;
  if (activity.kind !== "event") return err("Only an event has special awards.");
  if (activity.archivedAt) return err("This event is archived, so its awards can’t change.");
  // Their ties are broken in the deliberation, so the judges sign them as they'll stand.
  if (!editable(activity, "awards")) return err("The deliberation has started, so the awards can’t change now.");
  const checked = checkAwards(awards, { activity, rounds }, newCriterionId);
  if (!checked.ok) return err(checked.error);
  const onWall = activity.ledAwardId !== null && checked.awards.some((a) => a.id === activity.ledAwardId);
  const { error } = await db()
    .from("activities")
    .update({ special_awards: checked.awards, ...(onWall ? {} : { led_award_id: null }) })
    .eq("id", activityId)
    .is("archived_at", null);
  if (error) return /special_awards|led_award_id/.test(error.message) ? needsMigration(AWARDS_HINT) : dbErr(error);
  changed(activity.publicId);
  return ok(checked.awards.length ? "Special awards saved." : "No special awards.");
});

const AWARDS_HINT = "Special awards need a database update. Run supabase/migrations/050_parts_awards_no_reopen.sql in the Supabase SQL editor.";

// Judges ----------------------------------------------------------------------

export const addJudge = traced("addJudge", async function addJudge(activityId: string, _prev: FormResult, formData: FormData): Promise<FormResult> {
  if (!(await manage(activityId))) return NOT_FOUND;
  const panel = readPanel(formData.get("panel"));
  if (await panelLocked(activityId, panel)) return JUDGES_LOCKED;
  const judgeName = readJudgeName(formData, "", "the judge");
  if ("error" in judgeName) return err(judgeName.error);

  const { count } = await db().from("judges").select("id", { count: "exact", head: true }).eq("activity_id", activityId);
  if ((count ?? 0) >= MAX_JUDGES) return err(`An activity can have up to ${MAX_JUDGES} judges.`);

  const { data, error } = await db()
    .from("judges")
    .insert({ activity_id: activityId, position: await nextPosition("judges", activityId), ...nameColumns(judgeName), ...(panel === "all" ? {} : { panel }) })
    .select("id")
    .single();
  // The session started in the meantime: the database holds the lock too (migration 039).
  if (error?.code === "55000") return JUDGES_LOCKED;
  if (error && /panel/.test(error.message)) return needsMigration(PANELS_HINT);
  if (error) return missingJudgeColumns(error.message) ? needsMigration(JUDGES_HINT) : dbErr(error);
  const judgeId = (data as { id: string }).id;
  try {
    await assignCodes([judgeId]);
  } catch (e) {
    await db().from("judges").delete().eq("id", judgeId);
    // Why goes to the log; the screen gets words the organizer can act on.
    log("error", "judge_code_not_saved", { error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    return err("The judge couldn’t be added. Try again.");
  }
  // Their photo, chosen as they were added. The judge is added either way: a photo that doesn't go up can be added from
  // their row.
  const photo = await photoFile(formData.get("photo"));
  if (photo === "invalid") {
    changed();
    return ok(`${judgeName.name} added, without the photo: photos must be images under 2 MB.`);
  }
  if (photo) {
    try {
      const path = await uploadPhoto(activityId, judgeId, photo);
      const { error: saving } = await db().from("judges").update({ photo_path: path }).eq("id", judgeId);
      if (saving) removeFiles([path]);
    } catch {
      // Added all the same; the photo goes on from their row.
    }
  }
  changed();
  return ok(`${judgeName.name} added.`);
});

/**
 * A judge's name, at any time until the activity is archived: a misspelt name can be put right after judging starts,
 * and the results print it as fixed. The panel itself stays locked (judgeLocked): no one is added, removed or moved.
 */
export const renameJudge = traced("renameJudge", async function renameJudge(judgeId: string, _prev: FormResult, formData: FormData): Promise<FormResult> {
  const activityId = await parentActivity("judges", judgeId);
  if (!activityId || !(await manage(activityId))) return err("Judge not found.");
  const judgeName = readJudgeName(formData, "", "the judge");
  if ("error" in judgeName) return err(judgeName.error);
  const { error } = await db().from("judges").update(nameColumns(judgeName)).eq("id", judgeId);
  if (error) return missingJudgeColumns(error.message) ? needsMigration(JUDGES_HINT) : dbErr(error);
  changed();
  return ok("Saved.");
});

/** Pageants: which segments a judge judges. Only before the session starts, like the rest of the panel. */
export const setJudgePanel = traced("setJudgePanel", async function setJudgePanel(judgeId: string, panel: JudgePanel): Promise<ActionResult> {
  const activityId = await parentActivity("judges", judgeId);
  if (!activityId || !(await manage(activityId))) return err("Judge not found.");
  if (await panelLocked(activityId)) return JUDGES_LOCKED;
  // A chair stays on their board, which would otherwise be left without one: another judge takes over as its chair first.
  const { data: judge } = await db().from("judges").select("*").eq("id", judgeId).maybeSingle();
  if ((judge as { is_chair?: boolean } | null)?.is_chair) return err("Make another judge this board’s chair first, then move them.");
  const { error } = await db().from("judges").update({ panel: readPanel(panel) }).eq("id", judgeId);
  if (error) return /panel/.test(error.message) ? needsMigration(PANELS_HINT) : dbErr(error);
  changed();
  return ok(panel === "preliminary" ? "Judges the preliminary only." : panel === "proper" ? "Judges pageant proper only." : "Judges both segments.");
});

const PART_JUDGES_HINT = "Parts with their own judges need a database update. Run supabase/migrations/055_part_judges.sql in the Supabase SQL editor.";

/**
 * The parts of an event judged in parts that a judge scores (null: every part), until judging starts. Parts with their
 * own judges (see ownJudges) only come with a deliberation. At least one part; all of them is kept as null.
 */
export const setJudgeParts = traced("setJudgeParts", async function setJudgeParts(judgeId: string, partIds: string[] | null): Promise<ActionResult> {
  if (partIds !== null && (!Array.isArray(partIds) || partIds.some((id) => typeof id !== "string"))) return err("Choose the parts this judge scores.");
  const activityId = await parentActivity("judges", judgeId);
  if (!activityId || !(await manage(activityId))) return err("Judge not found.");
  if (await panelLocked(activityId)) return JUDGES_LOCKED;
  const [activity, rounds] = await Promise.all([getActivity(activityId), getRounds(activityId)]);
  const parts = activity ? eventParts({ activity, rounds }) : [];
  if (!activity || !parts.length) return err("Only an event judged in parts has parts to choose.");
  if (activity.liveScoring) return err("Parts with their own judges come with a deliberation. Turn live scoring off first.");
  if (partIds?.some((id) => !parts.some((p) => p.id === id))) return err("That part isn’t in this event. Reload the page.");
  const chosen = partIds === null ? parts : parts.filter((p) => partIds.includes(p.id));
  if (!chosen.length) return err("A judge scores at least one part.");
  const every = chosen.length === parts.length;
  const { error } = await db().from("judges").update({ part_ids: every ? null : chosen.map((p) => p.id) }).eq("id", judgeId);
  if (error) return /part_ids/.test(error.message) ? needsMigration(PART_JUDGES_HINT) : dbErr(error);
  changed();
  return ok(every ? "Scores every part." : `Scores ${listNames(chosen)}.`);
});

/** Every judge of an event judged in parts scores every part again (see setJudgeParts), until judging starts. */
export const everyJudgeEveryPart = traced("everyJudgeEveryPart", async function everyJudgeEveryPart(activityId: string): Promise<ActionResult> {
  if (!(await manage(activityId))) return NOT_FOUND;
  if (await panelLocked(activityId)) return JUDGES_LOCKED;
  const { error } = await db().from("judges").update({ part_ids: null }).eq("activity_id", activityId).not("part_ids", "is", null);
  if (error) return /part_ids/.test(error.message) ? needsMigration(PART_JUDGES_HINT) : dbErr(error);
  changed();
  return ok("Every judge scores every part.");
});

/**
 * Another judge takes over as chair, until the session starts: from the chair of the same segments (the board of
 * judges, or one of a pageant's separate boards), so each board keeps exactly one. The database hands it over in one
 * step (migration 031); before it, the old chair steps down first, since a board can't have two.
 */
export const setChair = traced("setChair", async function setChair(judgeId: string): Promise<ActionResult> {
  const activityId = await parentActivity("judges", judgeId);
  if (!activityId || !(await manage(activityId))) return err("Judge not found.");
  if (await judgeLocked(activityId, judgeId)) return JUDGES_LOCKED;
  // "*" so this works on databases without migration 013's panel.
  const { data, error } = await db().from("judges").select("*").eq("activity_id", activityId);
  check(error);
  const judges = (data as { id: string; name: string; is_chair?: boolean; panel?: string }[]).map((j) => ({ ...j, panel: j.panel ?? "all" }));
  const judge = judges.find((j) => j.id === judgeId);
  if (!judge) return err("Judge not found.");
  if (judge.is_chair) return ok();
  const chair = judges.find((j) => j.is_chair && j.panel === judge.panel);
  // An event with no chair yet (live scoring has none, and was turned off): the first one is chosen, not handed over.
  // The database's one-chair index refuses a second chosen at the same moment.
  if (!chair && !judges.some((j) => j.is_chair)) {
    const { error: chosen } = await db().from("judges").update({ is_chair: true }).eq("id", judgeId).eq("activity_id", activityId);
    if (chosen) return chosen.code === "23505" ? err("Another judge was just made the chair. Look again.") : dbErr(chosen);
    changed();
    return ok(`${judge.name} is now the chair.`);
  }
  if (!chair) return err("Only a judge on the same segments as a chair can take over as chair. Set them to judge that board’s segments first.");

  const { error: handOver } = await db().rpc("set_judge_chair", { judge: judgeId });
  if (handOver?.code === "55000") return JUDGES_LOCKED;
  if (handOver?.code === "PGRST202") {
    check((await db().from("judges").update({ is_chair: false }).eq("id", chair.id)).error);
    check((await db().from("judges").update({ is_chair: true }).eq("id", judgeId)).error);
  } else {
    check(handOver);
  }
  changed();
  const title = judge.panel === "preliminary" ? "the preliminary chair" : judge.panel === "proper" ? "the pageant proper chair" : "the chair";
  return ok(`${judge.name} is now ${title}.`);
});

/**
 * A photo swap, written only while the photo is still the one read before the upload: two swaps at once (a double tap,
 * two windows) would otherwise each upload a file and leave all but the last in storage, with nothing pointing at it.
 */
function samePhoto<Q extends { eq: (column: string, value: string) => Q; is: (column: string, value: null) => Q }>(query: Q, before: string | null): Q {
  return before ? query.eq("photo_path", before) : query.is("photo_path", null);
}
const PHOTO_CHANGED = err("The photo was changed meanwhile. Try again.");

export const setJudgePhoto = traced("setJudgePhoto", async function setJudgePhoto(judgeId: string, formData: FormData): Promise<ActionResult> {
  const activityId = await parentActivity("judges", judgeId);
  if (!activityId || !(await manage(activityId))) return err("Judge not found.");
  if (await judgeLocked(activityId, judgeId)) return JUDGES_LOCKED;
  const { data: judge } = await db().from("judges").select("photo_path").eq("id", judgeId).maybeSingle();

  const photo = await photoFile(formData.get("photo"));
  if (photo === "invalid") return err("Photos must be images under 2 MB.");

  let path: string | null = null;
  if (photo) path = await uploadPhoto(activityId, judgeId, photo);
  const before = (judge as { photo_path: string | null } | null)?.photo_path ?? null;
  const { error, count } = await samePhoto(db().from("judges").update({ photo_path: path }, { count: "exact" }).eq("id", judgeId), before);
  if (error || !count) {
    removeFiles([path]);
    return error ? dbErr(error) : PHOTO_CHANGED;
  }
  removeFiles([before]);
  changed();
  return ok();
});

export const removeJudge = traced("removeJudge", async function removeJudge(judgeId: string): Promise<ActionResult> {
  const activityId = await parentActivity("judges", judgeId);
  if (!activityId || !(await manage(activityId))) return err("Judge not found.");
  if (await judgeLocked(activityId, judgeId)) return JUDGES_LOCKED;
  // "*" so this works on databases without migration 008's is_chair.
  const { data: judge } = await db().from("judges").select("*").eq("id", judgeId).maybeSingle();
  // Their board would be left without a chair.
  if ((judge as { is_chair?: boolean } | null)?.is_chair) return err("Make another judge the chair first, then remove them.");
  const { error } = await db().from("judges").delete().eq("id", judgeId);
  if (error?.code === "55000") return JUDGES_LOCKED;
  if (error) return dbErr(error);
  removeFiles([(judge as { photo_path: string | null } | null)?.photo_path]);
  changed();
  return ok();
});

// Entries ---------------------------------------------------------------------

export const addEntries = traced("addEntries", async function addEntries(activityId: string, _prev: FormResult, formData: FormData): Promise<FormResult> {
  if (!(await manage(activityId))) return NOT_FOUND;
  const { state } = await sessionOf(activityId);
  if (!editable({ sessionState: state }, "entries")) return ENTRIES_ENDED;
  // The judges are reviewing and signing every entry's scores, and no one can score a new one now (judging doesn't
  // reopen from the deliberation): it would hold the results back for good.
  if (state === "deliberation") return err("The judges are deliberating, so no entries can be added now.");
  // Typed as a list, each entry with a line of details: an event without details yet gets its general field for them.
  const { fields } = await fieldsWithDetails(activityId, formData.get("with_details") === "on");
  const rows = entryLines(formData.get("names"), fields);
  const names = rows.map((e) => e.name);
  if (names.length === 0) return err("Type at least one entry name.");

  const { count } = await db().from("entries").select("id", { count: "exact", head: true }).eq("activity_id", activityId);
  if ((count ?? 0) + names.length > MAX_ENTRIES) return err(`An activity can have up to ${MAX_ENTRIES} entries.`);

  const start = await nextPosition("entries", activityId);
  const { error } = await db()
    .from("entries")
    .insert(rows.map((e, i) => ({ activity_id: activityId, name: e.name, position: start + i, ...(fields.length ? { details: e.details } : {}) })));
  if (error?.code === "55000") return err("The judges are deliberating, so no entries can be added now.");
  if (error) return dbErr(error);
  changed();
  return ok(names.length === 1 ? `${names[0]} added.` : `${names.length} entries added.`);
});

/** Why entries' names or details can't change now that judges have signed (see relabelGap), or null. */
async function relabelGapOf(activityId: string, entryId: string | null): Promise<string | null> {
  const board = await getBoard(activityId);
  if (!board) return null;
  const signatures = board.activity.kind === "event" && board.activity.sessionState === "deliberation" ? ((await getSignatures(activityId))?.length ?? 0) : 0;
  return relabelGap(board, entryId, signatures);
}

export const renameEntry = traced("renameEntry", async function renameEntry(entryId: string, _prev: FormResult, formData: FormData): Promise<FormResult> {
  const activityId = await parentActivity("entries", entryId);
  if (!activityId || !(await manage(activityId))) return err("Entry not found.");
  if (!editable({ sessionState: (await sessionOf(activityId)).state }, "entries")) return ENTRIES_ENDED;
  const signedGap = await relabelGapOf(activityId, entryId);
  if (signedGap) return err(signedGap);
  const name = cleanName(formData.get("name"));
  if (!name) return err("Entries need a name.");
  // Its details too, for the activity's fields (`detail-<field id>`), or the first line of details for one without any
  // (`detail-general`), which gives the activity its general field.
  const { fields, created } = await fieldsWithDetails(activityId, String(formData.get("detail-general") ?? "").trim() !== "");
  const values = created ? [formData.get("detail-general")] : fields.map((f) => formData.get(`detail-${f.id}`));
  const details = fields.length ? { details: detailsFor(fields, values) } : {};
  const { error } = await db().from("entries").update({ name, ...details }).eq("id", entryId);
  if (error) return dbErr(error);
  changed();
  return ok("Saved.");
});

/**
 * An activity's entry fields, from the Entries tab: up to three names, in order (`field-name`, with `field-id` for one
 * that's kept, so its values stay with it). A field left blank goes, and its values are no longer shown. Until judging
 * ends, as the entries themselves.
 */
export const setEntryFields = traced("setEntryFields", async function setEntryFields(activityId: string, _prev: FormResult, formData: FormData): Promise<FormResult> {
  const managed = await manageActivity(activityId);
  if (!managed) return NOT_FOUND;
  if (!editable(managed.activity, "entries")) return ENTRIES_ENDED;
  const signedGap = await relabelGapOf(activityId, null);
  if (signedGap) return err(signedGap);
  const kept = new Set((await entryFieldsOf(activityId)).map((f) => f.id));
  const ids = formData.getAll("field-id").map(String);
  const fields: EntryField[] = formData
    .getAll("field-name")
    .map((v, i) => ({ id: kept.has(ids[i]) ? ids[i] : newCriterionId(), name: String(v).replace(/\s+/g, " ").trim().slice(0, MAX_FIELD_NAME) }))
    .filter((f) => f.name)
    .slice(0, MAX_ENTRY_FIELDS);
  const { error } = await db().from("activities").update({ entry_fields: fields }).eq("id", activityId);
  if (error) return /entry_fields/.test(error.message) ? needsMigration(REASONS_HINT) : dbErr(error);
  changed();
  return ok(fields.length ? "Saved." : "Entries have no details now.");
});

/** An entry's photo for the LED wall, or null to remove it. Allowed at any time, even mid-session. */
export const setEntryPhoto = traced("setEntryPhoto", async function setEntryPhoto(entryId: string, formData: FormData): Promise<ActionResult> {
  const result = await storeEntryPhoto(entryId, formData);
  if (result.ok) changed();
  return result;
});

/**
 * Candidates' photos from the pageant setup, sent a few at a time just after the pageant is created (photoBatches):
 * the pageant is checked once for them all, and they go up together. The form sends `entry` and `photo` in pairs.
 * `missed`: the entries whose photo didn't go up, for the setup to name. Nothing to refresh: the setup goes on to the
 * pageant's page once they're all sent.
 */
export const addCandidatePhotos = traced("addCandidatePhotos", async function addCandidatePhotos(activityId: string, formData: FormData): Promise<ActionResult & { missed?: string[] }> {
  const managed = await manageActivity(activityId);
  if (!managed) return err("Pageant not found.");
  if (!editable(managed.activity, "entries")) return ENTRIES_ENDED;
  const entryIds = formData.getAll("entry").map(String);
  const files = formData.getAll("photo");
  if (!entryIds.length || entryIds.length !== files.length || entryIds.length > PHOTOS_PER_REQUEST || !entryIds.every(isUuid)) {
    return err("Those photos weren’t sent correctly. Add them on the Candidates tab.");
  }

  // Only this pageant's candidates, with the photo each had (none, on a new pageant).
  const { data, error } = await db().from("entries").select("id, photo_path").eq("activity_id", activityId).in("id", entryIds);
  if (error) return /photo_path/.test(error.message) ? needsMigration(PHOTOS_AND_PLACES_HINT) : dbErr(error);
  const before = new Map((data as { id: string; photo_path: string | null }[]).map((e) => [e.id, e.photo_path]));
  const sent = await Promise.allSettled(
    entryIds.map(async (entryId, i) => {
      const photo = await photoFile(files[i]);
      if (!before.has(entryId) || !photo || photo === "invalid") throw new Error("Not a photo for this pageant");
      const path = await uploadPhoto(activityId, entryId, photo);
      const { error } = await db().from("entries").update({ photo_path: path }).eq("id", entryId);
      if (error) {
        removeFiles([path]);
        throw new Error(error.message);
      }
      removeFiles([before.get(entryId)]);
    }),
  );
  return { ok: true, missed: entryIds.filter((_, i) => sent[i].status === "rejected") };
});

async function storeEntryPhoto(entryId: string, formData: FormData): Promise<ActionResult> {
  const activityId = await parentActivity("entries", entryId);
  // The check reads the activity, session state and all.
  const managed = await manageActivity(activityId);
  if (!activityId || !managed) return err("Entry not found.");
  if (!editable(managed.activity, "entries")) return ENTRIES_ENDED;
  const photo = await photoFile(formData.get("photo"));
  if (photo === "invalid") return err("Photos must be images under 2 MB.");

  // "*" so a database without migration 007 gets the update hint below rather than a failed read.
  const { data: entry } = await db().from("entries").select("*").eq("id", entryId).maybeSingle();
  let path: string | null = null;
  if (photo) path = await uploadPhoto(activityId, entryId, photo);
  const before = (entry as { photo_path?: string | null } | null)?.photo_path ?? null;
  const { error, count } = await samePhoto(db().from("entries").update({ photo_path: path }, { count: "exact" }).eq("id", entryId), before);
  if (error || !count) {
    removeFiles([path]);
    if (!error) return PHOTO_CHANGED;
    return /photo_path/.test(error.message) ? needsMigration(PHOTOS_AND_PLACES_HINT) : dbErr(error);
  }
  removeFiles([before]);
  return ok();
}

export const removeEntry = traced("removeEntry", async function removeEntry(entryId: string): Promise<ActionResult> {
  const activityId = await parentActivity("entries", entryId);
  if (!activityId || !(await manage(activityId))) return err("Entry not found.");
  const { state, currentEntryId } = await sessionOf(activityId);
  if (state === "ended") return ENTRIES_ENDED;
  if (state !== "draft") {
    // The judges would be sent back to waiting mid-score, with no word of why.
    if (currentEntryId === entryId) return err("It’s on the judges’ screens now. Show another entry first, then remove it.");
    const { count } = await db().from("scores").select("id", { count: "exact", head: true }).eq("entry_id", entryId);
    if (count) return err("Judges have already scored this entry, so it can’t be removed during the session.");
  }
  const { data: entry } = await db().from("entries").select("*").eq("id", entryId).maybeSingle();
  const { error } = await db().from("entries").delete().eq("id", entryId);
  if (error) return dbErr(error);
  removeFiles([(entry as { photo_path?: string | null } | null)?.photo_path]);
  changed();
  return ok();
});

const WITHDRAWN_HINT = "Withdrawing needs a database update. Run supabase/migrations/043_entry_withdrawn.sql in the Supabase SQL editor.";

/**
 * Mark an entry withdrawn mid-session, with the organizer's reason (see withdrawn.ts): from then on it isn't ranked,
 * waited for or scored, and the scores it had stay on record. Sent again, it changes nothing.
 */
export const withdrawEntry = traced("withdrawEntry", async function withdrawEntry(entryId: string, reason: string): Promise<ActionResult> {
  const activityId = isUuid(entryId) ? await parentActivity("entries", entryId) : null;
  if (!activityId || !(await manage(activityId))) return err("Entry not found.");
  const why = String(reason ?? "").replace(/\s+/g, " ").trim();
  if (!why) return err("Say why, in a few words.");
  if (why.length > MAX_WITHDRAWN_REASON) return err(`Keep the reason to ${MAX_WITHDRAWN_REASON} characters.`);
  const board = await getBoard(activityId);
  const entry = board?.entries.find((e) => e.id === entryId);
  if (!board || !entry) return err("Entry not found.");
  if (entry.withdrawnAt) return ok(`${entry.name} is withdrawn.`);
  const gap = withdrawGap(board, entry);
  if (gap) return err(gap);
  const { error } = await db().from("entries").update({ withdrawn_at: new Date().toISOString(), withdrawn_reason: why }).eq("id", entryId).is("withdrawn_at", null);
  if (error) return /withdrawn/.test(error.message) ? needsMigration(WITHDRAWN_HINT) : dbErr(error);
  changed();
  return ok(`${entry.name} is withdrawn.`);
});

/** Put a withdrawn entry back, while nothing already decided went ahead without it (see reinstateGap). */
export const reinstateEntry = traced("reinstateEntry", async function reinstateEntry(entryId: string): Promise<ActionResult> {
  const activityId = isUuid(entryId) ? await parentActivity("entries", entryId) : null;
  if (!activityId || !(await manage(activityId))) return err("Entry not found.");
  const board = await getBoard(activityId);
  const entry = board?.entries.find((e) => e.id === entryId);
  if (!board || !entry) return err("Entry not found.");
  if (!entry.withdrawnAt) return ok(`${entry.name} is back in.`);
  const gap = reinstateGap(board, entry);
  if (gap) return err(gap);
  const { error } = await db().from("entries").update({ withdrawn_at: null, withdrawn_reason: null }).eq("id", entryId);
  if (error) return /withdrawn/.test(error.message) ? needsMigration(WITHDRAWN_HINT) : dbErr(error);
  changed();
  return ok(`${entry.name} is back in.`);
});

const ORDER_LOCKED = err("The running order is locked once the session has started.");

/**
 * An activity's running order: these entries in this order, any not listed after them. The database checks the session
 * hasn't started and writes the order in one step (migration 030), so a session starting meanwhile waits for it rather
 * than beginning on half a new order. Before 030, each entry's place is written on its own, as before.
 */
async function writeEntryOrder(activityId: string, entryIds: string[]): Promise<ActionResult> {
  const { error } = await db().rpc("set_entry_order", { activity: activityId, entry_ids: entryIds });
  if (error?.code === "55000") return ORDER_LOCKED;
  if (error?.code !== "PGRST202") {
    check(error);
    return ok();
  }
  const { data, error: readError } = await db().from("entries").select("id, position").eq("activity_id", activityId).order("position").order("created_at");
  check(readError);
  const rows = data as { id: string; position: number }[];
  const order = [...entryIds.filter((id) => rows.some((r) => r.id === id)), ...rows.map((r) => r.id).filter((id) => !entryIds.includes(id))];
  // Renumber so positions stay dense even if earlier edits left gaps or duplicates.
  const current = new Map(rows.map((r) => [r.id, r.position]));
  await Promise.all(
    order.map((id, position) =>
      current.get(id) === position
        ? null
        : db()
            .from("entries")
            .update({ position })
            .eq("id", id)
            .then(({ error: e }) => check(e)),
    ),
  );
  return ok();
}

/** An activity's entries, in running order. */
async function runningOrder(activityId: string): Promise<{ id: string; name: string }[]> {
  const { data, error } = await db().from("entries").select("id, name").eq("activity_id", activityId).order("position").order("created_at");
  check(error);
  return data as { id: string; name: string }[];
}

export const moveEntry = traced("moveEntry", async function moveEntry(entryId: string, direction: -1 | 1): Promise<ActionResult> {
  if (direction !== -1 && direction !== 1) return err("Move an entry up or down one place.");
  const activityId = await parentActivity("entries", entryId);
  if (!activityId || !(await manage(activityId))) return err("Entry not found.");
  if (!editable({ sessionState: (await sessionOf(activityId)).state }, "order")) return ORDER_LOCKED;

  const order = (await runningOrder(activityId)).map((e) => e.id);
  const from = order.indexOf(entryId);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= order.length) return ok();
  [order[from], order[to]] = [order[to], order[from]];
  const result = await writeEntryOrder(activityId, order);
  if (result.ok) changed();
  return result;
});

/**
 * An event's running order drawn at random, as many times as the organizer likes until the session starts, which
 * locks it. A pageant's candidates keep their numbers through every cut, so they're only moved by hand.
 */
export const shuffleEntries = traced("shuffleEntries", async function shuffleEntries(activityId: string): Promise<ActionResult> {
  const managed = await manageActivity(activityId);
  if (!managed) return NOT_FOUND;
  if (managed.activity.kind !== "event") return err("A pageant’s candidates are moved by hand.");
  if (!editable(managed.activity, "order")) return ORDER_LOCKED;

  const entries = await runningOrder(activityId);
  if (entries.length < 2) return ok();
  const order = shuffle(entries);
  const result = await writeEntryOrder(activityId, order.map((e) => e.id));
  if (!result.ok) return result;
  changed();
  return ok(`Shuffled. ${order[0].name} is now first.`);
});

// Developer -------------------------------------------------------------------

/**
 * Start judging over: every score goes, with what's built on them (corrections and their votes, judges' notes and
 * signatures, broken ties, the organizer's sign-off; a pageant's cuts and deductions), and every judge's device is
 * signed out, so judges sign in again with their codes. The session goes back to not started, so the running order
 * can still change, but an event's panel of judges stays as it was: judging started once, and the same judges score
 * again (judgesLocked). A pageant starts over as if new: its judges, candidates and program can all change again
 * (session_started_at goes too). Any time until the activity is archived, even mid-show, with the signed-in admin's
 * password.
 */
export const resetScores = traced("resetScores", async function resetScores(activityId: string, password: string, scope: ResetScope = "all"): Promise<ActionResult> {
  if (scope !== "all" && scope !== "preliminary" && scope !== "proper") return err("That isn’t something that can be reset.");
  const session = await manage(activityId);
  if (!session) return NOT_FOUND;
  const refused = await confirmPassword(session, password);
  if (refused) return refused;
  const activity = await getActivity(activityId);
  if (!activity) return NOT_FOUND;
  if (!canMove(activity, "reset")) return err("This activity is archived, so its scores stay as they are.");
  if (scope !== "all") return resetSegment(activity, scope);
  // Everything the scores made: the scores, corrections to them (votes go with them), judges' notes (018) and signatures
  // (021), the ties they made and the organizer's signature on their results (026), and a pageant's sub-activity
  // signatures and sign-offs (040). Each fails harmlessly on a database without its table.
  const clearScores = async () => {
    const { error } = await db().from("scores").delete().eq("activity_id", activityId);
    if (error) return error;
    for (const table of ["score_corrections", "judge_notes", "judge_signatures", "tie_breaks", "activity_signoffs", "round_signatures", "round_signoffs"]) {
      await db().from(table).delete().eq("activity_id", activityId);
    }
    return null;
  };
  // Back to not started. session_started_at stays: it's what keeps the panel of judges locked. While the session is
  // live a judge's score can still land between the delete and this (the database then refuses to go back to not
  // started with scores in it): the stray scores go too, and it tries again.
  let moved = false;
  for (let attempt = 0; attempt < 3 && !moved; attempt++) {
    const cleared = await clearScores();
    if (cleared) return dbErr(cleared);
    const { error } = await db()
      .from("activities")
      .update({ session_state: "draft", current_entry_id: null, led_entry_id: null, session_ended_at: null })
      .eq("id", activityId);
    if (!error) moved = true;
    else if (error.code !== "P0001" && !/can't go back to not started/.test(error.message)) return dbErr(error);
  }
  if (!moved) return err("Judges were still scoring, so the session didn’t go back to not started. End the session, then reset the scores.");
  // Once more, now nothing can land: a judge's signature or note that came in while the session was still open goes too,
  // so it isn't counted next time.
  const leftover = await clearScores();
  if (leftover) return dbErr(leftover);
  // Each fails harmlessly on a database without its column.
  await db().from("activities").update({ signed_off_at: null }).eq("id", activityId);
  await db().from("activities").update({ scoring_closes_at: null }).eq("id", activityId);
  // Only now, with the session back to not started, every judge's device is signed out, and their screens hear of it:
  // judges enter their codes and pair again.
  await signOutJudgeDevices(activityId);
  // An event's deductions were for the show judged again, so they go with its scores.
  if (activity.kind === "event") await db().from("deductions").delete().eq("activity_id", activityId);
  // A pageant also reopens its cuts, takes back its deductions and goes back to no sub-activity on screen.
  if (activity.kind === "pageant") {
    // The chair's tie breaks go with the cuts, so a tie judged again is broken again: alongside, as its own write, since
    // it fails harmlessly before migration 048.
    await Promise.all([
      db().from("rounds").update({ cut_entry_ids: null }).eq("activity_id", activityId),
      db().from("rounds").update({ cut_ties: null }).eq("activity_id", activityId),
    ]);
    // Fails harmlessly on databases without migration 015, which have no deductions.
    await db().from("deductions").delete().eq("activity_id", activityId);
    await db().from("activities").update({ current_round_id: null }).eq("id", activityId);
    // Both segments back to not started, and no sub-activity deliberating (each fails harmlessly before migration 040).
    await db().from("activities").update({ preliminary_ended_at: null, proper_started_at: null }).eq("id", activityId);
    // Not paused any more (fails harmlessly before migration 047).
    await db().from("activities").update({ paused_at: null }).eq("id", activityId);
    // As if it had never started: its judges can change again (the database's judges_locked reads this too).
    await db().from("activities").update({ session_started_at: null }).eq("id", activityId);
    await db().from("rounds").update({ deliberation_started_at: null }).eq("activity_id", activityId);
  }
  changed(activity.publicId);
  return ok(
    activity.kind === "pageant"
      ? "Every score was deleted and every judge signed out. The pageant is back to not started: its judges, candidates and program can change again."
      : "Every score and judge’s note was deleted, and every judge was signed out. The session is back to not started.",
  );
});

/**
 * A pageant's segment starts over, the rest staying as it is (see canReset): its scores go, with their corrections, its
 * sub-activities' deliberations and the cuts that counted them, and the preliminary's deductions. Judges stay signed in.
 * The preliminary is open again from the start; pageant proper is back to not started (a pageant that had ended is
 * live again, between the segments). Judges' screens leave the segment first, so nothing lands while its scores go.
 */
async function resetSegment(activity: Activity, segment: "preliminary" | "proper"): Promise<ActionResult> {
  if (!canReset(activity, segment)) {
    return err(
      segment === "preliminary"
        ? "Pageant proper has started, so the preliminary can only be reset with it. Reset both segments, or pageant proper alone."
        : "Pageant proper hasn’t started, so it has no scores to reset.",
    );
  }
  const board = await getAdminBoard(activity.id);
  if (!board) return NOT_FOUND;
  // A part is in its sub-activity's segment.
  const ids = board.rounds.filter((r) => r.segment === segment).map((r) => r.id);
  const update =
    segment === "preliminary"
      ? { current_round_id: null, current_entry_id: null, led_entry_id: null, scoring_closes_at: null, preliminary_ended_at: null }
      : { current_round_id: null, current_entry_id: null, led_entry_id: null, scoring_closes_at: null, proper_started_at: null, session_state: "live", session_ended_at: null };
  // Only as it stood when decided: the preliminary not once another desk has started pageant proper meanwhile, which
  // would leave both segments open.
  const write = db().from("activities").update(update, { count: "exact" }).eq("id", activity.id).eq("session_state", activity.sessionState);
  const { error, count } = await (segment === "preliminary" ? write.is("proper_started_at", null) : write.not("proper_started_at", "is", null));
  if (error) return /preliminary_ended_at|proper_started_at/.test(error.message) ? needsMigration(SEGMENTS_HINT) : dbErr(error);
  if (!count) {
    changed(activity.publicId);
    return err("The session changed meanwhile, so nothing was reset. Check where it stands now.");
  }
  if (ids.length) {
    const scores = await db().from("scores").delete().eq("activity_id", activity.id).in("round_id", ids);
    if (scores.error) return dbErr(scores.error);
    // Each fails harmlessly on a database without its table.
    await db().from("score_corrections").delete().eq("activity_id", activity.id).in("round_id", ids);
    await db().from("round_signatures").delete().in("round_id", ids);
    await db().from("round_signoffs").delete().in("round_id", ids);
    await db().from("rounds").update({ deliberation_started_at: null }).in("id", ids);
  }
  if (segment === "preliminary") {
    // Every cut so far (one can count the preliminary alone), and the deductions, which come off its score.
    // With the chair's tie breaks at them, alongside (that write fails harmlessly before migration 048).
    await Promise.all([
      db().from("rounds").update({ cut_entry_ids: null }).eq("activity_id", activity.id),
      db().from("rounds").update({ cut_ties: null }).eq("activity_id", activity.id),
    ]);
    await db().from("deductions").delete().eq("activity_id", activity.id);
  } else if (ids.length) {
    await Promise.all([db().from("rounds").update({ cut_entry_ids: null }).in("id", ids), db().from("rounds").update({ cut_ties: null }).in("id", ids)]);
  }
  changed(activity.publicId);
  return ok(
    segment === "preliminary"
      ? "The preliminary’s scores were deleted, and it starts over: choose its first sub-activity on the Session tab."
      : "Pageant proper’s scores were deleted and its cuts opened again. Start it again from the Session tab.",
  );
}

export const deleteActivity = traced("deleteActivity", async function deleteActivity(activityId: string, password: string): Promise<ActionResult> {
  // An archived activity can still be deleted: it's the one change it allows.
  const session = await manage(activityId, { archived: true });
  if (!session) return NOT_FOUND;
  // Not mid-show: the Settings tab hides the button while live or deliberating, and this holds even if a stale page still shows it.
  const { data: live } = await db().from("activities").select("id").eq("id", activityId).in("session_state", ["live", "deliberation"]).maybeSingle();
  if (live) return err("The session is running. End it on the Session tab before deleting the activity.");
  // It can't be undone: the password again, as for archiving.
  const refused = await confirmPassword(session, password);
  if (refused) return refused;
  return removeActivity(activityId);
});

const ARCHIVE_HINT = "Archiving needs a database update. Run supabase/migrations/020_session_end_and_archive.sql in the Supabase SQL editor.";

/**
 * Archive an activity once its session has ended: it moves from the list of activities to the archived ones, and
 * from then on can't be reopened or changed, only read (its results and score sheets still download) and deleted.
 * The database holds the same rules (migration 020). It's how the organizer says no more deliberating is needed, so
 * judging closes for good: every judge's device is signed out and their codes no longer sign in, the private tally
 * closes, and the live results stop checking for changes.
 */
export const archiveActivity = traced("archiveActivity", async function archiveActivity(activityId: string, password: string): Promise<ActionResult> {
  const session = await manage(activityId);
  if (!session) return NOT_FOUND;
  // It can't be undone, and signs every judge out for good: like ending the session, it takes the signed-in admin's password.
  const refused = await confirmPassword(session, password);
  if (refused) return refused;
  const activity = await getActivity(activityId);
  if (!activity || !canMove(activity, "archive")) return err("Only an activity whose session has ended can be archived.");
  // Its results wait on an open correction, so it's settled first.
  if ((await getCorrections(activityId))?.some((c) => c.status === "open")) {
    return err("A score correction is still waiting. Settle it on the Session tab before archiving.");
  }
  const { error, count } = await db()
    .from("activities")
    .update({ archived_at: new Date().toISOString() }, { count: "exact" })
    .eq("id", activityId)
    .eq("session_state", "ended")
    .is("archived_at", null);
  if (error) return /archived_at/.test(error.message) ? needsMigration(ARCHIVE_HINT) : dbErr(error);
  // Reopened in another tab meanwhile, or archived already: nobody is signed out.
  if (!count) {
    changed();
    return err("The session changed meanwhile, so it wasn’t archived. Check where it stands now.");
  }
  // Then their screens hear of it, and go back to the sign-in, which says judging is over.
  await signOutJudgeDevices(activityId);
  changed();
  return ok(`${activity.name} is archived. Find it under Archived activities.`);
});

/** Developer tool for rehearsals: delete the activity at any time, even mid-session. Refused on the live site and on previews. */
export const deleteActivityNow = traced("deleteActivityNow", async function deleteActivityNow(activityId: string): Promise<ActionResult> {
  if (!(await manage(activityId))) return NOT_FOUND;
  if (!testToolsAllowed()) return err("Deleting an activity mid-session is only available on a test site. End the session, then delete it from Settings.");
  return removeActivity(activityId);
});

/** Delete an activity with everything in it (judges, entries, scores, sub-activities) and its photos. */
async function removeActivity(activityId: string): Promise<ActionResult> {
  const { error } = await db().from("activities").delete().eq("id", activityId);
  if (error) return dbErr(error);
  // Its photos go once the response has been sent. Its row in activity_changes goes too, so its id isn't left readable
  // by anyone; screens still watching it find it gone at their next check, and its live results page with them (the
  // cached board is keyed by its last change, which no longer exists).
  after(() => removeActivityPhotos([activityId]));
  await db().from("activity_changes").delete().eq("activity_id", activityId);
  changed();
  redirect("/admin");
}

// Drafts ------------------------------------------------------------------------------------

const DRAFTS_HINT = "Saving drafts needs a database update. Run supabase/migrations/012_pageant_parts_and_drafts.sql in the Supabase SQL editor.";
/** Judge photos ride along as small images, so a draft with a full panel stays well under this. */
const MAX_DRAFT_CHARS = 6_000_000;
/** The most drafts an account keeps. */
const MAX_DRAFTS = 50;

export type DraftResult = { ok: true; id: string; savedAt: string } | { ok: false; error: string };

/** Limit a drafts query to the signed-in admin's own: an organizer's, or the super admin's (no owner). */
function ownDrafts<Q extends { eq: (column: string, value: string) => Q; is: (column: string, value: null) => Q }>(session: AdminSession, query: Q): Q {
  return session.kind === "organizer" ? query.eq("owner_id", session.admin.id) : query.is("owner_id", null);
}

/**
 * Save the create form as a draft: a new one, or over `draftId`. `data` is the form's own state as JSON; only its
 * owner can read it back. A draft that has gone (deleted elsewhere) is saved as a new one.
 */
export const saveDraft = traced("saveDraft", async function saveDraft(
  draftId: string | null,
  kind: "event" | "pageant",
  name: string,
  data: string,
  /** When this window last saved (or opened) the draft: a save over a newer one, from another window, is refused. */
  savedAt: string | null = null,
): Promise<DraftResult> {
  const session = await requireAdmin();
  if (kind !== "event" && kind !== "pageant") return { ok: false, error: "That draft couldn’t be read. Try again." };
  if (typeof data !== "string" || data.length > MAX_DRAFT_CHARS) return { ok: false, error: "That draft is too big to save. Remove some photos and try again." };
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return { ok: false, error: "That draft couldn’t be read. Try again." };
  }
  const row = { kind, name: String(name ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME), data: parsed, updated_at: new Date().toISOString() };
  // Before migration 012 there's no drafts table: the super admin is told which file to run.
  const failed = async (e: { message: string }): Promise<DraftResult> => {
    const result = /activity_drafts/.test(e.message) ? await needsMigration(DRAFTS_HINT) : dbErr(e);
    return result.ok ? { ok: false, error: "That didn’t save. Try again." } : result;
  };

  if (draftId && isUuid(draftId)) {
    // Only over the version this window has: another window's newer save isn't overwritten without a word.
    const query = ownDrafts(session, db().from("activity_drafts").update(row).eq("id", draftId));
    const { data: updated, error } = await (savedAt ? query.eq("updated_at", savedAt) : query).select("id");
    if (error) return failed(error);
    if ((updated as { id: string }[]).length) return { ok: true, id: draftId, savedAt: row.updated_at };
    const { data: still } = await db().from("activity_drafts").select("id").eq("id", draftId).maybeSingle();
    // A draft that's gone was created or deleted elsewhere: it isn't brought back here as a new one.
    return {
      ok: false,
      error: still
        ? "This draft was changed in another window since you opened it. Open it again from your activities to see those changes."
        : "This draft was created or deleted in another window, so it wasn’t saved again here.",
    };
  }
  // Drafts are a few at a time, each up to MAX_DRAFT_CHARS: a cap keeps one account from filling the shared database.
  const counting = db().from("activity_drafts").select("id", { count: "exact", head: true });
  const { count: drafts } = await (session.kind === "organizer" ? counting.eq("owner_id", session.admin.id) : counting.is("owner_id", null));
  if ((drafts ?? 0) >= MAX_DRAFTS) return { ok: false, error: `You have ${MAX_DRAFTS} drafts. Delete some you no longer need, then save this one.` };
  const owner_id = session.kind === "organizer" ? session.admin.id : null;
  const { data: created, error } = await db().from("activity_drafts").insert({ ...row, owner_id }).select("id").single();
  if (error) return failed(error);
  return { ok: true, id: (created as { id: string }).id, savedAt: row.updated_at };
});

/** Delete one of the signed-in admin's drafts. */
export const deleteDraft = traced("deleteDraft", async function deleteDraft(draftId: string): Promise<ActionResult> {
  const session = await requireAdmin();
  if (!isUuid(draftId)) return err("Draft not found.");
  const { error } = await ownDrafts(session, db().from("activity_drafts").delete().eq("id", draftId));
  if (error) return dbErr(error);
  changed();
  return ok("Draft deleted.");
});
