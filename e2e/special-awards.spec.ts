import { randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { signInAsSuperAdmin, supabaseAdmin } from "./helpers";

// Special awards: an event scored live by criteria (Content 60, Delivery 40) has "Best in Content", which ranks the
// entries on Content alone, each averaged across the judges. Set up in Settings; then on the desk, the live results and,
// chosen on the LED tab, the LED wall.

const api = supabaseAdmin()!;
const RUN = Date.now().toString(36);
const REALTIME = { timeout: 20_000 };
const activity = { id: randomUUID(), publicId: randomBytes(5).toString("hex"), name: `E2E Special awards ${RUN}` };
const judge = { ana: randomUUID(), ben: randomUUID() };
const entry = { agila: randomUUID(), bagwis: randomUUID() };
// Before migration 050 there's nowhere to keep them: the file skips.
let missing050 = false;

async function rest(path: string, body: unknown, method = "POST") {
  const response = await fetch(`${api.url}/rest/v1/${path}`, {
    method,
    headers: { ...api.headers, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(body),
  });
  expect(response.ok, await response.text()).toBe(true);
}

test.describe.serial("special awards", () => {
  test.beforeAll(async () => {
    missing050 = (await fetch(`${api.url}/rest/v1/activities?select=special_awards&limit=1`, { headers: api.headers })).status === 400;
    await rest("activities", {
      id: activity.id,
      name: activity.name,
      public_id: activity.publicId,
      scoring_mode: "criteria",
      criteria: [
        { id: "content", name: "Content", max: 60 },
        { id: "delivery", name: "Delivery", max: 40 },
      ],
      min_score: 0,
      max_score: 100,
      decimals: 0,
    });
    await rest("judges", [
      { id: judge.ana, activity_id: activity.id, name: "Ana Cruz", first_name: "Ana", last_name: "Cruz", position: 0 },
      { id: judge.ben, activity_id: activity.id, name: "Ben Reyes", first_name: "Ben", last_name: "Reyes", position: 1 },
    ]);
    await rest("entries", [
      { id: entry.agila, activity_id: activity.id, name: "Agila", position: 0 },
      { id: entry.bagwis, activity_id: activity.id, name: "Bagwis", position: 1 },
    ]);
    await rest(`activities?id=eq.${activity.id}`, { session_state: "live" }, "PATCH");
    // Agila wins overall (90 and 80, against 70 and 70) but Bagwis has more Content: 55 and 57 average 56, against 50
    // (shown to the results' 2 places).
    const score = (entryId: string, judgeId: string, content: number, delivery: number) => ({
      activity_id: activity.id,
      entry_id: entryId,
      judge_id: judgeId,
      value: content + delivery,
      breakdown: { content, delivery },
    });
    await rest("scores", [score(entry.agila, judge.ana, 50, 40), score(entry.agila, judge.ben, 50, 30), score(entry.bagwis, judge.ana, 55, 15), score(entry.bagwis, judge.ben, 57, 13)]);
  });

  test.afterAll(async () => {
    await fetch(`${api.url}/rest/v1/activities?id=eq.${activity.id}`, { method: "DELETE", headers: api.headers });
  });

  test("set up in Settings, an award ranks the entries on its criteria on the desk and the live results", async ({ page }) => {
    test.skip(missing050, "This database doesn't have migration 050 yet.");
    await signInAsSuperAdmin(page);
    await page.goto(`/admin/${activity.id}?tab=settings`);
    await page.getByRole("button", { name: "Add an award" }).click();
    await page.getByLabel("Name of award 1").fill("Best in Content");
    await page.getByRole("group", { name: "Criteria it adds up" }).getByRole("checkbox", { name: /^Content/ }).check();
    await page.getByRole("button", { name: "Save awards" }).click();
    await expect(page.getByText("Special awards saved", { exact: true })).toBeVisible(REALTIME);

    await page.goto(`/admin/${activity.id}?tab=session`);
    const standing = page.getByRole("list", { name: "Best in Content standing" });
    await expect(standing.getByRole("listitem")).toHaveText([/^1\s*No\. 2 Bagwis\s*56\.00$/, /^2\s*No\. 1 Agila\s*50\.00$/], REALTIME);

    await page.goto(`/live/${activity.publicId}`);
    await expect(page.getByRole("list", { name: "Best in Content standing" }).getByRole("listitem")).toHaveText([/^1\s*Bagwis\s*56\.00$/, /^2\s*Agila\s*50\.00$/], REALTIME);
  });

  test("chosen on the LED tab, the wall shows the award in place of the entry on air", async ({ page }) => {
    test.skip(missing050, "This database doesn't have migration 050 yet.");
    await signInAsSuperAdmin(page);
    await page.goto(`/admin/${activity.id}?tab=led`);
    await page.getByLabel("On the wall", { exact: true }).selectOption({ label: "Special award: Best in Content" });
    const wall = await page.context().newPage();
    await wall.goto(`/led/${activity.publicId}`);
    await expect(wall.getByText("Best in Content", { exact: true }).first()).toBeVisible(REALTIME);
    await expect(wall.getByText("Bagwis").first()).toBeVisible();

    // Back to the entry on air.
    await page.getByLabel("On the wall", { exact: true }).selectOption({ label: "The entry on air" });
    await expect(wall.getByText("Best in Content", { exact: true })).toHaveCount(0, REALTIME);
    await wall.close();
  });
});
