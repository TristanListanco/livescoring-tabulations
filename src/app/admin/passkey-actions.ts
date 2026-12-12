"use server";

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { BOT_REFUSED, signInByBot } from "@/lib/bot-check";
import { isUuid } from "@/lib/codes";
import { getAdminCredentials } from "@/lib/data";
import { deviceLabel } from "@/lib/device-label";
import { log } from "@/lib/log";
import { traced } from "@/lib/observe";
import {
  accountKey,
  keepChallenge,
  listPasskeys,
  MAX_PASSKEYS,
  passkeysReady,
  PASSKEYS_HINT,
  relyingParty,
  superPasskeyCurrent,
  superPasswordVersion,
  takeChallenge,
  type PasskeyRow,
} from "@/lib/passkeys";
import { requireAdmin, startOrganizerSession, startSuperAdminSession } from "@/lib/session";
import { clientAddress, countedTry, LIMITS, TOO_MANY } from "@/lib/sign-in-limits";
import { confirmPassword } from "@/lib/step-up";
import { db } from "@/lib/supabase/server";
import type { ActionResult } from "@/lib/types";

// Passkeys for the admin panel: added on Profile after the account's password, then used to sign in without it.

const err = (error: string) => ({ ok: false as const, error });
const TOO_LONG = "That took too long. Try again.";

/**
 * Adding a passkey, step one: the account's password again, so a browser left signed in can't plant a lasting way in.
 * Then the options for the browser to make the passkey with, its challenge kept for step two (addPasskey) for 2 minutes.
 */
export const passkeyOptionsToAdd = traced("passkeyOptionsToAdd", async function passkeyOptionsToAdd(
  password: string,
): Promise<{ ok: true; options: PublicKeyCredentialCreationOptionsJSON } | { ok: false; error: string }> {
  const session = await requireAdmin();
  const existing = await listPasskeys(session);
  if (!existing) return err(PASSKEYS_HINT);
  const refused = await confirmPassword(session, password);
  if (refused && !refused.ok) return err(refused.error);
  if (existing.length >= MAX_PASSKEYS) return err(`You have ${MAX_PASSKEYS} passkeys, the most an account keeps. Remove one first.`);
  const { rpID } = await relyingParty();
  const name = session.kind === "super" ? "Super admin" : session.admin.email;
  const options = await generateRegistrationOptions({
    rpName: "Tabulous",
    rpID,
    userName: name,
    userDisplayName: session.kind === "super" ? "Super admin" : session.admin.name,
    userID: new TextEncoder().encode(accountKey(session)),
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.credential_id, transports: p.transports })),
    // Kept on the device (so signing in needs no email), and unlocked by the person: a fingerprint, face or PIN.
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    timeout: 120_000,
  });
  await keepChallenge("add", accountKey(session), options.challenge);
  return { ok: true, options };
});

/** Adding a passkey, step two: the browser's new passkey, checked against the challenge from step one, then kept. */
export const addPasskey = traced("addPasskey", async function addPasskey(response: RegistrationResponseJSON): Promise<ActionResult> {
  const session = await requireAdmin();
  const challenge = await takeChallenge("add", accountKey(session));
  if (!challenge) return err(TOO_LONG);
  const { rpID, origin } = await relyingParty();
  const verified = await verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }).catch(
    (error: unknown) => {
      log("warn", "passkey_add_refused", { error: error instanceof Error ? error.message : String(error) });
      return null;
    },
  );
  if (!verified?.verified) return err("That passkey couldn't be checked. Try again.");
  const { credential } = verified.registrationInfo;
  const { error } = await db()
    .from("admin_passkeys")
    .insert({
      admin_id: session.kind === "super" ? null : session.admin.id,
      credential_id: credential.id,
      public_key: Buffer.from(credential.publicKey).toString("base64url"),
      counter: credential.counter,
      transports: credential.transports ?? [],
      password_version: session.kind === "super" ? superPasswordVersion() : null,
      name: deviceLabel((await headers()).get("user-agent")).slice(0, 80),
    });
  if (error?.code === "23505") return err("That passkey is already on your account.");
  if (error) return err("That didn't save. Check the connection and try again.");
  refresh();
  return { ok: true, message: "Passkey added" };
});

/** Remove one of your own passkeys: it no longer signs in. */
export const removePasskey = traced("removePasskey", async function removePasskey(id: string): Promise<ActionResult> {
  const session = await requireAdmin();
  if (!isUuid(id)) return err("That passkey wasn't found.");
  const query = db().from("admin_passkeys").delete({ count: "exact" }).eq("id", id);
  const { error, count } = await (session.kind === "super" ? query.is("admin_id", null) : query.eq("admin_id", session.admin.id));
  if (error) return err("That didn't go through. Try again.");
  if (!count) return err("That passkey wasn't found.");
  refresh();
  return { ok: true, message: "Passkey removed" };
});

/**
 * Signing in with a passkey, step one: a challenge for any passkey on this device (no email needed), kept for step two.
 * Null before migration 052, when the sign-in page offers none.
 */
export const passkeySignInOptions = traced("passkeySignInOptions", async function passkeySignInOptions(): Promise<PublicKeyCredentialRequestOptionsJSON | null> {
  if (!(await passkeysReady())) return null;
  const { rpID } = await relyingParty();
  const options = await generateAuthenticationOptions({ rpID, userVerification: "required", timeout: 600_000 });
  await keepChallenge("in", "in", options.challenge);
  return options;
});

/**
 * Signing in with a passkey, step two: the device's answer, checked against the passkey kept for it, then the account's
 * session, as signing in with its password starts. Counted against the same per-address limit as passwords. The super
 * admin's passkey stops working once ADMIN_PASSWORD changes.
 */
export const signInWithPasskey = traced("signInWithPasskey", async function signInWithPasskey(response: AuthenticationResponseJSON): Promise<ActionResult> {
  if (await signInByBot("admin")) return err(BOT_REFUSED);
  const challenge = await takeChallenge("in", "in");
  if (!challenge) return err(TOO_LONG);
  const counted = await countedTry([[`admin-ip:${await clientAddress()}`, LIMITS.adminAddress]]);
  if (!counted) return err(TOO_MANY);

  const unknown = "That passkey isn't on any account here. Sign in with your password.";
  if (typeof response?.id !== "string" || response.id.length > 1400) return err(unknown);
  const { data, error } = await db().from("admin_passkeys").select("*").eq("credential_id", response.id).maybeSingle();
  if (error) return err("Passkeys can't be checked right now. Sign in with your password.");
  const row = data as PasskeyRow | null;
  if (!row) return err(unknown);
  const { rpID, origin } = await relyingParty();
  const verified = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    credential: { id: row.credential_id, publicKey: new Uint8Array(Buffer.from(row.public_key, "base64url")), counter: Number(row.counter), transports: row.transports },
    requireUserVerification: true,
  }).catch((error: unknown) => {
    log("warn", "passkey_sign_in_refused", { error: error instanceof Error ? error.message : String(error) });
    return null;
  });
  if (!verified?.verified) return err("That passkey couldn't be checked. Try again, or sign in with your password.");

  const account = row.admin_id ? await getAdminCredentials(row.admin_id) : null;
  if (row.admin_id ? !account : !superPasskeyCurrent(row)) {
    await db().from("admin_passkeys").delete().eq("id", row.id);
    return err(unknown);
  }
  await counted.succeeded();
  await db().from("admin_passkeys").update({ counter: verified.authenticationInfo.newCounter, last_used_at: new Date().toISOString() }).eq("id", row.id);
  if (account) await startOrganizerSession(account.admin.id, account.passwordHash);
  else await startSuperAdminSession();
  redirect("/admin");
});
