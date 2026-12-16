import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { ADMIN_PASSWORD, deleteActivityNamed, expectNoSideScroll, exportFile, fillEntries, openJudgeLink, screenPath, signInAsSuperAdmin, snap, submitScore, supabaseAdmin, tapScore } from "./helpers";

// An event judged in parts, each scored its own way. Set up in the form: Presentation 60% by criteria (Content 60,
// Delivery 40), Other matter 20% and Q&A 20% each scored 1 to 10. Its score is the weighted total out of 100 (85 of 100,
// 8 and 6 make 51 + 16 + 12 = 79), and the results show each part's points beside it. Entry by entry, a judge scores
// the entry shown on every part before the next. Set up directly: Presentation 80% and Other matter 20%, judged part by
// part, the desk putting one part on judges' screens at a time; in the deliberation a judge reviews, and corrects,
// their scores a part at a time.

const api = supabaseAdmin()!;
const RUN = Date.now().toString(36);
const NAME = `E2E Event parts ${RUN}`;
const REALTIME = { timeout: 20_000 };

// Part by part, deliberated: set up directly, scored, for the desk's part picker and the review.
const byPart = { id: randomUUID(), publicId: randomBytes(5).toString("hex"), name: `E2E Event parts by part ${RUN}` };
const round = { parts: randomUUID(), presentation: randomUUID(), other: randomUUID() };
const judge = randomUUID();
const entry = { agila: randomUUID(), bagwis: randomUUID() };
const CODE = `P${RUN.toUpperCase().replace(/[^A-Z2-9]/g, "X").slice(-5).padStart(5, "X")}`;

async function rest(path: string, body: unknown, method = "POST") {
  const response = await fetch(`${api.url}/rest/v1/${path}`, {
    method,
    headers: { ...api.headers, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(body),
  });
  expect(response.ok, await response.text()).toBe(true);
}
async function read<T>(path: string): Promise<T> {
  return (await fetch(`${api.url}/rest/v1/${path}`, { headers: api.headers })).json() as Promise<T>;
}

/** The part a judge's screen is on, from its strip of parts. */
const partInHand = (j: Page) => j.getByRole("navigation", { name: "Parts" }).locator('[aria-current="step"]');

test.afterAll(async () => {
  await deleteActivityNamed(NAME);
  await fetch(`${api.url}/rest/v1/activities?id=eq.${byPart.id}`, { method: "DELETE", headers: api.headers });
});

test("an event judged in three parts entry by entry, one by criteria: each part scored, the results its points and the total", async ({ page, browser }) => {
  test.slow();
  await signInAsSuperAdmin(page);
  await page.goto("/admin/new");
  await page.getByLabel("Name", { exact: true }).fill(NAME);
  await page.getByRole("checkbox", { name: /^Judge in parts/ }).check();
  await page.getByLabel(`Name of part 1 of ${NAME}`).fill("Presentation");
  await page.getByLabel(`Name of part 2 of ${NAME}`).fill("Other matter");
  await page.getByRole("button", { name: `Add a part to ${NAME}` }).click();
  await page.getByLabel(`Name of part 3 of ${NAME}`).fill("Q&A");
  await page.getByLabel(`Share of the event’s score for ${NAME} · Presentation`).fill("60");
  await page.getByLabel(`Share of the event’s score for ${NAME} · Other matter`).fill("20");
  await page.getByLabel(`Share of the event’s score for ${NAME} · Q&A`).fill("20");
  // Presentation by criteria, under its own Scoring; the other two keep simple scoring, 1 to 10.
  const presentation = `${NAME} · Presentation`;
  await page.locator("summary", { hasText: `Scoring for ${presentation}` }).click();
  await page.getByRole("group", { name: `${presentation}: Method` }).getByRole("radio", { name: "Criteria" }).check();
  await page.getByLabel(`${presentation}: Criterion 1 name`).fill("Content");
  await page.getByLabel(`${presentation}: Criterion 1 Max points`).fill("60");
  await page.getByLabel(`${presentation}: Criterion 2 name`).fill("Delivery");
  await page.getByLabel(`${presentation}: Criterion 2 Max points`).fill("40");
  await expect(page.getByRole("group", { name: "Judging order" }).getByRole("radio", { name: /^Entry by entry/ })).toBeChecked();
  await page.getByRole("radio", { name: /^Live results/ }).check();
  await page.getByRole("button", { name: "Remove judge 3" }).click();
  await page.getByRole("button", { name: "Remove judge 2" }).click();
  await page.getByLabel("Judge 1 first name").fill("Ana");
  await page.getByLabel("Judge 1 last name").fill("Cruz");
  await fillEntries(page, ["Agila", "Bagwis"]);
  await page.getByLabel("Signatory 1 full name").fill("Maria Reyes");
  await page.getByRole("checkbox", { name: /I have their consent/ }).check();
  await expectNoSideScroll(page);
  await page.getByRole("button", { name: "Create activity" }).click();
  await expect(page).toHaveURL(/\/admin\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  const adminPath = new URL(page.url()).pathname;
  const id = adminPath.split("/").pop()!;

  // Its parts are kept as the pageant's are: under one row worth the whole score, judged entry by entry.
  const rounds = await read<{ name: string; weight: number; parent_id: string | null; candidate_order: boolean; scoring_mode: string }[]>(
    `rounds?activity_id=eq.${id}&select=name,weight,parent_id,candidate_order,scoring_mode&order=position`,
  );
  const container = rounds.find((r) => r.parent_id === null)!;
  expect(container.candidate_order).toBe(true);
  expect(rounds.filter((r) => r.parent_id !== null).map((r) => [r.name, Number(r.weight), r.scoring_mode])).toEqual([
    ["Presentation", 60, "criteria"],
    ["Other matter", 20, "simple"],
    ["Q&A", 20, "simple"],
  ]);

  const code = (await page.locator("p").filter({ hasText: /^Judge code [A-Z0-9]{6}$/ }).first().textContent())!.replace("Judge code ", "");
  const ana = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
  await openJudgeLink(ana, code);
  const pairing = (await ana.locator("p").filter({ hasText: /^Pairing code [A-Z0-9]{4}$/ }).textContent())!.replace("Pairing code ", "");
  await page.goto(`${adminPath}?tab=judges`);
  await page.getByRole("button", { name: `Approve Ana Cruz’s device ${pairing}` }).click();
  await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Waiting for the organizer to start", REALTIME);

  await page.goto(`${adminPath}?tab=session`);
  const livePath = await screenPath(page, "Open live results");
  await page.getByRole("button", { name: "Start session" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start session" }).click();
  await expect(page.getByRole("heading", { name: "Judged entry by entry" })).toBeVisible(REALTIME);
  await page.getByRole("button", { name: "Show first entry", exact: true }).click();

  // Ana scores Agila's Presentation on its criteria, and her screen moves on to each other part by itself.
  const scoreEntry = async (name: string, [content, delivery, other, qa]: string[]) => {
    await expect(ana.getByRole("heading", { level: 1 })).toHaveText(name, REALTIME);
    await expect(partInHand(ana)).toHaveText("Presentation", REALTIME);
    await expect(ana.getByRole("button", { name: /^Content/ })).toHaveAttribute("aria-pressed", "true");
    await expectNoSideScroll(ana);
    await tapScore(ana, content);
    await ana.getByRole("button", { name: "Next: Delivery" }).click();
    await tapScore(ana, delivery);
    await ana.getByRole("button", { name: "Submit score" }).click();
    await ana.getByRole("dialog").getByRole("button", { name: "Submit", exact: true }).click();
    await expect(partInHand(ana)).toHaveText("Other matter", REALTIME);
    await submitScore(ana, name, other, `${other}.00`);
    await expect(partInHand(ana)).toHaveText("Q&A", REALTIME);
    await submitScore(ana, name, qa, `${qa}.00`);
  };
  await scoreEntry("Agila", ["50", "35", "8", "6"]);
  await expect(page.getByRole("status").filter({ hasText: "Every judge has scored Agila." })).toBeVisible(REALTIME);
  await expect(ana.getByRole("heading", { level: 1 })).toHaveText("You’ve scored every part", REALTIME);
  // The desk says what the audience sees: the total over every part, not one part's average.
  await expect(page.getByText("Rank 1 · 79.00 total")).toBeVisible(REALTIME);

  // The audience sees each part's points of its share and the total: 85 of 100 for 60%, 8 and 6 of 10 for 20% each.
  const audience = await page.context().newPage();
  await audience.goto(livePath);
  const agila = audience.getByRole("listitem").filter({ hasText: "Agila" });
  await expect(agila).toContainText(/Presentation:\s*51\.00/, REALTIME);
  await expect(agila).toContainText(/Other matter:\s*16\.00/);
  await expect(agila).toContainText(/Q&A:\s*12\.00/);
  await expect(agila).toContainText("79.00");
  await snap(audience, "live results by part");
  await audience.close();

  // Bagwis too (70, 9 and 7: 42 + 18 + 14 = 74), and the results PDF lists each part and the total.
  await page.getByRole("button", { name: "Next: Bagwis" }).click();
  await scoreEntry("Bagwis", ["40", "30", "9", "7"]);
  // Every score is in, so judging ends by itself.
  await expect(page.getByText("Every judge scored every entry, so it ended by itself.")).toBeVisible(REALTIME);
  const download = await exportFile(page, "Results (PDF)");
  expect(readFileSync(await download.path()).subarray(0, 5).toString()).toBe("%PDF-");
  await download.saveAs(test.info().outputPath("results.pdf"));
  await ana.context().close();
});

test.describe.serial("an event judged in parts part by part, with a deliberation", () => {
  // Before migration 050 the database's deliberation asks for an event's scores without parts.
  let missing050 = false;

  test.beforeAll(async () => {
    missing050 = (await fetch(`${api.url}/rest/v1/activities?select=led_average_decimals&limit=1`, { headers: api.headers })).status === 400;
    await rest("activities", { id: byPart.id, name: byPart.name, public_id: byPart.publicId, min_score: 0, max_score: 100, decimals: 2, live_scoring: false });
    const scoring = { scoring_mode: "simple", min_score: 1, max_score: 10, decimals: 2, criteria: [], criteria_display: "percent", timer_seconds: null };
    const row = (id: string, name: string, position: number, weight: number, parent: string | null, timer: number | null = null) => ({
      id,
      activity_id: byPart.id,
      segment: "preliminary",
      name,
      position,
      weight,
      cut_size: null,
      cut_basis: [],
      ...scoring,
      timer_seconds: timer,
      live_scoring: false,
      candidate_order: false,
      parent_id: parent,
    });
    await rest("rounds", [row(round.parts, "Parts", 0, 100, null)]);
    await rest("rounds", [row(round.presentation, "Presentation", 0, 80, round.parts), row(round.other, "Other matter", 1, 20, round.parts, 60)]);
    await rest("judges", [{ id: judge, activity_id: byPart.id, name: "Ana Cruz", first_name: "Ana", last_name: "Cruz", position: 0, is_chair: true }]);
    await rest("entries", [
      { id: entry.agila, activity_id: byPart.id, name: "Agila", position: 0 },
      { id: entry.bagwis, activity_id: byPart.id, name: "Bagwis", position: 1 },
    ]);
    await rest("judge_access", [{ judge_id: judge, code: CODE }]);
    await rest(`activities?id=eq.${byPart.id}`, { session_state: "live", current_round_id: round.presentation }, "PATCH");
    // Ana's scores on both parts: Agila 8 and 6, Bagwis 7 and 9.
    await rest("scores", [
      { activity_id: byPart.id, judge_id: judge, entry_id: entry.agila, round_id: round.presentation, value: 8 },
      { activity_id: byPart.id, judge_id: judge, entry_id: entry.bagwis, round_id: round.presentation, value: 7 },
      { activity_id: byPart.id, judge_id: judge, entry_id: entry.agila, round_id: round.other, value: 6 },
      { activity_id: byPart.id, judge_id: judge, entry_id: entry.bagwis, round_id: round.other, value: 9 },
    ]);
  });

  test("the desk puts one part on judges’ screens at a time", async ({ page }) => {
    // The live results count each part's score as it's in (held back, a tick's worth): Ana's 2 entries × 2 parts.
    await page.goto(`/live/${byPart.publicId}`);
    await expect(page.getByText(/scores in$/)).toHaveText(/^4\s*of 4 scores in$/);

    await signInAsSuperAdmin(page);
    await page.goto(`/admin/${byPart.id}?tab=session`);
    const parts = page.getByRole("navigation", { name: "Parts" });
    await expect(parts.getByRole("button", { name: "Presentation · 80%" })).toHaveAttribute("aria-pressed", "true");
    await parts.getByRole("button", { name: "Other matter · 20%" }).click();
    await expect(parts.getByRole("button", { name: "Other matter · 20%" })).toHaveAttribute("aria-pressed", "true", REALTIME);
    const [now] = await read<{ current_round_id: string }[]>(`activities?id=eq.${byPart.id}&select=current_round_id`);
    expect(now.current_round_id).toBe(round.other);

    // Other matter has a minute per entry: showing one starts it.
    await page.getByRole("button", { name: "Show first entry", exact: true }).click();
    await expect(page.getByRole("heading", { name: /^Other matter · Now judging/ })).toBeVisible(REALTIME);
    const shown = () => read<{ current_entry_id: string | null; scoring_closes_at: string | null }[]>(`activities?id=eq.${byPart.id}&select=current_entry_id,scoring_closes_at`);
    await expect.poll(async () => (await shown())[0].current_entry_id, REALTIME).toBe(entry.agila);
    expect((await shown())[0].scoring_closes_at).not.toBeNull();

    // Settings lists each part's scoring, and offers no timer of the event's own; own pace is locked once judging has started.
    await page.goto(`/admin/${byPart.id}?tab=settings`);
    await expect(page.getByText("Presentation · 80%", { exact: true })).toBeVisible();
    await expect(page.getByText("Simple, scores from 1 to 10; 60 seconds per entry")).toBeVisible();
    await expect(page.getByRole("switch", { name: "Judges score at their own pace" })).toBeDisabled();
    await expect(page.getByText("Time limit for scoring")).toHaveCount(0);
    await expectNoSideScroll(page);
  });

  test("in the deliberation a judge reviews and corrects their scores a part at a time", async ({ browser, page }) => {
    test.skip(missing050, "This database doesn’t have migration 050 yet.");
    await rest(`activities?id=eq.${byPart.id}`, { session_state: "deliberation" }, "PATCH");
    const ana = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
    await openJudgeLink(ana, CODE);
    await rest(`judge_devices?judge_id=eq.${judge}`, { status: "approved" }, "PATCH");
    await rest(`judges?id=eq.${judge}`, { devices_updated_at: new Date().toISOString() }, "PATCH");
    await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Deliberation", REALTIME);

    const parts = ana.getByRole("navigation", { name: "Parts" });
    await expect(parts.locator('[aria-current="page"]')).toHaveText("Presentation");
    await parts.getByRole("link", { name: "Other matter" }).click();
    await expect(parts.locator('[aria-current="page"]')).toHaveText("Other matter", REALTIME);

    // Her Other matter score for Agila, 6, should have been 9.
    await ana.getByRole("button", { name: "Correct this score for Agila" }).click();
    await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Agila");
    await tapScore(ana, "9");
    await ana.getByRole("button", { name: "Review correction" }).click();
    const fix = ana.getByRole("dialog", { name: "Change your score for Agila?" });
    await fix.getByRole("group", { name: "Why does it need correcting?" }).getByRole("radio", { name: "Other reason" }).check();
    await fix.getByLabel("Your reason").fill("Meant 9, not 6.");
    await fix.getByRole("button", { name: "Change score" }).click();
    await expect(ana.getByText("Corrected from 6.00.")).toBeVisible(REALTIME);

    // The Other matter score changed, and Presentation's stayed as it was.
    const scores = await read<{ round_id: string; value: number }[]>(`scores?entry_id=eq.${entry.agila}&select=round_id,value`);
    expect(Object.fromEntries(scores.map((s) => [s.round_id, Number(s.value)]))).toEqual({ [round.presentation]: 8, [round.other]: 9 });
    await ana.context().close();

    // The private tally starts with each part's points of its share and the total, before each judge's scores: Agila
    // 8 and now 9 make 64 + 18, Bagwis 7 and 9 make 56 + 18.
    await signInAsSuperAdmin(page);
    await page.goto(`/admin/${byPart.id}/tally`);
    await page.getByLabel("Super admin password").fill(ADMIN_PASSWORD);
    await page.getByRole("button", { name: "Open the tally" }).click();
    const results = page.getByRole("region", { name: "Results by part" });
    await expect(results.getByRole("row").filter({ hasText: "Agila" })).toHaveText(/^1\s*1\s*Agila\s*64\.00\s*18\.00\s*82\.00$/, REALTIME);
    await expect(results.getByRole("row").filter({ hasText: "Bagwis" })).toHaveText(/^2\s*2\s*Bagwis\s*56\.00\s*18\.00\s*74\.00$/);
    await snap(page, "tally by part");
  });
});

// Its parts with their own judges, judged at the same time (migration 055): Ana (the chair) and Cara judge
// Presentation, Ben Other matter, entry by entry. An entry's total is each part's average over its own judges at its
// share: Agila 8 and 9 make 68, 7 makes 14, 82 in all.
test.describe.serial("an event whose parts have their own judges", () => {
  const own = { id: randomUUID(), publicId: randomBytes(5).toString("hex"), name: `E2E Event parts own judges ${RUN}` };
  const part = { parts: randomUUID(), presentation: randomUUID(), other: randomUUID() };
  const [ana, ben, cara] = [randomUUID(), randomUUID(), randomUUID()];
  const [agila, bagwis] = [randomUUID(), randomUUID()];
  const code = (letter: string) => `${letter}${CODE.slice(1)}`;
  const send = (path: string, body: unknown, method = "POST") =>
    fetch(`${api.url}/rest/v1/${path}`, { method, headers: { ...api.headers, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(body) });

  test.beforeAll(async () => {
    const probe = await fetch(`${api.url}/rest/v1/judges?select=part_ids&limit=1`, { headers: api.headers });
    test.skip(!probe.ok, "This database doesn’t have migration 055 yet.");
    await rest("activities", { id: own.id, name: own.name, public_id: own.publicId, min_score: 0, max_score: 100, decimals: 2, live_scoring: false });
    const row = (id: string, name: string, position: number, weight: number, parent: string | null) => ({
      id,
      activity_id: own.id,
      segment: "preliminary",
      name,
      position,
      weight,
      cut_size: null,
      cut_basis: [],
      scoring_mode: "simple",
      min_score: 1,
      max_score: 10,
      decimals: 2,
      criteria: [],
      criteria_display: "percent",
      timer_seconds: null,
      live_scoring: false,
      candidate_order: parent === null,
      parent_id: parent,
    });
    await rest("rounds", [row(part.parts, "Parts", 0, 100, null)]);
    await rest("rounds", [row(part.presentation, "Presentation", 0, 80, part.parts), row(part.other, "Other matter", 1, 20, part.parts)]);
    await rest("judges", [
      { id: ana, activity_id: own.id, name: "Ana Cruz", first_name: "Ana", last_name: "Cruz", position: 0, is_chair: true },
      { id: ben, activity_id: own.id, name: "Ben Torres", first_name: "Ben", last_name: "Torres", position: 1, is_chair: false },
      { id: cara, activity_id: own.id, name: "Cara Lim", first_name: "Cara", last_name: "Lim", position: 2, is_chair: false },
    ]);
    await rest("judge_access", [
      { judge_id: ana, code: code("A") },
      { judge_id: ben, code: code("B") },
      { judge_id: cara, code: code("C") },
    ]);
    await rest("entries", [
      { id: agila, activity_id: own.id, name: "Agila", position: 0 },
      { id: bagwis, activity_id: own.id, name: "Bagwis", position: 1 },
    ]);
  });

  test.afterAll(async () => {
    await fetch(`${api.url}/rest/v1/activities?id=eq.${own.id}`, { method: "DELETE", headers: api.headers });
  });

  test("the Judges tab gives each part its own judges", async ({ page }) => {
    await signInAsSuperAdmin(page);
    await page.goto(`/admin/${own.id}?tab=judges`);
    await page.getByRole("switch", { name: "Each part has its own judges" }).click();
    const tick = (judge: string, name: string) => page.getByRole("group", { name: judge }).getByRole("checkbox", { name });
    await expect(tick("Ana Cruz", "Other matter")).toBeChecked();
    await tick("Ana Cruz", "Other matter").uncheck();
    await expect(page.getByText("Ana Cruz: Presentation")).toBeVisible(REALTIME);
    // Her one part left can't be unticked.
    await expect(tick("Ana Cruz", "Presentation")).toBeDisabled();
    await tick("Cara Lim", "Other matter").uncheck();
    await expect(page.getByText("Cara Lim: Presentation")).toBeVisible(REALTIME);
    await tick("Ben Torres", "Presentation").uncheck();
    await expect(page.getByText("Ben Torres: Other matter")).toBeVisible(REALTIME);
    const judges = await read<{ id: string; part_ids: string[] | null }[]>(`judges?activity_id=eq.${own.id}&select=id,part_ids`);
    expect(Object.fromEntries(judges.map((j) => [j.id, j.part_ids]))).toEqual({ [ana]: [part.presentation], [ben]: [part.other], [cara]: [part.presentation] });
    // Each judge's count is their parts' scores: 2 entries on 1 part.
    await snap(page, "part judges");
  });

  test("each judge scores the entry shown on their own part, and the total is each part's average", async ({ browser, page }) => {
    test.slow();
    await rest(`activities?id=eq.${own.id}`, { session_state: "live", current_round_id: part.parts, current_entry_id: agila }, "PATCH");
    const phone = async (letter: string, id: string) => {
      const p = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
      await openJudgeLink(p, code(letter));
      await rest(`judge_devices?judge_id=eq.${id}`, { status: "approved" }, "PATCH");
      await rest(`judges?id=eq.${id}`, { devices_updated_at: new Date().toISOString() }, "PATCH");
      return p;
    };
    // A score in, on the judge's screen and in the database.
    const scoreOwn = async (p: Page, judgeId: string, entryId: string, value: string) => {
      await tapScore(p, value);
      await p.getByRole("button", { name: "Submit score" }).click();
      await p.getByRole("dialog").getByRole("button", { name: "Submit", exact: true }).click();
      await expect.poll(async () => (await read<unknown[]>(`scores?judge_id=eq.${judgeId}&entry_id=eq.${entryId}&select=value`)).length, REALTIME).toBe(1);
    };
    const benPhone = await phone("B", ben);
    const anaPhone = await phone("A", ana);
    // Ben scores Agila on Other matter only: no parts to pick between.
    await expect(benPhone.getByRole("heading", { level: 1 })).toHaveText("Agila", REALTIME);
    await expect(benPhone.getByText("Other matter").first()).toBeVisible();
    await expect(benPhone.getByRole("navigation", { name: "Parts" })).toHaveCount(0);
    await scoreOwn(benPhone, ben, agila, "7");
    await expect(benPhone.getByText("Wait for the next entry. It shows here once every judge has scored.")).toBeVisible(REALTIME);
    // Ana scores it on Presentation at the same time.
    await expect(anaPhone.getByRole("heading", { level: 1 })).toHaveText("Agila", REALTIME);
    await scoreOwn(anaPhone, ana, agila, "8");

    // The database refuses a score on a part that isn't the judge's.
    const refused = await send("scores", { activity_id: own.id, judge_id: ben, entry_id: agila, round_id: part.presentation, value: 5 });
    expect(refused.ok).toBe(false);
    expect(await refused.text()).toContain("This judge doesn't judge Presentation");

    // The rest by hand: the deliberation waits for every judge's parts, not every part.
    await rest("scores", { activity_id: own.id, judge_id: cara, entry_id: agila, round_id: part.presentation, value: 9 });
    await rest("scores", [
      { activity_id: own.id, judge_id: ana, entry_id: bagwis, round_id: part.presentation, value: 7 },
      { activity_id: own.id, judge_id: cara, entry_id: bagwis, round_id: part.presentation, value: 7 },
    ]);
    const early = await send(`activities?id=eq.${own.id}`, { session_state: "deliberation" }, "PATCH");
    expect(early.ok).toBe(false);
    await rest("scores", { activity_id: own.id, judge_id: ben, entry_id: bagwis, round_id: part.other, value: 9 });
    await rest(`activities?id=eq.${own.id}`, { session_state: "deliberation" }, "PATCH");
    await anaPhone.context().close();
    await benPhone.context().close();

    // Each part is its own judges' average at its share: Agila 8 and 9 make 68, 7 makes 14; Bagwis 56 and 18. No judge
    // has a total of their own.
    await signInAsSuperAdmin(page);
    await page.goto(`/admin/${own.id}/tally`);
    await page.getByLabel("Super admin password").fill(ADMIN_PASSWORD);
    await page.getByRole("button", { name: "Open the tally" }).click();
    const results = page.getByRole("region", { name: "Results by part" });
    await expect(results.getByRole("row").filter({ hasText: "Agila" })).toHaveText(/^1\s*1\s*Agila\s*68\.00\s*14\.00\s*82\.00$/, REALTIME);
    await expect(results.getByRole("row").filter({ hasText: "Bagwis" })).toHaveText(/^2\s*2\s*Bagwis\s*56\.00\s*18\.00\s*74\.00$/);
    await expect(page.getByText("6 of 6 scores in")).toBeVisible();
    await snap(page, "tally own judges");
  });
});
