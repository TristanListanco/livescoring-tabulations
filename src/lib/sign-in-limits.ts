import "server-only";
import { createHmac } from "node:crypto";
import { headers } from "next/headers";
import { after } from "next/server";
import { db } from "./supabase/server";

/**
 * Limits on guessing sign-ins: failures are counted per key (a network address, an account) over a window, and too
 * many refuse further tries until the oldest fall out of it. Judges at a venue often share one address, so their
 * limit is looser. Without migration 017 nothing is counted and nobody is refused: a missing table never locks
 * anyone out.
 */
const WINDOW_MS = 15 * 60_000;
/**
 * Per address, admin sign-ins allow 10 failures and judge codes 25. Per account, 50: high enough that someone guessing
 * can't easily lock an organizer (or the super admin) out of their own account.
 */
/**
 * Failures allowed per key within the window. adminConfirm: an admin already signed in, asked for their password again
 * before something that can't be undone (ending a session, deliberating again, archiving): counted for that account
 * alone, so a session someone else got hold of can't be used to guess the password.
 */
export const LIMITS = { adminAddress: 10, adminAccount: 50, judgeAddress: 25, adminConfirm: 10 } as const;

/**
 * The address the request came from: the platform's own header first, then the first hop of the forwarded chain.
 * Vercel overwrites both, and so does the venue's nginx (deploy/nginx/tabulous.conf), so there they can be trusted. A
 * server reached directly with `next start` keeps whatever the browser sent, and the app can't see the real address,
 * which is why the venue runs behind nginx (README): there the per-address limits could be dodged.
 */
export async function clientAddress(): Promise<string> {
  const h = await headers();
  return (h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0] ?? "unknown").trim().slice(0, 64) || "unknown";
}

const since = () => new Date(Date.now() - WINDOW_MS).toISOString();

/**
 * What's stored for a key: a one-way code for it, keyed by the server's secret. Counting needs only to tell keys apart,
 * so the network address and the email address tried are never kept, and the codes can't be turned back into them.
 */
const stored = (key: string) => createHmac("sha256", process.env.SESSION_SECRET ?? "").update(key).digest("hex");

/** A try being counted (see countedTry): `succeeded` takes it back once it turns out right. */
export type CountedTry = { succeeded: () => Promise<void> };
const NOT_COUNTED: CountedTry = { succeeded: async () => {} };

/**
 * A sign-in try, counted as a failure against each key before it's checked, then the keys counted with it: a burst of
 * tries sent at once is counted as it arrives, so only as many as the limits allow get checked at all, rather than every
 * one passing the count before any is recorded. Null when a key is over its limit: refused, and not counted. Otherwise
 * call `succeeded()` when the try was right; a wrong one stays counted. Without migration 017 nothing is counted.
 */
export async function countedTry(limits: [key: string, limit: number][]): Promise<CountedTry | null> {
  const { data, error } = await db()
    .from("sign_in_failures")
    .insert(limits.map(([key]) => ({ key: stored(key) })))
    .select("id");
  if (error) return NOT_COUNTED; // before migration 017: no limit rather than no sign-in
  const ids = (data as { id: number }[]).map((row) => row.id);
  const takeBack = async () => {
    await db().from("sign_in_failures").delete().in("id", ids);
  };
  for (const [key, limit] of limits) {
    const { count, error: countError } = await db().from("sign_in_failures").select("id", { count: "exact", head: true }).eq("key", stored(key)).gte("created_at", since());
    if (countError) break; // a count that fails refuses no one
    if ((count ?? 0) > limit) {
      await takeBack();
      return null;
    }
  }
  pruneNowAndThen();
  return { succeeded: takeBack };
}

/** Rows older than a day go, at most once a minute on this server: often enough to keep the table small. */
let prunedAt = 0;
function pruneNowAndThen() {
  if (Date.now() - prunedAt < 60_000) return;
  prunedAt = Date.now();
  after(async () => {
    await db().from("sign_in_failures").delete().lt("created_at", new Date(Date.now() - 24 * 60 * 60_000).toISOString());
  });
}

export const TOO_MANY = "Too many tries. Wait 15 minutes, then try again.";
