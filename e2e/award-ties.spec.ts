import { randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { openJudgeLink, signInAsSuperAdmin, supabaseAdmin, tapScore } from "./helpers";

// An event judged with a deliberation has a special award, "Best in Content": Agila and Bagwis have the same Content
// points (50 each), though not the same total. In the deliberation that tie shows on the judge's screen and the desk,
// nobody signs until a judge corrects a score to break it, and the awards can't change meanwhile.

const api = supabaseAdmin()!;
const RUN = Date.now().toString(36);
const ev = { id: randomUUID(), publicId: randomBytes(5).toString("hex"), name: `E2E Award ties ${RUN}` };
const judge = randomUUID();
const entry = { agila: randomUUID(), bagwis: randomUUID() };
const CODE = `W${RUN.toUpperCase().replace(/[^A-Z2-9]/g, "X").slice(-5).padStart(5, "X")}`;
const REALTIME = { timeout: 20_000 };

async function rest(path: string, body: unknown, method = "POST") {
  const response = await fetch(`${api.url}/rest/v1/${path}`, {
    method,
    headers: { ...api.headers, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(body),
  });
  expect(response.ok, await response.text()).toBe(true);
}

test.afterAll(async () => {
  await fetch(`${api.url}/rest/v1/activities?id=eq.${ev.id}`, { method: "DELETE", headers: api.headers });
});

test("a tie in a special award is broken in the deliberation before anyone signs, and the awards stay as they are", async ({ browser, page }) => {
  test.setTimeout(120_000);
  const missing050 = (await fetch(`${api.url}/rest/v1/activities?select=special_awards&limit=1`, { headers: api.headers })).status === 400;
  test.skip(missing050, "This database doesn't have migration 050 yet.");
  await rest("activities", {
    id: ev.id,
    name: ev.name,
    public_id: ev.publicId,
    scoring_mode: "criteria",
    criteria: [
      { id: "content", name: "Content", max: 60 },
      { id: "delivery", name: "Delivery", max: 40 },
    ],
    min_score: 0,
    max_score: 100,
    decimals: 0,
    live_scoring: false,
    special_awards: [{ id: "content", name: "Best in Content", criteria: [{ roundId: null, criterionId: "content" }] }],
  });
  await rest("judges", [{ id: judge, activity_id: ev.id, name: "Ana Cruz", first_name: "Ana", last_name: "Cruz", position: 0, is_chair: true }]);
  await rest("entries", [
    { id: entry.agila, activity_id: ev.id, name: "Agila", position: 0 },
    { id: entry.bagwis, activity_id: ev.id, name: "Bagwis", position: 1 },
  ]);
  await rest("judge_access", [{ judge_id: judge, code: CODE }]);
  await rest(`activities?id=eq.${ev.id}`, { session_state: "live", current_entry_id: entry.agila }, "PATCH");
  const score = (entryId: string, content: number, delivery: number) => ({
    activity_id: ev.id,
    entry_id: entryId,
    judge_id: judge,
    value: content + delivery,
    breakdown: { content, delivery },
  });
  await rest("scores", [score(entry.agila, 50, 40), score(entry.bagwis, 50, 30)]);
  await rest(`activities?id=eq.${ev.id}`, { session_state: "deliberation", current_entry_id: null }, "PATCH");

  const ana = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await openJudgeLink(ana, CODE);
  await rest(`judge_devices?judge_id=eq.${judge}`, { status: "approved" }, "PATCH");
  await rest(`judges?id=eq.${judge}`, { devices_updated_at: new Date().toISOString() }, "PATCH");
  await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Deliberation", REALTIME);

  // The judge: the award's tie, and no signing until it's broken.
  const tie = ana.getByRole("heading", { name: "Tie for 1st in Best in Content" });
  await expect(tie).toBeVisible();
  await expect(ana.getByText("Agila and Bagwis have the same points on Content.", { exact: false })).toBeVisible();
  await expect(ana.getByRole("status").filter({ hasText: "A tie in Best in Content isn't broken yet" })).toBeVisible();
  await expect(ana.getByRole("checkbox", { name: /sign off on them/ })).toHaveCount(0);

  // The organizer: the tie on the desk, and the awards locked in Settings.
  await signInAsSuperAdmin(page);
  await page.goto(`/admin/${ev.id}?tab=session`);
  await expect(page.getByRole("list", { name: "Ties in the ranking" })).toContainText("Tie for 1st in Best in Content: Agila and Bagwis.");
  await page.goto(`/admin/${ev.id}?tab=settings`);
  await expect(page.getByText("The deliberation has started, so the awards stay as they are")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add an award" })).toBeHidden();
  await expect(page.getByLabel("Name of award 1")).toBeDisabled();

  // Ana corrects her Content points for Agila, 50 to 52: the tie is broken, and she can sign.
  await ana.getByRole("button", { name: "Correct your score for Agila" }).click();
  await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Agila");
  await ana.getByRole("button", { name: /^Content/ }).click();
  await tapScore(ana, "52");
  await ana.getByRole("button", { name: /^Delivery/ }).click();
  await tapScore(ana, "40");
  await ana.getByRole("button", { name: "Review correction" }).click();
  const dialog = ana.getByRole("dialog", { name: "Change your score for Agila?" });
  // A tied entry's reasons start with the tie's own.
  const reasons = dialog.getByRole("group", { name: "Why does it need correcting?" }).getByRole("radio");
  await expect(reasons.first()).toHaveAccessibleName("I compared it again with the entry it was tied with.");
  await reasons.first().check();
  await dialog.getByRole("button", { name: "Change score" }).click();
  await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Deliberation");
  await expect(tie).toHaveCount(0, REALTIME);
  await expect(ana.getByRole("checkbox", { name: /sign off on them/ })).toBeVisible();
  await page.goto(`/admin/${ev.id}?tab=session`);
  await expect(page.getByRole("list", { name: "Ties in the ranking" })).toHaveCount(0);
  await ana.context().close();
});
