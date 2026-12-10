import "server-only";
import { getAdminCredentials } from "./data";
import { verifyPassword } from "./password";
import { checkSuperAdminPassword, type AdminSession } from "./session";
import { countedTry, LIMITS, TOO_MANY } from "./sign-in-limits";
import type { ActionResult } from "./types";

/**
 * The signed-in admin's password, asked again before something that can't be undone (ending a session, deliberating
 * again, archiving, deleting). Wrong ones count against the account (LIMITS.adminConfirm): a session someone else got
 * hold of can't be used to guess it. Null when it's right; the refusal otherwise.
 */
export async function confirmPassword(session: AdminSession, password: unknown): Promise<ActionResult | null> {
  const key = `confirm:${session.kind === "super" ? "super" : session.admin.id}`;
  const counted = await countedTry([[key, LIMITS.adminConfirm]]);
  if (!counted) return { ok: false, error: TOO_MANY };
  if (typeof password !== "string" || !(await passwordMatches(session, password))) return { ok: false, error: "That password isn't right." };
  await counted.succeeded();
  return null;
}

/** Whether this is the signed-in admin's password: the super admin's, or the organizer's own. */
export async function passwordMatches(session: AdminSession, password: string): Promise<boolean> {
  if (!password) return false;
  if (session.kind === "super") return checkSuperAdminPassword(password);
  const account = await getAdminCredentials(session.admin.id);
  return !!account && (await verifyPassword(password, account.passwordHash));
}
