import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { deleteActivityNamed, fillEntries, openJudgeLink, screenPath, signInAsSuperAdmin, submitScore, supabaseAdmin, tapScore } from "./helpers";

// An event judged in parts: Presentation 80% and Other matter 20%, each scored 1 to 10. Its score is the weighted total
// out of 100 (8 and 6 make 64 + 12 = 76). Entry by entry, a judge scores the entry shown on every part before the next;
// part by part, the desk puts one part on judges' screens at a time. In the deliberation a judge reviews, and corrects,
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

test("an event judged in parts entry by entry: each part scored, the results their weighted total", async ({ page, browser }) => {
  test.slow();
  await signInAsSuperAdmin(page);
  await page.goto("/admin/new");
  await page.getByLabel("Name", { exact: true }).fill(NAME);
  await page.getByRole("checkbox", { name: /^Judge in parts/ }).check();
  await page.getByLabel(`Name of part 1 of ${NAME}`).fill("Presentation");
  await page.getByLabel(`Share of the event's score for ${NAME} · Presentation`).fill("80");
  await page.getByLabel(`Name of part 2 of ${NAME}`).fill("Other matter");
  await page.getByLabel(`Share of the event's score for ${NAME} · Other matter`).fill("20");
  await expect(page.getByRole("group", { name: "Judging order" }).getByRole("radio", { name: /^Entry by entry/ })).toBeChecked();
  await page.getByRole("radio", { name: /^Live results/ }).check();
  await page.getByRole("button", { name: "Remove judge 3" }).click();
  await page.getByRole("button", { name: "Remove judge 2" }).click();
  await page.getByLabel("Judge 1 first name").fill("Ana");
  await page.getByLabel("Judge 1 last name").fill("Cruz");
  await fillEntries(page, ["Agila", "Bagwis"]);
  await page.getByLabel("Signatory 1 full name").fill("Maria Reyes");
  await page.getByRole("checkbox", { name: /I have their consent/ }).check();
  await page.getByRole("button", { name: "Create activity" }).click();
  await expect(page).toHaveURL(/\/admin\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  const adminPath = new URL(page.url()).pathname;
  const id = adminPath.split("/").pop()!;

  // Its parts are kept as the pageant's are: under one row worth the whole score, judged entry by entry.
  const rounds = await read<{ name: string; weight: number; parent_id: string | null; candidate_order: boolean }[]>(
    `rounds?activity_id=eq.${id}&select=name,weight,parent_id,candidate_order&order=position`,
  );
  const container = rounds.find((r) => r.parent_id === null)!;
  expect(container.candidate_order).toBe(true);
  expect(rounds.filter((r) => r.parent_id !== null).map((r) => [r.name, Number(r.weight)])).toEqual([
    ["Presentation", 80],
    ["Other matter", 20],
  ]);

  const code = (await page.locator("p").filter({ hasText: /^Judge code [A-Z0-9]{6}$/ }).first().textContent())!.replace("Judge code ", "");
  const ana = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
  await openJudgeLink(ana, code);
  const pairing = (await ana.locator("p").filter({ hasText: /^Pairing code [A-Z0-9]{4}$/ }).textContent())!.replace("Pairing code ", "");
  await page.goto(`${adminPath}?tab=judges`);
  await page.getByRole("button", { name: `Approve Ana Cruz's device ${pairing}` }).click();
  await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Waiting for the organizer to start", REALTIME);

  await page.goto(`${adminPath}?tab=session`);
  const livePath = await screenPath(page, "Open live results");
  await page.getByRole("button", { name: "Start session" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start session" }).click();
  await expect(page.getByRole("heading", { name: "Judged entry by entry" })).toBeVisible(REALTIME);
  await page.getByRole("button", { name: "Show first entry", exact: true }).click();

  // Ana scores Agila's Presentation, and her screen moves on to its Other matter by itself.
  await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Agila", REALTIME);
  await expect(partInHand(ana)).toHaveText("Presentation", REALTIME);
  await submitScore(ana, "Agila", "8", "8.00");
  await expect(partInHand(ana)).toHaveText("Other matter", REALTIME);
  await submitScore(ana, "Agila", "6", "6.00");
  await expect(ana.getByRole("heading", { level: 1 })).toHaveText("You've scored every part", REALTIME);
  await expect(page.getByRole("status").filter({ hasText: "Every judge has scored Agila." })).toBeVisible(REALTIME);

  // The audience sees Agila's total over both parts: 8 of 10 for 80%, 6 of 10 for 20%.
  const audience = await page.context().newPage();
  await audience.goto(livePath);
  await expect(audience.getByText("76.00", { exact: true }).first()).toBeVisible(REALTIME);
  await audience.close();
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

  test("the desk puts one part on judges' screens at a time", async ({ page }) => {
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

    // Settings lists each part's scoring, and offers no timer or own pace of the event's own.
    await page.goto(`/admin/${byPart.id}?tab=settings`);
    await expect(page.getByText("Presentation · 80%", { exact: true })).toBeVisible();
    await expect(page.getByText("Simple, scores from 1 to 10; 60 seconds per entry")).toBeVisible();
    await expect(page.getByText("Judges score at their own pace")).toHaveCount(0);
    await expect(page.getByText("Time limit for scoring")).toHaveCount(0);
  });

  test("in the deliberation a judge reviews and corrects their scores a part at a time", async ({ browser }) => {
    test.skip(missing050, "This database doesn't have migration 050 yet.");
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
  });
});
