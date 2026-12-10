import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { devices, expect, test, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";
import { ADMIN_PASSWORD, boardOrder, choosePhoto, deleteActivityNamed, deleteOrganizerByEmail, expectAccessible, exportFile, judgeCodes, openJudgeLink, screenPath, signInAsOrganizer, signInAsSuperAdmin, snap, submitScore, tapScore, fillEntries, pickScoring } from "./helpers";

// One event from account setup to teardown, against a real database. Each step builds on the last.
// The organizer drives judging: judges wait for the session to start and score the entry they're shown.
const RUN = Date.now().toString(36);
const NAME = `E2E ${RUN}`;
const ORGANIZER = { name: `E2E Organizer ${RUN}`, email: `e2e-${RUN}@example.com`, password: `e2e-pass-${RUN}-1` };
const OTHER = { name: `E2E Other ${RUN}`, email: `e2e-other-${RUN}@example.com`, password: `e2e-pass-other-${RUN}-2` };
const REALTIME = { timeout: 20_000 };

let adminPath = "";
let livePath = "";
let ledPath = "";
let codes: string[] = [];

// Devices that stay open through the event, like real judges' phones and the venue screen.
let judge1: Page;
let judge2: Page;
let live: Page;
// Someone else who got hold of Ana's QR code.
let intruder: Page;

/** A page in its own context, the way a separate device would see the app. */
async function openDevice(browser: Browser, options: BrowserContextOptions = {}) {
  const context = await browser.newContext(options);
  return context.newPage();
}

const heading = (page: Page) => page.getByRole("heading", { level: 1 });

/** The pairing code a waiting device shows, for the organizer to match. */
async function pairingCode(page: Page) {
  const text = await page.locator("p").filter({ hasText: /^Pairing code [A-Z0-9]{4}$/ }).textContent();
  return text!.replace("Pairing code ", "");
}

/** Background colour of the LED output: chroma green for the overlay, navy for full screen. */
function ledBackground(led: Page) {
  return led.locator("main > div").first().evaluate((el) => getComputedStyle(el).backgroundColor);
}

async function createOrganizer(page: Page, organizer: typeof ORGANIZER, withPhoto: boolean) {
  await page.goto("/admin/organizers/new");
  await page.getByLabel("Organizer name").fill(organizer.name);
  await page.getByLabel("Email").fill(organizer.email);
  await page.getByLabel("Password").fill(organizer.password);
  if (withPhoto) {
    await choosePhoto(page, `Photo for ${organizer.name}`);
    await expect(page.locator('img[src^="blob:"]')).toHaveCount(1);
  }
  await page.getByRole("checkbox", { name: /The organizer asked for this account/ }).check();
  await page.getByRole("button", { name: "Create organizer" }).click();
  await expect(page).toHaveURL(/\/admin\/organizers$/);
  await expect(page.getByRole("link", { name: organizer.name })).toBeVisible();
}

/** The organizer's Session tab, signed in. */
async function openSession(page: Page) {
  await signInAsOrganizer(page, ORGANIZER.email, ORGANIZER.password);
  await page.goto(`${adminPath}?tab=session`);
}

/** The organizer's Access tab, where judges' devices are approved. */
async function openAccess(page: Page) {
  await signInAsOrganizer(page, ORGANIZER.email, ORGANIZER.password);
  await page.goto(`${adminPath}?tab=judges`);
}

test.describe.serial("a full event", () => {
  test.beforeAll(async ({ browser }) => {
    judge1 = await openDevice(browser, { ...devices["Pixel 7"] });
    judge2 = await openDevice(browser, { viewport: { width: 1180, height: 820 }, hasTouch: true });
    live = await openDevice(browser);
    intruder = await openDevice(browser, { ...devices["iPhone 13"] });
  });

  test.afterAll(async () => {
    for (const page of [judge1, judge2, live, intruder]) await page?.context().close();
    await deleteActivityNamed(NAME);
    await deleteOrganizerByEmail(ORGANIZER.email);
    await deleteOrganizerByEmail(OTHER.email);
  });

  test("the super admin creates organizer accounts", async ({ page }) => {
    await signInAsSuperAdmin(page);
    await expect(page.getByText("Super admin", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Organizers" }).click();
    await createOrganizer(page, ORGANIZER, true);
    await createOrganizer(page, OTHER, false);
    await expectAccessible(page);
  });

  test("an organizer signs in, sees their profile and creates an activity", async ({ page }) => {
    await signInAsOrganizer(page, ORGANIZER.email, ORGANIZER.password);
    const header = page.getByRole("banner");
    await expect(header).toContainText(ORGANIZER.name);
    await expect(header).toContainText(ORGANIZER.email);
    const photo = header.locator('img[src*="/organizer-photos/"]');
    await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(page.getByText("No activities yet")).toBeVisible();
    await page.getByRole("link", { name: /Your profile|E2E Organizer/ }).first().click();
    await expect(page).toHaveURL(/\/admin\/profile$/);
    // Signatories are each activity's, not the account's.
    await expect(page.getByText("Results PDF signatories")).toHaveCount(0);
    await page.goto("/admin");

    // An empty list offers it once, under its title.
    await expect(page.getByRole("link", { name: "New activity" })).toHaveCount(0);
    await page.getByRole("link", { name: "Create an activity" }).click();
    await page.getByLabel("Name", { exact: true }).fill(NAME);
    await page.getByRole("button", { name: "Remove judge 3" }).click();
    await page.getByLabel("Judge 1 first name").fill("Ana");
    await page.getByLabel("Judge 1 last name").fill("Cruz");
    await page.getByLabel("Judge 2 first name").fill("Ben");
    await page.getByLabel("Judge 2 last name").fill("Torres");
    // How judges score and when the results go out start unpicked: Create asks for each, at the choice.
    await page.getByRole("button", { name: "Create activity" }).click();
    await expect(page.getByText("Choose how judges score: simple or criteria.")).toBeVisible();
    await expect(page.getByText("Choose how many decimal places judges use.")).toBeVisible();
    await expect(page.getByText("Choose when the results go out.")).toBeVisible();
    await expect(page.getByRole("radio", { name: /^Simple/ })).toBeFocused();
    // After a deliberation, there's a chair of judges to choose.
    await page.getByRole("radio", { name: /^After a deliberation/ }).check();
    await expect(page.getByRole("radio", { name: "Chair of the board of judges: judge 2" })).toBeVisible();
    await choosePhoto(page, "Photo for Ana Cruz");
    await expect(page.locator('img[src^="blob:"]')).toHaveCount(1);
    await fillEntries(page, ["Agila", "Bagwis", "Kidlat"]);
    // This one scores live, so there's no chair: only the organizer moves on.
    await pickScoring(page, { live: true });
    await expect(page.getByRole("radio", { name: /Chair of the board of judges/ })).toHaveCount(0);
    // Who signs the results on paper is set now, so they're on the first PDF: at least one, which Create asks for at the field.
    await page.getByRole("button", { name: "Create activity" }).click();
    await expect(page.getByText("Add at least one signatory: who tabulated the results and signs them.")).toBeVisible();
    await expect(page.getByLabel("Signatory 1 full name")).toBeFocused();
    // And the organizer confirms they have the consent of the people they name, as the terms ask.
    await expect(page.getByText("Confirm you have the consent of the people named here.")).toBeVisible();
    await page.getByLabel("Signatory 1 full name").fill("Maria Reyes");
    await page.getByLabel("Signatory 1 designation").fill("Chair, Board of Tabulators");
    await page.getByRole("checkbox", { name: /I have their consent/ }).check();
    await page.getByRole("button", { name: "Create activity" }).click();

    // Creating an activity uploads photos and writes several tables; allow for a slow network.
    await expect(page).toHaveURL(/\/admin\/[0-9a-f-]{36}$/, { timeout: 20_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(NAME);
    await expect(page.getByRole("link", { name: "Not started" })).toBeVisible();
    adminPath = new URL(page.url()).pathname;

    // Signatories print on this activity's results PDFs: the one added on the create form is on its Settings tab, where
    // more can be added.
    await page.goto(`${adminPath}?tab=settings`);
    await expect(page.getByLabel("Signatory 1 full name")).toHaveValue("Maria Reyes");
    await page.getByRole("button", { name: "Add signatory" }).click();
    await page.getByLabel("Signatory 2 full name").fill("Jose Rizal");
    await page.getByLabel("Signatory 2 designation").fill("Member, Board of Tabulators");
    // A row left empty isn't saved, and disappears once the rest are.
    await page.getByRole("button", { name: "Add signatory" }).click();
    await expect(page.getByLabel("Signatory 3 full name")).toBeVisible();
    await page.getByRole("button", { name: "Save signatories" }).click();
    await expect(page.getByText("Saved. 2 signatories print on the results PDF", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Signatory 3 full name")).toHaveCount(0);
    await page.goto(adminPath);

    codes = await judgeCodes(page);
    expect(codes).toHaveLength(2);
    // Judges' codes show without copy buttons or links; the header has no live results button or rules line.
    await expect(page.getByRole("button", { name: "Copy link" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Copy code" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open live results" })).toHaveCount(0);
    await expect(page.getByText(/^Scores from 1 to 10/)).toHaveCount(0);
    await expectAccessible(page);
    await page.goto(`${adminPath}?tab=led`);
    ledPath = new URL((await page.locator("code").allTextContents()).find((l) => l.includes("/led/"))!).pathname;
    // The public live results link and its QR code are on the Session tab's Screens card.
    await page.goto(`${adminPath}?tab=session`);
    livePath = await screenPath(page, "Open live results");
    await page.getByRole("button", { name: "QR code for live results" }).click();
    await expect(page.getByRole("img", { name: "QR code for the live results page" })).toBeVisible();
  });

  test("only the device the organizer approves can judge", async ({ page }) => {
    await openJudgeLink(judge1, codes[0]);
    await expect(heading(judge1)).toHaveText("Waiting for the organizer to approve this device");
    await expect(judge1.getByRole("button", { name: "5", exact: true })).toHaveCount(0);
    const code1 = await pairingCode(judge1);
    await snap(judge1, "judge device waiting for approval");
    await expectAccessible(judge1);

    await judge2.goto("/judge");
    await judge2.getByLabel("Judge code").fill(codes[1].toLowerCase());
    await judge2.getByRole("button", { name: "Start judging" }).click();
    await expect(heading(judge2)).toHaveText("Waiting for the organizer to approve this device");
    const code2 = await pairingCode(judge2);

    // Someone else scans Ana's QR code too: their request shows a different pairing code.
    await openJudgeLink(intruder, codes[0]);
    const intruderCode = await pairingCode(intruder);
    expect(intruderCode).not.toBe(code1);

    // Devices are approved from the Access tab, next to each judge's code.
    await openAccess(page);
    await expect(page.getByRole("link", { name: "3 devices waiting for approval" })).toBeVisible();
    await expect(page.getByText("3 devices are waiting for approval.")).toBeVisible();
    await page.getByRole("button", { name: `Approve Ana Cruz's device ${code1}` }).click();
    await page.getByRole("button", { name: `Approve Ben Torres's device ${code2}` }).click();
    await expect(heading(judge1)).toHaveText("Waiting for the organizer to start", REALTIME);
    await expect(heading(judge2)).toHaveText("Waiting for the organizer to start", REALTIME);
    // Signing out would revoke the approved device, so it asks first; staying keeps the judge in.
    await judge1.getByRole("button", { name: "Sign out" }).click();
    await expect(judge1.getByRole("dialog", { name: "Sign out of judging?" })).toBeVisible();
    await judge1.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(heading(judge1)).toHaveText("Waiting for the organizer to start");

    // Approving Ana's phone signed out every other device for her, including the intruder's.
    await expect(heading(intruder)).toHaveText("This device isn't approved", REALTIME);
    await expect(page.getByRole("button", { name: `Approve Ana Cruz's device ${intruderCode}` })).toHaveCount(0);
    await expect(page.getByText("Approved: Android phone · Chrome")).toBeVisible();
    // It scores live, so no judge is marked as the chair.
    await expect(page.getByRole("listitem").filter({ hasText: "Ben Torres" }).first()).not.toContainText("Chair");
    await snap(page, "access tab, judge devices");

    await live.goto(livePath);
    // Before the session, the audience's page doesn't claim to be live.
    await expect(live.getByText("Judging hasn't started")).toBeVisible({ timeout: 30_000 });
    // The organizer's logo (the photo on their account) heads their activity's results.
    await expect(live.getByRole("img", { name: ORGANIZER.name })).toBeVisible();
  });

  test("starting the session opens the judges' screens and locks the panel", async ({ page }) => {
    await openSession(page);
    await page.getByRole("button", { name: "Start session" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Start session" }).click();
    // Live, the desk takes over the tab; the header's status pill says the session is live.
    await expect(page.getByRole("link", { name: "Live", exact: true })).toBeVisible();
    await expect(heading(judge1)).toHaveText("Waiting for the first entry", REALTIME);
    // With live scoring there is no chair: only the organizer moves between entries, so Ben waits too.
    await expect(heading(judge2)).toHaveText("Waiting for the first entry", REALTIME);
    await expect(judge2.getByRole("region", { name: "Chair of the board of judges" })).toHaveCount(0);

    // Judges are locked; entries can be added and renamed, but not reordered.
    await page.goto(`${adminPath}?tab=judges`);
    await expect(page.getByRole("note")).toHaveText("The session has started, so the panel of judges is locked.");
    await expect(page.getByLabel("First name")).toHaveCount(0);
    // It scores live, so the panel has no chair.
    await expect(page.getByRole("listitem").filter({ hasText: "Chair of the board of judges" })).toHaveCount(0);
    await expect(page.getByLabel("Add a judge")).toHaveCount(0);

    await page.goto(`${adminPath}?tab=entries`);
    // The order is locked: no arrows to move entries (the note says why), and Agila, scored, can't be removed.
    await expect(page.getByRole("button", { name: "Move Agila down" })).toHaveCount(0);
    // Photos can still change: they're only for the LED wall.
    await choosePhoto(page, "Photo for Agila");
    // A photo opens large, to change it, remove it or just close it.
    await page.getByRole("button", { name: "View photo of Agila" }).click();
    const viewer = page.getByRole("dialog", { name: "Agila's photo" });
    await expect(viewer.getByRole("button", { name: "Remove photo of Agila" })).toBeVisible();
    await expect(viewer.getByRole("button", { name: "Change photo of Agila" })).toBeVisible();
    await viewer.getByRole("button", { name: "Close" }).click();
    await expect(viewer).toBeHidden();
    await fillEntries(page, ["Dalisay"], "New entry");
    await page.getByRole("button", { name: "Add entries" }).click();
    // Saved changes are confirmed with a toast.
    await expect(page.getByText("Dalisay added", { exact: true })).toBeVisible();
    // Not scored yet, so it can still go.
    await page.getByRole("button", { name: "Remove Dalisay" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove entry" }).click();
    await expect(page.getByRole("button", { name: "Remove Dalisay" })).toHaveCount(0);
  });

  test("judges score the entry the organizer shows, and nothing else", async ({ page }) => {
    await openSession(page);
    await page.getByRole("button", { name: "Show first entry" }).click();
    await expect(heading(judge1)).toHaveText("Agila", REALTIME);
    await expect(heading(judge2)).toHaveText("Agila", REALTIME);
    // Judges can't pick entries themselves.
    await expect(judge2.getByRole("button", { name: /Bagwis/ })).toHaveCount(0);

    // The keypad accepts 11, but it's out of range: the judge is told straight away and can't submit it.
    await tapScore(judge1, "11");
    await expect(judge1.getByRole("alert").filter({ hasText: "above the maximum" })).toHaveText(
      "11 is above the maximum of 10. Clear it and type a lower score.",
    );
    await expect(judge1.getByRole("button", { name: "Submit score" })).toBeDisabled();
    await snap(judge1, "judge typed a score above the max");
    await judge1.getByRole("button", { name: "Clear" }).click();
    // Enter on a focused key presses that key, as on any button, rather than submitting.
    await judge1.getByRole("button", { name: "5", exact: true }).focus();
    await judge1.keyboard.press("Enter");
    await expect(judge1.getByRole("status", { name: "Score" })).toHaveText("5");
    await expect(judge1.getByRole("dialog")).toBeHidden();
    await judge1.getByRole("button", { name: "Clear" }).click();
    // The keypad itself, mid-score, meets WCAG 2.1 AA.
    await expectAccessible(judge1);

    await submitScore(judge2, "Agila", "9.25");
    await expect(heading(judge2)).toHaveText("Waiting for the next entry");
    await expect(live.locator("li[data-entry]", { hasText: "Agila" })).toContainText("9.25", REALTIME);
    // So does the public live results page, with scores on it.
    await expectAccessible(live);
    // The live results call judges by their first names.
    await expect(live.getByText("Ben", { exact: true }).first()).toBeVisible();
    await expect(live.getByText("Ben Torres")).toHaveCount(0);
    await expect(page.getByText("1 of 2 judges have scored. Waiting on Ana Cruz.")).toBeVisible(REALTIME);

    // Moving on before Ana has scored asks first, and Cancel leaves Agila on every screen.
    await page.getByRole("button", { name: "Next: Bagwis" }).click();
    const moveOn = page.getByRole("dialog");
    await expect(moveOn.getByRole("heading")).toHaveText("Move on to Bagwis?");
    await expect(moveOn).toContainText("Ana Cruz hasn't scored Agila yet.");
    await moveOn.getByRole("button", { name: "Cancel" }).click();
    await expect(heading(judge1)).toHaveText("Agila");
    // Ben has nothing to move on with either: with live scoring that is the organizer's alone.
    await expect(judge2.getByRole("region", { name: "Chair of the board of judges" })).toHaveCount(0);
    await expect(judge2.getByRole("button", { name: /^Next/ })).toHaveCount(0);
    await snap(judge2, "chair waiting for the next entry");
    await snap(page, "session tab, one judge in");
    await expectAccessible(judge2);
  });

  test("the LED wall follows the display settings", async ({ page, browser }) => {
    const led = await openDevice(browser, { viewport: { width: 1920, height: 1080 } });
    await led.goto(ledPath);
    expect(await ledBackground(led)).toBe("rgb(0, 255, 0)");

    await signInAsOrganizer(page, ORGANIZER.email, ORGANIZER.password);
    await page.goto(`${adminPath}?tab=led`);
    // Showing judges Agila put it on the LED wall too. Judges go by their first names there.
    await expect(led.getByText("Agila", { exact: true })).toBeVisible(REALTIME);
    await expect(led.getByText("Ana", { exact: true })).toBeVisible();
    await expect(led.getByText("Ben", { exact: true })).toBeVisible();
    await expect(led.getByText("Ana Cruz", { exact: true })).toHaveCount(0);
    // Only Ben has scored, so his 9.25 is both his score and the running average.
    await expect(led.getByText("9.25", { exact: true })).toHaveCount(2);
    // Agila's photo rises above the bar.
    await expect.poll(() => led.locator("img[data-entry-photo]").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);

    // What the audience's screens show of the judges is with the activity's settings; the wall's display, on its tab.
    await page.goto(`${adminPath}?tab=settings`);
    await page.getByRole("switch", { name: "Show scores only when every judge has scored" }).click();
    await expect(led.getByText("Scored", { exact: true })).toBeVisible(REALTIME);
    await expect(led.getByText("9.25", { exact: true })).toHaveCount(0);

    await page.goto(`${adminPath}?tab=led`);
    await page.getByLabel("Full screen").check();
    await expect.poll(() => ledBackground(led), REALTIME).toBe("rgb(11, 37, 69)");
    await expect(led.getByText("Scored", { exact: true })).toBeVisible();
    await expect(led.locator("img[data-entry-photo]")).toBeVisible();

    // Judges can be kept anonymous on the wall: no names or photos, a "?" each instead. Scores still show.
    await page.goto(`${adminPath}?tab=settings`);
    const anonymous = page.getByRole("switch", { name: "Keep judges anonymous" });
    await anonymous.click();
    await expect(led.getByText("Ana", { exact: true })).toHaveCount(0, REALTIME);
    await expect(led.getByText("Ben", { exact: true })).toHaveCount(0);
    await expect(led.locator("img:not([data-entry-photo])")).toHaveCount(0);
    await expect(led.getByText("Scored", { exact: true })).toBeVisible();
    // Not just hidden: the wall's page doesn't carry their names at all.
    await led.reload();
    await expect(led.getByText("Scored", { exact: true })).toBeVisible();
    expect(await led.content()).not.toMatch(/Ana|Cruz|Torres/);
    await anonymous.click();
    await expect(led.getByText("Ana", { exact: true })).toBeVisible(REALTIME);
    await led.context().close();
  });

  test("the organizer moves through the entries as the judges finish", async ({ page, browser }) => {
    await openSession(page);
    await submitScore(judge1, "Agila", "9.75");
    await expect(page.getByText("Every judge has scored Agila.")).toBeVisible(REALTIME);

    // Agila is on the full-screen LED wall with scores held: now every judge is in, so all show.
    const led = await openDevice(browser, { viewport: { width: 1920, height: 1080 } });
    await led.goto(ledPath);
    await expect(led.getByText("9.50", { exact: true })).toBeVisible();
    await expect(led.getByText("Scored", { exact: true })).toHaveCount(0);

    // The LED wall moves with the judges.
    await page.getByRole("button", { name: "Next: Bagwis" }).click();
    await expect(heading(judge1)).toHaveText("Bagwis", REALTIME);
    // Agila is fully scored, so the running order offers to show it again rather than to judge it.
    await expect(page.getByRole("region", { name: "Running order" }).getByRole("button", { name: "Show again Agila" })).toBeVisible();
    await expect(led.getByText("Bagwis", { exact: true })).toBeVisible(REALTIME);
    // Ana slips: 5.8 for 8.5. This event scores live, so a submitted score is final: there's no asking to correct it (that's
    // for events without live scoring, see deliberation.spec.ts).
    await submitScore(judge1, "Bagwis", "5.8", "5.80");
    await expect(judge1.getByRole("button", { name: "Ask to correct this score" })).toHaveCount(0);
    await expect(heading(judge2)).toHaveText("Bagwis", REALTIME);
    await submitScore(judge2, "Bagwis", "8.75");
    await expectAccessible(judge2);
    // Bagwis: (5.80 + 8.75) / 2.
    await expect(live.locator("li[data-entry]", { hasText: "Bagwis" })).toContainText("7.28", REALTIME);
    await expect(page.getByText("Every judge has scored Bagwis.")).toBeVisible(REALTIME);

    await expect(heading(judge2)).toHaveText("Waiting for the next entry");
    await snap(judge2, "chair after scoring");
    await page.getByRole("button", { name: "Next: Kidlat" }).click();
    await expect(heading(judge1)).toHaveText("Kidlat", REALTIME);
    await expect(led.getByText("Kidlat", { exact: true })).toBeVisible(REALTIME);
    await expect(page.getByText("Now judging: No. 3")).toBeVisible(REALTIME);
    await led.context().close();
    await submitScore(judge1, "Kidlat", "9", "9.00");
    await expect(heading(judge2)).toHaveText("Kidlat", REALTIME);
    await submitScore(judge2, "Kidlat", "9.5", "9.50");
    // The last score of the last entry: with live scoring every score is final, so judging ends by itself, with no one
    // to end it and nothing to reopen.
    await expect(page.getByRole("region", { name: "Judging has ended" })).toContainText("Every judge scored every entry, so it ended by itself.", REALTIME);

    await expect(live.locator("li[data-entry]", { hasText: "Kidlat" })).toContainText("9.50");

    // Averages: Agila 9.50, Kidlat 9.25, Bagwis 7.275 shown as 7.28.
    await expect.poll(() => boardOrder(live), REALTIME).toEqual(["Agila", "Kidlat", "Bagwis"]);
    await expect(live.locator("li[data-entry]").nth(0)).toContainText("Rank 1");
    await expect(live.locator("li[data-entry]").nth(2)).toContainText("7.28");
    await snap(page, "session tab, last entry done");
  });

  test("hiding ranks switches the public board to running order", async ({ page }) => {
    await signInAsOrganizer(page, ORGANIZER.email, ORGANIZER.password);
    // Ranks are with the activity's settings, on unless turned off; a toast says each change saved.
    await page.goto(`${adminPath}?tab=settings`);
    const toggle = page.getByRole("switch", { name: "Show ranks on the live results page" });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    // Judging has ended, so the live results check only every half minute: reloaded here rather than waited for.
    await toggle.click();
    await expect(page.getByText("Rankings are hidden on the live results page", { exact: true })).toBeVisible();
    await live.reload();
    await expect.poll(() => boardOrder(live), REALTIME).toEqual(["Agila", "Bagwis", "Kidlat"]);
    await toggle.click();
    await expect(page.getByText("Rankings are showing on the live results page", { exact: true })).toBeVisible();
    await live.reload();
    await expect.poll(() => boardOrder(live), REALTIME).toEqual(["Agila", "Kidlat", "Bagwis"]);
  });

  test("scoring can't be changed once judging has started", async ({ page }) => {
    await signInAsOrganizer(page, ORGANIZER.email, ORGANIZER.password);
    await page.goto(`${adminPath}?tab=settings`);
    const scoring = page.locator("dl");
    await expect(scoring).toContainText("Simple, scores from 1 to 10");
    await expect(scoring).toContainText("Results show2 decimal places");
    for (const field of ["Min score", "Max score", "Decimal places shown in results"]) await expect(page.getByLabel(field)).toHaveCount(0);
    await expect(page.getByRole("radio")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save details" })).toBeVisible();
  });

  test("the admin panel has a dark mode, remembered in this browser", async ({ page }) => {
    await signInAsOrganizer(page, ORGANIZER.email, ORGANIZER.password);
    await page.goto(`${adminPath}?tab=judges`);
    const toggle = page.getByRole("button", { name: "Dark mode" });
    const panel = page.locator("[data-admin-theme]");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(panel).toHaveCSS("background-color", "rgb(11, 23, 40)");
    await expectAccessible(page);
    await snap(page, "access tab, dark mode");

    await page.goto(`${adminPath}?tab=session`);
    await expect(panel).toHaveCSS("background-color", "rgb(11, 23, 40)");
    await expectAccessible(page);
    await snap(page, "session tab, dark mode");
  });

  test("the results PDF downloads with a report ID", async ({ page }) => {
    await signInAsOrganizer(page, ORGANIZER.email, ORGANIZER.password);
    await page.goto(`${adminPath}?tab=session`);
    // Every download is in one menu, which the desk offers once every score is in.
    const download = await exportFile(page, "Results (PDF)");
    expect(download.suggestedFilename()).toMatch(/^e2e-[a-z0-9]+-results\.pdf$/);
    expect(readFileSync(await download.path()).subarray(0, 5).toString()).toBe("%PDF-");
    // Drawn on the server's PDF worker, so it doesn't hold up the server's other requests.
    expect((await page.request.get(`${adminPath}/export`)).headers()["server-timing"]).toBe("pdf;desc=worker");

    // The second PDF: each judge's own score sheet, with their sign-off and the signatories.
    const sheets = await exportFile(page, "Judges' score sheets (PDF)");
    expect(sheets.suggestedFilename()).toMatch(/^e2e-[a-z0-9]+-judges-score-sheets\.pdf$/);
    expect(readFileSync(await sheets.path()).subarray(0, 5).toString()).toBe("%PDF-");
  });

  test("with every score in, judging ended by itself: the judges' screens close, and it can't be reopened", async ({ page }) => {
    await openSession(page);
    // No password asked, and nothing to reopen: every score is in, and each is final.
    await expect(page.getByRole("region", { name: "Judging has ended" })).toContainText("Every judge scored every entry, so it ended by itself.");
    await expect(page.getByRole("button", { name: "Reopen session" })).toHaveCount(0);
    // The desk turns into the results, right where the show ended: their downloads (each carries the report ID).
    const desk = page.getByRole("region", { name: "Judging has ended" });
    await expect(desk).not.toContainText("missing");
    await expect(desk).not.toContainText("Report ID");
    await expect(desk.getByRole("button", { name: "Export", exact: true })).toBeVisible();
    await expect(heading(judge1)).toHaveText("Judging has ended", REALTIME);
    await expect(heading(judge2)).toHaveText("Judging has ended", REALTIME);
    // The live results say it's over, and when, in place of "Live".
    await expect(live.getByText(/^Ended · \w{3} \d{1,2}, \d{4}/).first()).toBeVisible(REALTIME);

    // The running order says every entry was judged, with nothing left to judge.
    const order = page.getByRole("region", { name: "Running order" });
    await expect(order.getByText("Judged", { exact: true })).toHaveCount(3);
    await expect(order.getByText("Now judging", { exact: true })).toHaveCount(0);
    await expect(order.getByRole("button", { name: "Judge now" })).toHaveCount(0);

    // Entries can't change once judging has ended.
    await page.goto(`${adminPath}?tab=entries`);
    await expect(page.getByRole("note")).toHaveText("Judging has ended, so entries can't be changed.");
    await expect(page.getByLabel("Entry 1 name", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("listitem").filter({ hasText: "Agila" })).toContainText("2 scores");
    await expect(page.getByLabel("New entry 1 name")).toHaveCount(0);
  });


  test("the results download as CSV too", async ({ page }) => {
    await openSession(page);
    const csv = await exportFile(page, "Results (CSV)");
    expect(csv.suggestedFilename()).toMatch(/^e2e-[a-z0-9]+-results\.csv$/);
    const text = readFileSync(await csv.path(), "utf8");
    // What it is and its report ID, as on the PDF; a fingerprint of its rows; then the rows.
    expect(text.startsWith("\uFEFFActivity,")).toBe(true);
    expect(text).toMatch(/Report ID,LS-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}/);
    // Keyed by the server's secret, so only it can make one.
    expect(text).toMatch(/Fingerprint \(SHA-256\),k1-[0-9a-f]{64}/);
    expect(text).toContain("Rank,No.,Entry,Ana Cruz,Ben Torres,Average");

    // Anyone holding it (an accounting firm verifying the results, say) can check it at the address on the results sheet:
    // by its report ID, or every number on it by its CSV. A copy changed after it was downloaded is caught.
    const check = await page.context().newPage();
    await check.goto(`/verify/${livePath.split("/").pop()}`);
    await expect(check.getByRole("heading", { name: "Check a results sheet" })).toBeVisible();
    await check.getByLabel("Report ID").fill(text.match(/Report ID,(LS-[0-9A-F-]+)/)![1].toLowerCase());
    await check.getByRole("button", { name: "Check", exact: true }).click();
    const answer = (role: "status" | "alert") => check.locator("form").getByRole(role);
    await expect(answer("status")).toContainText("is the report ID of “Results”");
    await check.getByLabel("Report ID").fill("LS-0000-0000-0000");
    await check.getByRole("button", { name: "Check", exact: true }).click();
    await expect(answer("alert")).toContainText("isn't the report ID of any");
    await check.getByLabel("Or its CSV").setInputFiles(await csv.path());
    await check.getByRole("button", { name: "Check", exact: true }).click();
    await expect(answer("status")).toContainText("It matches “Results”");
    await check.getByLabel("Or its CSV").setInputFiles({ name: "changed.csv", mimeType: "text/csv", buffer: Buffer.from(text.replace("Agila", "Agila (edited)")) });
    await check.getByRole("button", { name: "Check", exact: true }).click();
    await expect(answer("alert")).toContainText("was changed after it was downloaded");
    // One from before fingerprints were keyed (plain SHA-256 of its rows) is checked only against itself: anyone could
    // have made it, so it's never matched against the results.
    const rows = text.slice(text.indexOf("\r\n\r\n") + 4, -2);
    const legacy = text.replace(/k1-[0-9a-f]{64}/, createHash("sha256").update(rows).digest("hex"));
    await check.getByLabel("Or its CSV").setInputFiles({ name: "older.csv", mimeType: "text/csv", buffer: Buffer.from(legacy) });
    await check.getByRole("button", { name: "Check", exact: true }).click();
    await expect(answer("alert")).toContainText("downloaded before fingerprints were signed");
    await expectAccessible(check);
    await check.close();

    // Each judge's scores, one row per entry.
    const scores = await exportFile(page, "Judges' scores (CSV)");
    expect(scores.suggestedFilename()).toMatch(/^e2e-[a-z0-9]+-judges-scores\.csv$/);
    expect(readFileSync(await scores.path(), "utf8")).toContain("Judge,No.,Entry,Score");
    await expectAccessible(page);
  });
  test("another organizer can't see or export this activity", async ({ page }) => {
    await signInAsOrganizer(page, OTHER.email, OTHER.password);
    await expect(page.getByRole("link", { name: NAME })).toHaveCount(0);
    await page.goto(adminPath);
    await expect(page.getByRole("heading", { name: "This page doesn't exist" })).toBeVisible();
    expect((await page.request.get(`${adminPath}/export`)).status()).toBe(404);
  });

  test("the super admin follows an organizer's activity but can't open it", async ({ page }) => {
    await signInAsSuperAdmin(page);
    // The super admin's list is for watching shows: who runs it, whether it's live, how many scores are in.
    await expect(page.getByText("No activities yet")).toHaveCount(0);
    const theirs = page.getByRole("region", { name: "Organizers' activities", exact: true });
    const row = theirs.getByRole("row").filter({ hasText: NAME });
    await expect(row).toContainText(ORGANIZER.name);
    await expect(row).toContainText("Ended");
    await expect(row).toContainText("6 of 6");
    await expect(page.getByRole("link", { name: NAME })).toHaveCount(0);

    // Not openable or exportable by address either.
    await page.goto(`${adminPath}?tab=settings`);
    await expect(page.getByRole("heading", { name: "This page doesn't exist" })).toBeVisible();
    expect((await page.request.get(`${adminPath}/export`)).status()).toBe(404);

    // The organizer's page lists it by name, without a link.
    await page.goto("/admin/organizers");
    await page.getByRole("link", { name: ORGANIZER.name }).click();
    await expect(page.getByRole("listitem").filter({ hasText: NAME })).toBeVisible();
    await expect(page.getByRole("link", { name: NAME })).toHaveCount(0);
  });

  test("resetting scores, with the password, starts judging over with the same judges, then the activity is deleted", async ({ page }) => {
    await signInAsOrganizer(page, ORGANIZER.email, ORGANIZER.password);
    await page.goto(`${adminPath}?tab=settings`);

    // It can't be undone, so it asks for the organizer's password.
    await page.getByRole("button", { name: "Reset scores" }).click();
    let dialog = page.getByRole("dialog");
    await dialog.getByLabel("Your password").fill("not-the-password");
    await dialog.getByRole("button", { name: "Reset scores" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await dialog.getByLabel("Your password").fill(ORGANIZER.password);
    await dialog.getByRole("button", { name: "Reset scores" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("link", { name: "Not started" })).toBeVisible();
    // Every judge is signed out, even one who didn't sign out on their device: they sign in again for the next run.
    await expect(heading(judge1)).toHaveText("Judge sign-in", REALTIME);
    await expect(judge1.getByRole("status").filter({ hasText: "signed out" })).toHaveText(
      "You were signed out because the organizer reset the scores. Sign in again to judge.",
    );
    // Their devices are gone, not just signed out: neither judge has one now. The panel stays as it was: the same judges
    // score again.
    await page.goto(`${adminPath}?tab=judges`);
    await expect(page.getByText("No device approved", { exact: true })).toHaveCount(2);
    await expect(page.getByRole("note")).toContainText("The scores were reset, but judging has started before");
    await expect(page.getByLabel("Add a judge")).toHaveCount(0);
    // The running order can change again.
    await page.goto(`${adminPath}?tab=entries`);
    await expect(page.getByRole("button", { name: "Move Agila down" })).toBeEnabled();

    // Deleting the activity is in Settings too; on the live site it's the only test-free way, once the session has ended.
    await page.goto(`${adminPath}?tab=settings`);
    await page.getByRole("button", { name: "Delete activity" }).click();
    dialog = page.getByRole("dialog");
    // A test site's own tool (deleting mid-session too), which asks for the name: a real site asks for the password.
    await dialog.getByRole("textbox").fill(NAME);
    await dialog.getByRole("button", { name: "Delete activity" }).click();
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("link", { name: NAME })).toHaveCount(0);
  });

  test("the super admin deletes organizer accounts", async ({ page }) => {
    await signInAsSuperAdmin(page);
    for (const organizer of [ORGANIZER, OTHER]) {
      await page.goto("/admin/organizers");
      await page.getByRole("link", { name: organizer.name }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(organizer.name);
      await page.getByRole("button", { name: "Delete organizer" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Your password").fill(ADMIN_PASSWORD);
      await dialog.getByRole("button", { name: "Delete organizer" }).click();
      await expect(page).toHaveURL(/\/admin\/organizers$/);
      await expect(page.getByRole("link", { name: organizer.name })).toHaveCount(0);
    }
  });
});
