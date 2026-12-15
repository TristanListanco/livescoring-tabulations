import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/** The super admin password (ADMIN_PASSWORD). */
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "";

/** A 1×1 PNG, enough to exercise the photo crop and upload. */
export const PHOTO = {
  name: "photo.png",
  mimeType: "image/png",
  buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"),
};

/** Choose a photo with the photo button labelled `label`, and keep the crop its dialog starts with. */
export async function choosePhoto(page: Page, label: string) {
  const crop = page.getByRole("dialog", { name: /^Crop the photo/ });
  // A photo chosen before the page has hydrated goes unnoticed (a page now streams in after its skeleton): choose again.
  await expect(async () => {
    await page.getByLabel(label).setInputFiles(PHOTO);
    await expect(crop).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await crop.getByRole("button", { name: "Use photo" }).click();
  await expect(crop).toBeHidden();
}

export async function signInAsSuperAdmin(page: Page) {
  await page.goto("/admin/login?as=super");
  await page.getByLabel("Super admin password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

export async function signInAsOrganizer(page: Page, email: string, password: string) {
  await page.goto("/admin/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

/**
 * Open a judge's link, as scanning their QR code does, and sign in from the page it opens: the link fills in the code,
 * and the judge taps Start judging.
 */
/**
 * Once judging is under way, a judge's top bar steps aside until they tap the screen (see useBarOnTap): a tap on what's
 * under it, not a control, brings it back for a few seconds. Harmless before then, when it's always there.
 */
export async function showJudgeBar(page: Page) {
  await page.locator("main.judge-main").dispatchEvent("pointerdown");
  await expect(page.getByRole("banner")).toBeInViewport();
}

/**
 * Where the chair moves the judges between entries, each judge's screen says so once judging starts (ChairIntro), in a
 * dialog over the keypad. A test that isn't about it closes it whenever it shows.
 */
export const chairIntro = (page: Page) => page.getByRole("dialog", { name: /moves? to each entry$/ });

export async function openJudgeLink(page: Page, code: string, { keepChairIntro = false } = {}) {
  if (!keepChairIntro) await page.addLocatorHandler(chairIntro(page), (dialog) => dialog.getByRole("button", { name: "Got it" }).click());
  await page.goto(`/judge/join/${code}`);
  await expect(page.getByLabel("Judge code")).toHaveValue(code);
  await page.getByRole("button", { name: "Start judging" }).click();
  await expect(page).toHaveURL(/\/judge\/score$/);
}

/**
 * Type entries into a list of them (the create form's, or the Entries tab's with `label` "New entry"): each a name, and
 * optionally its line of details, a row each.
 */
export async function fillEntries(page: Page, entries: (string | { name: string; details?: string })[], label = "Entry") {
  for (const [i, entry] of entries.entries()) {
    const { name, details } = typeof entry === "string" ? { name: entry, details: "" } : entry;
    if (i > 0) await page.getByRole("button", { name: "Add an entry" }).click();
    await page.getByLabel(`${label} ${i + 1} name`, { exact: true }).fill(name);
    if (details) await page.getByLabel(`Details for ${name}`, { exact: true }).fill(details);
  }
}

/** Tap a score into the judge keypad. */
/**
 * The create form's picks that start unpicked: how judges score, the decimal places, and when the results go out
 * (`live`: as each score comes in, with no chair; otherwise after a deliberation, with a chair to choose).
 */
export async function pickScoring(page: Page, { method = "Simple", decimals = "2 decimal places", live }: { method?: "Simple" | "Criteria"; decimals?: string; live: boolean }) {
  await page.getByRole("radio", { name: new RegExp(`^${method}`) }).check();
  await page
    .getByRole("group", { name: /^(Judges score with|Judges give points in)$/ })
    .getByRole("radio", { name: new RegExp(`^${decimals}`) })
    .check();
  await page.getByRole("radio", { name: live ? /^Live results/ : /^After a deliberation/ }).check();
}

export async function tapScore(page: Page, score: string) {
  for (const ch of score) {
    await page.getByRole("button", { name: ch === "." ? "Decimal point" : ch, exact: true }).click();
  }
}

/** A submitted score goes at once: allow for the network, and a resend. */
export const SAVED = { timeout: 15_000 };

/** Type a score, confirm it in the dialog, and wait for the saved message. */
export async function submitScore(page: Page, entry: string, score: string, shown = score) {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(entry);
  await tapScore(page, score);
  await page.getByRole("button", { name: "Submit score" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`Submit this score for ${entry}?`);
  await expect(dialog).toContainText(shown);
  await dialog.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toHaveText(`Saved ${shown} for ${entry}`, SAVED);
}

/** Entry names on a scoreboard, top to bottom. */
export function boardOrder(page: Page) {
  return page.locator("li[data-entry]").evaluateAll((rows) => rows.map((row) => row.querySelector("p")?.textContent?.trim()));
}

/**
 * Wait for one-off animations (a fade, a row sliding to its new rank) to settle. Endless ones are ignored, and so are
 * scroll-driven ones (a chip row's fades), which follow scrolling rather than time and so never end.
 */
export async function settle(page: Page) {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.effect?.getTiming().iterations === Infinity || a.playState !== "running" || !(a.timeline instanceof DocumentTimeline)),
  );
}

/**
 * Fail on WCAG 2.1 A/AA violations, once animations have settled: mid-fade colours aren't the
 * resting design. The Next.js dev overlay is not part of the app.
 */
export async function expectAccessible(page: Page) {
  // A page streams in after its skeleton, and its title with it: check what arrives, not the placeholder, once it has
  // settled in.
  await expect(page.locator('[aria-label="Loading"][aria-busy="true"]:visible')).toHaveCount(0, { timeout: 20_000 });
  await expect(page).toHaveTitle(/\S/);
  await settle(page);
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).exclude("nextjs-portal").analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`)).toEqual([]);
}

/**
 * Download one of an export menu's files: open the menu ("Export", plus what it's of where a page has several, as in
 * "Export Q&A") and pick the file ("Results (PDF)", "Results (PDF) for Q&A").
 */
export async function exportFile(page: Page, file: string, menu = "Export") {
  await page.getByRole("button", { name: menu, exact: true }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: file, exact: true }).click()]);
  return download;
}

/** The judges' codes on an activity's Judges tab, once they're there: a new activity opens on its skeleton first. */
export async function judgeCodes(page: Page): Promise<string[]> {
  // Each judge's code is in their Sign-in dialog (closed, but on the page).
  const codes = page.locator("p").filter({ hasText: /^Judge code [A-Z0-9]{6}$/ });
  await expect(codes.first()).toBeAttached({ timeout: 20_000 });
  return (await codes.allTextContents()).map((t) => t.replace("Judge code ", ""));
}

/** Save a screenshot into the test report, for reviewing what each screen looked like in the run. */
export async function snap(page: Page, name: string) {
  await settle(page);
  await test.info().attach(name, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
}

export function supabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  return url && key ? { url, headers: { apikey: key, Authorization: `Bearer ${key}` } } : null;
}

/**
 * Whether this database lacks migration 051, which lets a judge change a score before the deliberation: CI's (built
 * from schema.sql) has it; the testing project gets it once merged. It tries on a throwaway event.
 * shortcut: drop this and its callers' other path once every database has 051.
 */
export async function lacksMigration051() {
  const api = supabaseAdmin()!;
  const send = (path: string, body: unknown, method = "POST") =>
    fetch(`${api.url}/rest/v1/${path}`, { method, headers: { ...api.headers, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(body) });
  const [activity, judge, entry] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  try {
    await send("activities", { id: activity, name: "E2E 051 probe", public_id: crypto.randomUUID().slice(0, 10), min_score: 1, max_score: 10, decimals: 0, live_scoring: false });
    await send("judges", { id: judge, activity_id: activity, name: "Probe", position: 0 });
    await send("entries", { id: entry, activity_id: activity, name: "Probe", position: 0 });
    await send(`activities?id=eq.${activity}`, { session_state: "live", current_entry_id: entry }, "PATCH");
    const scored = await send("scores", { activity_id: activity, judge_id: judge, entry_id: entry, value: 5 });
    if (!scored.ok) throw new Error(`The 051 probe couldn’t score: ${await scored.text()}`);
    return !(await send(`scores?judge_id=eq.${judge}`, { value: 6 }, "PATCH")).ok;
  } finally {
    await fetch(`${api.url}/rest/v1/activities?id=eq.${activity}`, { method: "DELETE", headers: api.headers });
  }
}

/** Remove a test activity straight from the database, in case a test failed before deleting it. */
export async function deleteActivityNamed(name: string) {
  const api = supabaseAdmin();
  if (!api) return;
  await fetch(`${api.url}/rest/v1/activities?name=eq.${encodeURIComponent(name)}`, { method: "DELETE", headers: api.headers });
}

/** Remove a test organizer account straight from the database, in case a test failed before deleting it. */
export async function deleteOrganizerByEmail(email: string) {
  const api = supabaseAdmin();
  if (!api) return;
  await fetch(`${api.url}/rest/v1/admins?email=eq.${encodeURIComponent(email)}`, { method: "DELETE", headers: api.headers });
}

/** Remove test drafts straight from the database, in case a test failed before they were used or deleted. */
export async function deleteDraftsNamed(name: string) {
  const api = supabaseAdmin();
  if (!api) return;
  await fetch(`${api.url}/rest/v1/activity_drafts?name=eq.${encodeURIComponent(name)}`, { method: "DELETE", headers: api.headers });
}

/**
 * Nothing on the page as it stands scrolls sideways on a phone zoomed in (320px wide, as a 430px iPhone at 135%): a page
 * wider than the screen opens zoomed out on iOS, to be pinched back. The window comes back to its size after.
 */
export async function expectNoSideScroll(page: Page, width = 320) {
  const was = page.viewportSize();
  await page.setViewportSize({ width, height: was?.height ?? 800 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  if (was) await page.setViewportSize(was);
}

/** A deliberated event's live results page, as a path: its desk doesn't link it, so it's read from the database. */
export async function livePathOf(activityId: string): Promise<string> {
  const api = supabaseAdmin();
  if (!api) throw new Error("The e2e tests need NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY.");
  const rows = (await (await fetch(`${api.url}/rest/v1/activities?id=eq.${activityId}&select=public_id`, { headers: api.headers })).json()) as { public_id: string }[];
  return `/live/${rows[0].public_id}`;
}

/** The address behind the Session tab's live results link, as a path. */
export async function screenPath(page: Page, link: "Open live results"): Promise<string> {
  return new URL((await page.getByRole("link", { name: link }).first().getAttribute("href"))!).pathname;
}
