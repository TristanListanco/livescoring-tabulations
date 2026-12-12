import "server-only";
import { cookies, headers } from "next/headers";
import { cookieOptions, type AdminSession } from "./session";
import { db } from "./supabase/server";
import { fingerprint, fingerprints, signToken, verifyToken } from "./token";

// Passkeys for the admin panel (migration 052): see passkey-actions.ts. The password stays as a way in.

export const PASSKEYS_HINT = "Passkeys need a database update. Run supabase/migrations/052_admin_passkeys.sql in the Supabase SQL editor.";
/** The most passkeys one account keeps. */
export const MAX_PASSKEYS = 10;

/**
 * Whether the database has passkeys (migration 052). Not a HEAD request: supabase-js reads a missing table's empty 404
 * as "no content", with no error.
 */
export async function passkeysReady(): Promise<boolean> {
  const { error } = await db().from("admin_passkeys").select("id").limit(1);
  return !error;
}

export type PasskeyRow = {
  id: string;
  admin_id: string | null;
  credential_id: string;
  public_key: string;
  counter: number;
  transports: string[];
  password_version: string | null;
  name: string;
  created_at: string;
  last_used_at: string | null;
};

/** Whether a super admin's passkey was added under today's ADMIN_PASSWORD (or under the session secret before this one). */
export function superPasskeyCurrent(row: Pick<PasskeyRow, "password_version">): boolean {
  const password = process.env.ADMIN_PASSWORD;
  return !!password && !!row.password_version && fingerprints(password).includes(row.password_version);
}

/** ADMIN_PASSWORD's fingerprint, kept with a passkey the super admin adds. */
export function superPasswordVersion(): string | null {
  const password = process.env.ADMIN_PASSWORD;
  return password ? fingerprint(password) : null;
}

/** An admin's own passkeys, newest first; null before migration 052. */
export async function listPasskeys(session: AdminSession): Promise<PasskeyRow[] | null> {
  const query = db().from("admin_passkeys").select("*");
  const { data, error } = await (session.kind === "super" ? query.is("admin_id", null) : query.eq("admin_id", session.admin.id)).order("created_at", {
    ascending: false,
  });
  if (error) return null;
  const rows = data as PasskeyRow[];
  return session.kind === "super" ? rows.filter(superPasskeyCurrent) : rows;
}

/**
 * Who the passkey is for and where its answer must come from: the host this request came to (a preview deployment, a
 * laptop on the venue Wi-Fi). A passkey works only on the host it was added on.
 */
export async function relyingParty(): Promise<{ rpID: string; origin: string }> {
  const h = await headers();
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "localhost").split(",")[0].trim();
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? (process.env.NODE_ENV === "production" ? "https" : "http");
  const rpID = host.startsWith("[") ? host.slice(1, host.indexOf("]")) : host.split(":")[0];
  return { rpID, origin: `${proto}://${host}` };
}

const COOKIE = { add: "ls_passkey_add", in: "ls_passkey_in" } as const;
/** How long a challenge waits for its answer: signing in has the browser's autofill waiting on it for a while. */
const TTL_S = { add: 120, in: 600 } as const;

/** Keep a challenge, signed, in an HttpOnly cookie until its answer comes back: for this account (`sub`) alone. */
export async function keepChallenge(purpose: keyof typeof COOKIE, sub: string, challenge: string) {
  const exp = Date.now() + TTL_S[purpose] * 1000;
  (await cookies()).set(COOKIE[purpose], signToken({ role: "passkey", sub, ch: challenge, exp }), await cookieOptions(TTL_S[purpose]));
}

/** The challenge kept for this account, once: it's gone after. Null when there's none, or it ran out. */
export async function takeChallenge(purpose: keyof typeof COOKIE, sub: string): Promise<string | null> {
  const jar = await cookies();
  const payload = verifyToken(jar.get(COOKIE[purpose])?.value, "passkey");
  jar.delete(COOKIE[purpose]);
  return payload && payload.sub === sub && payload.ch ? payload.ch : null;
}

/** Which account a session is, as a passkey's challenge and user handle name it. */
export const accountKey = (session: AdminSession) => (session.kind === "super" ? "super" : session.admin.id);
