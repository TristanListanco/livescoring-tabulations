import "server-only";
import { headers } from "next/headers";
import { isUuid, newPairingCode } from "./codes";
import { findJudgeIdByCode, getDevice, toSessionState } from "./data";
import { deviceLabel } from "./device-label";
import { pausedPageant } from "./lifecycle";
import { judgeSession, startJudgeSession } from "./session";
import { clientAddress, countedTry, LIMITS, TOO_MANY } from "./sign-in-limits";
import { db } from "./supabase/server";

const MAX_PENDING_PER_JUDGE = 5;
/** The least time between a judge's new device requests asked for again (see askedJustNow). */
const NEW_DEVICE_GAP_MS = 5_000;

/** Tell open screens (the organizer's, the judge's) that this judge's devices changed. The device rows stay private. */
export async function touchJudge(judgeId: string) {
  await db().from("judges").update({ devices_updated_at: new Date().toISOString() }).eq("id", judgeId);
}

/**
 * Sign this browser in as one of the judge's devices. A browser that already asked (and wasn't
 * turned away) keeps its request; anything else asks the organizer for approval with a new pairing code.
 */
/** Said to a judge of a pageant paused between its segments: signed out, and not signed in again until it resumes. */
export const PAUSED_FOR_JUDGES = "The organizer paused the pageant after the preliminary. Sign in again once it resumes.";
/** The answer to a code typed while it's paused (the note above may already be on the page, so in other words). */
const PAUSED_SIGN_IN = "The pageant is paused, so judges can't sign in yet. Try again once the organizer resumes it.";

export async function signInJudgeDevice(judgeId: string): Promise<{ error: string } | null> {
  // Archiving closes judging for good (and signed every device out): a code no longer signs in. Every column, so a
  // database without migration 047 (no paused_at) reads as nothing paused.
  const { data: judging } = await db().from("judges").select("activities(*)").eq("id", judgeId).maybeSingle();
  type Of = { archived_at: string | null; session_state: string; preliminary_ended_at?: string | null; proper_started_at?: string | null; paused_at?: string | null };
  const activity = (judging as { activities: Of | null } | null)?.activities;
  if (activity?.archived_at) {
    return { error: "Judging is over for this activity: the organizer has archived it." };
  }
  // Paused between a pageant's segments, which signed every device out: nobody waits for approval until it's resumed.
  const paused =
    !!activity &&
    pausedPageant({
      sessionState: toSessionState(activity.session_state),
      preliminaryEndedAt: activity.preliminary_ended_at ?? null,
      properStartedAt: activity.proper_started_at ?? null,
      pausedAt: activity.paused_at ?? null,
    });
  if (paused) return { error: PAUSED_SIGN_IN };
  const current = await judgeSession();
  if (current?.judgeId === judgeId && current.deviceId) {
    const device = await getDevice(current.deviceId);
    if (device && device.judgeId === judgeId && device.status !== "revoked") {
      await startJudgeSession(judgeId, device.id);
      return null;
    }
  }

  // This browser is switching to another judge: it stops being the previous judge's device, so the
  // organizer never sees "Approved" for a judge whose phone has moved on.
  if (current && current.judgeId !== judgeId && current.deviceId && isUuid(current.deviceId)) {
    await db()
      .from("judge_devices")
      .update({ status: "revoked", decided_at: new Date().toISOString() })
      .eq("id", current.deviceId)
      .eq("judge_id", current.judgeId)
      .neq("status", "revoked");
    await touchJudge(current.judgeId);
  }

  const { data, error } = await db()
    .from("judge_devices")
    .insert({ judge_id: judgeId, pairing_code: newPairingCode(), label: deviceLabel((await headers()).get("user-agent")) })
    .select("id")
    .single();
  if (error) {
    return { error: error.message.includes("judge_devices") ? "Judge sign-in needs a database update. Ask the organizer." : "Couldn't sign in. Try again." };
  }
  await startJudgeSession(judgeId, (data as { id: string }).id);

  // A QR code passed around shouldn't bury the organizer in requests: keep only the newest few waiting. The rest go,
  // rather than piling up as turned away: their browsers are asked for the code again.
  const { data: pending } = await db()
    .from("judge_devices")
    .select("id")
    .eq("judge_id", judgeId)
    .eq("status", "pending")
    .order("created_at", { ascending: false });
  const stale = (pending as { id: string }[] | null)?.slice(MAX_PENDING_PER_JUDGE).map((d) => d.id) ?? [];
  if (stale.length) await db().from("judge_devices").delete().in("id", stale).eq("status", "pending");

  await touchJudge(judgeId);
  return null;
}

/** The device this browser signed in as, if it's the judge's approved device. */
export async function approvedDevice(judgeId: string, deviceId: string | null): Promise<boolean> {
  if (!deviceId) return false;
  const device = await getDevice(deviceId);
  return !!device && device.judgeId === judgeId && device.status === "approved";
}

/**
 * The judge a typed code (or a judge link's) belongs to: null when none, TOO_MANY when this address has guessed too
 * often (see sign-in-limits). A browser already signed in as that judge isn't held to its address's limit: a pause
 * signs every device out, and a judge signing in again mid-show isn't kept out by someone guessing on the same Wi-Fi.
 * A guess for any other judge is counted as before, so this lets no one guess more.
 */
export async function judgeForCode(code: string): Promise<string | null | typeof TOO_MANY> {
  const session = await judgeSession();
  const found = session ? await findJudgeIdByCode(code) : undefined;
  if (found && found === session?.judgeId) return found;
  const counted = await countedTry([[`judge-ip:${await clientAddress()}`, LIMITS.judgeAddress]]);
  if (!counted) return TOO_MANY;
  const judgeId = found !== undefined ? found : await findJudgeIdByCode(code);
  if (judgeId) await counted.succeeded();
  return judgeId;
}

/**
 * Whether one of this judge's devices was asked for in the last few seconds. Asking again (requestApproval) needs only a
 * kept cookie, so a script could ask over and over, and every request has the organizer's screens reload: it waits
 * this long. A code typed or scanned isn't held to it, so two phones on one judge's QR code both get in.
 */
export async function askedJustNow(judgeId: string): Promise<boolean> {
  const { data } = await db().from("judge_devices").select("created_at").eq("judge_id", judgeId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const at = (data as { created_at: string } | null)?.created_at;
  return !!at && Date.now() - Date.parse(at) < NEW_DEVICE_GAP_MS;
}
