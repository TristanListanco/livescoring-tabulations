import { readFileSync } from "node:fs";
import { devices, expect, test, type Page } from "@playwright/test";
import { ADMIN_PASSWORD, chairIntro, deleteActivityNamed, expectAccessible, exportFile, judgeCodes, lacksMigration051, openJudgeLink, SAVED, livePathOf, signInAsSuperAdmin, snap, submitScore, tapScore, fillEntries, pickScoring } from "./helpers";

// An event without live scoring, scored to three decimal places. The audience sees no scores until the judges have
// deliberated and signed, and there's no LED wall; a judge corrects their own score, saying why, until they sign.
// Ana judges on a phone and draws her signature; Ben, the chair, judges on a laptop without a touchscreen and ticks (Sgd.).
const NAME = `E2E Deliberation ${Date.now().toString(36)}`;
const REALTIME = { timeout: 20_000 };

let adminPath = "";
let livePath = "";
let codes: string[] = [];
let ana: Page;
let ben: Page;

const pairingCode = async (judge: Page) =>
  (await judge.locator("p").filter({ hasText: /^Pairing code [A-Z0-9]{4}$/ }).textContent())!.replace("Pairing code ", "");

test.describe.serial("deliberation", () => {
  test.beforeAll(async ({ browser }) => {
    ana = await (await browser.newContext({ ...devices["Pixel 7"] })).newPage();
    ben = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  });

  test.afterAll(async () => {
    await ana?.context().close();
    await ben?.context().close();
    await deleteActivityNamed(NAME);
  });

  test("the organizer sets up an event without live scoring, scored to three decimal places", async ({ page }) => {
    await signInAsSuperAdmin(page);
    await page.goto("/admin/new");
    await page.getByLabel("Name", { exact: true }).fill(NAME);
    // When the results go out starts unpicked: this one after a deliberation.
    await expect(page.getByRole("radio", { name: /^After a deliberation/ })).not.toBeChecked();
    await expect(page.getByRole("radio", { name: /^Live results/ })).not.toBeChecked();
    await pickScoring(page, { decimals: "3 decimal places", live: false });
    // Judges seeing the ranking while they deliberate is offered, and off unless ticked (it's turned on later, in Settings).
    await expect(page.getByRole("checkbox", { name: /Judges see the overall ranking while they deliberate/ })).not.toBeChecked();
    await page.getByRole("button", { name: "Remove judge 3" }).click();
    await page.getByLabel("Judge 1 first name").fill("Ana");
    await page.getByLabel("Judge 1 last name").fill("Cruz");
    await page.getByLabel("Judge 2 first name").fill("Ben");
    await page.getByLabel("Judge 2 last name").fill("Torres");
    await page.getByRole("radio", { name: "Chair of the board of judges: judge 2" }).check();
    await fillEntries(page, ["Agila", "Bagwis"]);
    await page.getByLabel("Signatory 1 full name").fill("Maria Reyes");
    await page.getByRole("checkbox", { name: /I have their consent/ }).check();
    await page.getByRole("button", { name: "Create activity" }).click();
    await expect(page).toHaveURL(/\/admin\/[0-9a-f-]{36}$/, { timeout: 20_000 });

    adminPath = new URL(page.url()).pathname;
    codes = await judgeCodes(page);
    expect(codes).toHaveLength(2);
    // Settings says so, and it can still change before the session starts.
    await page.goto(`${adminPath}?tab=settings`);
    await expect(page.getByRole("switch", { name: "Show scores live" })).toHaveAttribute("aria-checked", "false");
    // So can the decimal places judges score with, until the session starts: changed and changed back, saved each time.
    const places = page.getByRole("group", { name: "Judges score with" });
    await expect(places.getByRole("radio", { name: /^3 decimal places/ })).toBeChecked();
    await places.getByRole("radio", { name: /^2 decimal places/ }).check();
    await page.getByRole("button", { name: "Save decimal places" }).click();
    await expect(page.getByText("Decimal places saved", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^(Save decimal places|Saving…)$/ })).toHaveCount(0);
    await places.getByRole("radio", { name: /^3 decimal places/ }).check();
    await page.getByRole("button", { name: "Save decimal places" }).click();
    // Gone under either name: saved and the page refreshed, not just "Saving…" (leaving then could cancel the save).
    await expect(page.getByRole("button", { name: /^(Save decimal places|Saving…)$/ })).toHaveCount(0);
    await page.goto(`${adminPath}?tab=session`);
    await expect(page.getByText(/Live scoring is off, so the judges deliberate and sign before the results show/)).toBeVisible();
    // Its results go out as the PDF: the desk offers the private tally, never the live results.
    await expect(page.getByRole("link", { name: "Open the private tally" }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Open live results" })).toHaveCount(0);
    livePath = await livePathOf(adminPath.split("/").pop()!);
  });

  test("judges score to three places, a judge changes their own score before the deliberation, and the audience sees no scores", async ({ page }) => {
    await signInAsSuperAdmin(page);
    for (const [judge, code, name] of [
      [ana, codes[0], "Ana Cruz"],
      [ben, codes[1], "Ben Torres"],
    ] as const) {
      await openJudgeLink(judge, code, { keepChairIntro: true });
      const pairing = await pairingCode(judge);
      await page.goto(`${adminPath}?tab=judges`);
      await page.getByRole("button", { name: `Approve ${name}’s device ${pairing}` }).click();
      await expect(judge.getByRole("heading", { level: 1 })).toHaveText("Waiting for the organizer to start", REALTIME);
    }
    // No LED wall without live scoring: no tab for it, and a link to one opens the activity's usual tab.
    await expect(page.getByRole("navigation", { name: "Activity sections" }).first().getByRole("link", { name: "LED wall" })).toHaveCount(0);
    await page.goto(`${adminPath}?tab=led`);
    await expect(page.getByRole("link", { name: "Judges", exact: true }).first()).toHaveAttribute("aria-current", "page");
    await page.goto(`${adminPath}?tab=session`);
    await page.getByRole("button", { name: "Start session" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Start session" }).click();
    // Without live scoring it's judging, not live: the header says so, in its own colour.
    await expect(page.getByRole("link", { name: "Judging", exact: true })).toBeVisible();
    // Ben, the chair, moves the judges from entry to entry: as judging starts, each judge is told so, once.
    await expect(chairIntro(ana)).toHaveAccessibleName("Ben Torres moves to each entry", REALTIME);
    await expect(chairIntro(ben)).toHaveAccessibleName("You move to each entry", REALTIME);
    for (const judge of [ana, ben]) await chairIntro(judge).getByRole("button", { name: "Got it" }).click();
    await ana.reload();
    await expect(ana.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(chairIntro(ana)).toHaveCount(0);
    await page.getByRole("button", { name: "Show first entry" }).click();

    await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Agila", REALTIME);
    await expect(ana.getByText("Score from 1 to 10, up to 3 decimal places.")).toBeVisible();
    // A note on the entry, kept for the judge (and the organizer), saved as it's typed: without live scoring, it's
    // there to look back on in the deliberation. On a phone the box is open from the start.
    await ana.getByLabel("Your notes on Agila").fill("Clever use of local materials.");
    await expect(ana.getByText("Saved", { exact: true })).toBeVisible();
    const rescores = !(await lacksMigration051());
    await (rescores ? submitScore(ana, "Agila", "8.125") : submitScore(ana, "Agila", "8.25", "8.250"));
    await expect(ben.getByRole("heading", { level: 1 })).toHaveText("Agila", REALTIME);

    // Ana changes 8.125 to 8.25 herself while Ben is still typing his own score: before the deliberation, with no reason
    // asked, and it isn't a correction.
    await tapScore(ben, "9.5");
    if (rescores) {
      await ana.getByRole("button", { name: "Change this score" }).click();
      await expect(ana.getByText("Changing your score", { exact: true })).toBeVisible();
      await tapScore(ana, "8.25");
      await ana.getByRole("button", { name: "Review change" }).click();
      const change = ana.getByRole("dialog", { name: "Change your score for Agila?" });
      await expect(change).toContainText("8.125");
      await expect(change).toContainText("8.250");
      await change.getByRole("button", { name: "Change score" }).click();
      await expect(ana.getByText("Your score for Agila is changed.")).toBeVisible(REALTIME);
    }
    await expect(page.getByRole("region", { name: "Score corrections" })).toHaveCount(0);
    // The desk's page doesn't carry the scores for the browser to read: only which judge has scored which entry.
    const desk = await (await page.request.get(`${adminPath}?tab=session`)).text();
    expect(desk).not.toMatch(/value\\?"\s*:\s*8\.(125|25)\b/);
    expect(desk).toMatch(/scored\\?"\s*:\s*\[/);

    // No one else is asked: Ben scores without a vote landing on his screen.
    await ben.getByRole("button", { name: "Submit score" }).click();
    await ben.getByRole("dialog").getByRole("button", { name: "Submit", exact: true }).click();
    await expect(ben.getByRole("status").filter({ hasText: "Saved" })).toHaveText("Saved 9.500 for Agila", SAVED);
    await expect(ben.getByRole("dialog", { name: /asks to change their score/ })).toHaveCount(0);

    // The audience sees the entries and which judges have scored them, but no scores: the server doesn't send them.
    const audience = await (await page.context().browser()!.newContext()).newPage();
    await audience.goto(livePath);
    await expect(audience.getByText("A tick shows each score that’s in. The scores themselves show here once the judges have deliberated and signed.")).toBeVisible();
    const agila = audience.locator("li[data-entry]", { hasText: "Agila" });
    await expect(agila).toContainText("2 of 2");
    await expect(agila.getByText("scored", { exact: true })).not.toHaveCount(0);
    await expect(audience.locator("li[data-entry]", { hasText: "Bagwis" })).toContainText("0 of 2");
    await expect(audience.getByText(/^2 of 4 scores in$/)).toBeVisible();
    // Not one value: no 8.125, nor the corrected score, nor any other number with decimal places.
    await expect(audience.getByText(/\d\.\d{3}/)).toHaveCount(0);
    await expectAccessible(audience);
    await audience.goto(livePath.replace("/live/", "/led/"));
    await expect(audience.getByRole("heading", { name: "This page doesn’t exist" })).toBeVisible();

    // Without live scoring, Ben, the chair, moves on from his own screen, as the organizer can from the desk. Ana can't.
    await expect(ana.getByRole("button", { name: /^Next/ })).toHaveCount(0);
    const chairControls = ben.getByRole("region", { name: "Chair of the board of judges" });
    await expect(chairControls.getByRole("status")).toHaveText("Every judge has scored Agila.", REALTIME);
    await chairControls.getByRole("button", { name: "Next: Bagwis" }).click();
    await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Bagwis", REALTIME);
    await submitScore(ana, "Bagwis", "7.75", "7.750");
    await expect(ben.getByRole("heading", { level: 1 })).toHaveText("Bagwis", REALTIME);
    await submitScore(ben, "Bagwis", "8", "8.000");

    // Every entry scored: the desk offers the deliberation, not the end of the session. So does the chair's screen.
    const controls = page.getByRole("group", { name: "Show controls" });
    await expect(controls.getByRole("button", { name: "Start deliberation" })).toBeVisible(REALTIME);
    await expect(page.getByRole("button", { name: "End session" })).toHaveCount(0);
    // No results PDF until the judges have signed.
    expect((await page.request.get(`${adminPath}/export`)).status()).toBe(409);
    const chair = ben.getByRole("region", { name: "Chair of the board of judges" });
    await chair.getByRole("button", { name: "Start deliberation" }).click();
    await ben.getByRole("dialog", { name: "Start the deliberation?" }).getByRole("button", { name: "Start deliberation" }).click();
    await expect(page.getByRole("heading", { name: "Deliberation" })).toBeVisible(REALTIME);
    await audience.context().close();
  });

  test("in the deliberation a tie in the ranking is broken by a judge correcting a score, saying why", async () => {
    await expect(ben.getByRole("heading", { level: 1 })).toHaveText("Deliberation", REALTIME);
    // Ben corrects his Bagwis score from the list of every entry: 10 ties Bagwis with Agila for 1st (8.875 each). In the
    // deliberation a reason is picked from the list, or typed under Other, whether or not Settings asks for the list.
    await ben.getByRole("button", { name: "Correct this score for Bagwis" }).click();
    await expect(ben.getByRole("heading", { level: 1 })).toHaveText("Bagwis");
    await tapScore(ben, "10");
    await ben.getByRole("button", { name: "Review correction" }).click();
    const fix = ben.getByRole("dialog", { name: "Change your score for Bagwis?" });
    await fix.getByRole("group", { name: "Why does it need correcting?" }).getByRole("radio", { name: "Other reason" }).check();
    await fix.getByLabel("Your reason").fill("Meant 10, not 8.");
    await fix.getByRole("button", { name: "Change score" }).click();
    await expect(ben.getByRole("heading", { level: 1 })).toHaveText("Deliberation");
    await expect(ben.getByText("Corrected from 8.000.")).toBeVisible(REALTIME);

    // Every judge sees the tie at the top of their deliberation, and how it's broken: by a corrected score, not by
    // placing them. Nobody signs until it is.
    const tie = ana.getByRole("heading", { name: "Tie for 1st", exact: true });
    await expect(tie).toBeVisible(REALTIME);
    await expect(
      ana.getByText("Agila and Bagwis have the same average. A judge breaks the tie by correcting their score for one of them, saying why. Nobody signs until it’s broken."),
    ).toBeVisible();
    // Two judges, averages to two places: a score has to move 0.02 to move an average.
    await expect(ana.getByText("A change of 0.020 or more moves the average", { exact: false })).toBeVisible();
    await expect(ana.getByRole("button", { name: /^Move / })).toHaveCount(0);
    await expect(ana.getByRole("status").filter({ hasText: "A tie in the ranking isn’t broken yet" })).toBeVisible();
    await expectAccessible(ana);

    // Ana corrects Agila by too little: 8.250 to 8.260 averages 8.88, as Bagwis's 8.875 shows. She's told so; it stays.
    const correctAgila = async (score: string) => {
      await ana.getByRole("button", { name: "Correct your score for Agila" }).click();
      await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Agila");
      await tapScore(ana, score);
      await ana.getByRole("button", { name: "Review correction" }).click();
      const dialog = ana.getByRole("dialog", { name: "Change your score for Agila?" });
      // A tied entry's reasons start with the tie's own.
      const reasons = dialog.getByRole("group", { name: "Why does it need correcting?" }).getByRole("radio");
      await expect(reasons.first()).toHaveAccessibleName("I compared it again with the entry it was tied with.");
      await reasons.first().check();
      await dialog.getByRole("button", { name: "Change score" }).click();
      await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Deliberation");
    };
    await correctAgila("8.26");
    await expect(ana.getByRole("status").filter({ hasText: "Changed. Agila is still level with Bagwis for 1st" })).toHaveText(
      "Changed. Agila is still level with Bagwis for 1st: their averages are the same to 2 decimal places. A change of 0.020 or more moves the average.",
    );
    await expect(tie).toBeVisible();

    // Then by enough: 8.300 averages 8.90. The tie goes from every judge's screen, and they can sign.
    await correctAgila("8.3");
    await expect(tie).toHaveCount(0, REALTIME);
    await expect(ben.getByRole("heading", { name: "Tie for 1st", exact: true })).toHaveCount(0, REALTIME);
    await expect(ben.getByRole("checkbox", { name: /I’ve reviewed my scores and sign off on them/ })).toBeVisible();
  });

  test("the organizer can let the judges see the overall ranking while they deliberate", async ({ page }) => {
    // Off unless the organizer says so: each judge sees only their own scores.
    await expect(ana.getByRole("region", { name: "Overall ranking" })).toHaveCount(0);
    await signInAsSuperAdmin(page);
    await page.goto(`${adminPath}?tab=settings`);
    await page.getByRole("switch", { name: "Judges see the overall ranking while they deliberate" }).click();
    await expect(page.getByText("Judges see the ranking while they deliberate", { exact: true })).toBeVisible();

    // Rank, entry and average, the tie broken by Ana's corrected score. Never another judge's score.
    const ranking = ana.getByRole("region", { name: "Overall ranking" });
    await expect(ranking).toBeVisible(REALTIME);
    const places = ranking.getByRole("listitem");
    await expect(places).toHaveCount(2);
    await expect(places.nth(0)).toContainText(/1st\s*No\. 1 Agila\s*8\.90/);
    await expect(places.nth(1)).toContainText(/2nd\s*No\. 2 Bagwis\s*8\.88/);
    await expect(ranking).not.toContainText("Torres");
    await expect(ben.getByRole("region", { name: "Overall ranking" })).toBeVisible(REALTIME);
    await expectAccessible(ana);
  });

  test("while the judges deliberate, no entry can be added: no one could score it", async ({ page }) => {
    await signInAsSuperAdmin(page);
    await page.goto(`${adminPath}?tab=entries`);
    await expect(page.getByRole("note")).toHaveText("The judges are deliberating, so no entries can be added. Names can still be corrected.");
    await expect(page.getByLabel("New entry 1 name")).toHaveCount(0);
  });

  test("each judge reviews their scores and signs, then the organizer signs the results to end it", async ({ page }) => {
    // Ana reviews: every entry with her score, her correction, and her notes.
    await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Deliberation", REALTIME);
    const scores = ana.getByRole("list", { name: "Your scores" });
    await expect(scores.getByRole("listitem")).toHaveCount(2);
    await expect(scores.getByRole("listitem").first()).toContainText("8.300");
    await expect(scores.getByRole("listitem").first()).toContainText("Corrected from 8.260");
    await expect(ana.getByRole("button", { name: "Correct this score for Bagwis" })).toBeVisible();

    // On her phone she draws her signature.
    const sign = ana.getByRole("button", { name: "Sign", exact: true });
    await expect(sign).toBeDisabled();
    const pad = ana.getByRole("img", { name: "Signature box" });
    await pad.scrollIntoViewIfNeeded();
    const box = (await pad.boundingBox())!;
    await ana.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.7);
    await ana.mouse.down();
    for (let i = 1; i <= 12; i++) await ana.mouse.move(box.x + box.width * (0.1 + i * 0.06), box.y + box.height * (0.7 - (i % 2) * 0.3));
    await ana.mouse.up();
    // The screen as it is, not the whole page: a full-page capture briefly resizes the emulated phone, which takes its
    // touchscreen with it, and the signature box would give way to the checkbox.
    await test.info().attach("deliberation signature drawn", { body: await ana.screenshot(), contentType: "image/png" });
    await sign.click();
    await expect(ana.getByRole("status").filter({ hasText: "You’ve signed." })).toContainText("1 of 2 judges have signed.", REALTIME);
    await expect(ana.getByRole("img", { name: "Your signature" })).toBeVisible();
    // Signed, her scores stand: nothing left to correct.
    await expect(ana.getByRole("button", { name: /^Correct this score/ })).toHaveCount(0);

    // The desk has no tie left to show; there's no End session button: the organizer signs the results instead.
    await signInAsSuperAdmin(page);
    await page.goto(`${adminPath}?tab=session`);
    await expect(page.getByRole("status").filter({ hasText: "of 2 judges have signed" })).toHaveText("1 of 2 judges have signed", REALTIME);
    // The organizer sees each correction with its reason, but not the scores: those stay private until they sign.
    const corrections = page.getByRole("region", { name: "Score corrections" });
    await corrections.getByText("3 settled").click();
    await expect(corrections).toContainText("Ben Torres, No. 2 Bagwis. Meant 10, not 8.");
    await expect(corrections).not.toContainText("8.000 to 10.000");
    await expect(page.getByRole("list", { name: "Ties in the ranking" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "End session" })).toHaveCount(0);

    // Ben's laptop has no touchscreen: he ticks (Sgd.).
    await expect(ben.getByRole("heading", { level: 1 })).toHaveText("Deliberation", REALTIME);
    await expect(ben.getByRole("img", { name: "Signature box" })).toHaveCount(0);
    await ben.getByRole("checkbox", { name: /I’ve reviewed my scores and sign off on them/ }).check();
    await ben.getByRole("button", { name: "Sign", exact: true }).click();
    await expect(ben.getByRole("status").filter({ hasText: "You’ve signed." })).toBeVisible(REALTIME);

    // Everyone has signed: the results come up over the desk, and stay until the organizer signs them.
    const final = page.getByRole("dialog", { name: "Every judge has signed" });
    await expect(final).toBeVisible(REALTIME);
    await page.keyboard.press("Escape");
    await expect(final).toBeVisible();
    await expect(final.getByRole("row").nth(1)).toContainText("Agila");
    await expect(final.getByRole("row").nth(2)).toContainText("Bagwis");
    await expect(final.getByRole("list", { name: "Ties the chair broke" })).toHaveCount(0);
    await expectAccessible(page);
    await snap(page, "organizer signs the results");
    const end = final.getByRole("button", { name: "Sign and end the session" });
    await expect(end).toBeDisabled();
    await final.getByRole("checkbox", { name: /I’ve checked the results and sign them/ }).check();
    await final.getByLabel("Your password").fill(ADMIN_PASSWORD);
    await end.click();
    await expect(page.getByRole("heading", { name: "Judging has ended" })).toBeVisible(REALTIME);
    await expect(final).toBeHidden();

    await page.goto(livePath);
    const agila = page.locator("li[data-entry]", { hasText: "Agila" });
    await expect(agila).toContainText("8.300");
    // (8.300 + 9.500) / 2.
    await expect(agila).toContainText("8.90");

    await page.goto(`${adminPath}?tab=session`);
    // Signed off, the desk ranks the results in place of the running order, the top three highlighted.
    const ranked = page.getByRole("list", { name: "Results", exact: true }).getByRole("listitem");
    await expect(ranked.first()).toContainText(/No\. 1 Agila\s*8\.90$/);
    await expect(ranked.first()).toHaveAttribute("data-podium", "true");
    await expect(page.getByRole("heading", { name: /^Running order/ })).toHaveCount(0);
    const download = await exportFile(page, "Results (PDF)");
    expect(readFileSync(await download.path()).subarray(0, 5).toString()).toBe("%PDF-");
    // Ana's note downloads beside the results, as a PDF of its own.
    const notesPdf = await exportFile(page, "Judges’ notes (PDF)");
    expect(notesPdf.suggestedFilename()).toMatch(/judges-notes\.pdf$/);
    expect(readFileSync(await notesPdf.path()).subarray(0, 5).toString()).toBe("%PDF-");
  });

  test("the organizer can deliberate again, with their password", async ({ page }) => {
    await signInAsSuperAdmin(page);
    await page.goto(`${adminPath}?tab=session`);
    await expect(page.getByRole("button", { name: "Reopen session" })).toHaveCount(0);
    await page.getByRole("button", { name: "Redeliberate" }).click();
    const again = page.getByRole("dialog", { name: "Deliberate again?" });
    await again.getByLabel("Your password").fill(ADMIN_PASSWORD);
    await again.getByRole("button", { name: "Redeliberate" }).click();
    // Everyone signs again: the judges' signatures are cleared, and their screens go back to their scores.
    await expect(page.getByRole("status").filter({ hasText: "of 2 judges have signed" })).toHaveText("0 of 2 judges have signed", REALTIME);
    await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Deliberation", REALTIME);
    await expect(ana.getByRole("button", { name: "Sign", exact: true })).toBeVisible();
    // The results come off the live results page until the session ends again.
    await page.goto(livePath);
    await expect(page.getByText("A tick shows each score that’s in.", { exact: false })).toBeVisible();
  });
});
