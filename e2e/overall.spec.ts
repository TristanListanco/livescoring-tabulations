import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectAccessible, signInAsSuperAdmin, supabaseAdmin } from "./helpers";

// An overall across two quests, each an event of its own with its own judges and participants, scored and ended
// directly: Ink Star (1 to 10, two judges: Ana 8 and 9, Ben 7 and 7) and Stage Star (0 to 100, one judge: Cora 90,
// Dan 60). Ana and Dan are Team A's, Ben and Cora Team B's. At 60% and 40%: A has 60 × 0.85 + 40 × 0.6 = 75, B has
// 60 × 0.7 + 40 × 0.9 = 78. Made, weighted and assigned in the panel.

const api = supabaseAdmin()!;
const RUN = Date.now().toString(36);
const OVERALL = `E2E Overall ${RUN}`;
const ink = { id: randomUUID(), name: `E2E Ink Star ${RUN}`, judges: [randomUUID(), randomUUID()], ana: randomUUID(), ben: randomUUID() };
const stage = { id: randomUUID(), name: `E2E Stage Star ${RUN}`, judges: [randomUUID()], cora: randomUUID(), dan: randomUUID() };

async function rest(path: string, body: unknown, method = "POST") {
  const response = await fetch(`${api.url}/rest/v1/${path}`, {
    method,
    headers: { ...api.headers, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(body),
  });
  expect(response.ok, await response.text()).toBe(true);
}

/** An event, scored and ended: its judges, entries and each judge's score for each entry. */
async function seed(event: { id: string; name: string; judges: string[] }, range: [number, number], entries: [string, string, number[]][]) {
  await rest("activities", { id: event.id, name: event.name, public_id: randomBytes(5).toString("hex"), min_score: range[0], max_score: range[1], decimals: 2, live_scoring: true });
  await rest(
    "judges",
    event.judges.map((id, i) => ({ id, activity_id: event.id, name: `Judge ${i + 1}`, first_name: "Judge", last_name: String(i + 1), position: i, is_chair: i === 0 })),
  );
  await rest(
    "entries",
    entries.map(([id, name], i) => ({ id, activity_id: event.id, name, position: i })),
  );
  await rest(`activities?id=eq.${event.id}`, { session_state: "live" }, "PATCH");
  await rest(
    "scores",
    entries.flatMap(([id, , values]) => values.map((value, j) => ({ activity_id: event.id, judge_id: event.judges[j], entry_id: id, value }))),
  );
  await rest(`activities?id=eq.${event.id}`, { session_state: "ended" }, "PATCH");
}

test.afterAll(async () => {
  for (const id of [ink.id, stage.id]) await fetch(`${api.url}/rest/v1/activities?id=eq.${id}`, { method: "DELETE", headers: api.headers });
  await fetch(`${api.url}/rest/v1/overalls?name=eq.${encodeURIComponent(OVERALL)}`, { method: "DELETE", headers: api.headers });
});

test("an overall ranks teams across quests, each its own event, on score × weight", async ({ page }) => {
  test.slow();
  const probe = await fetch(`${api.url}/rest/v1/overalls?select=id&limit=1`, { headers: api.headers });
  test.skip(!probe.ok, "This database doesn’t have migration 056 yet.");

  await seed(ink, [1, 10], [
    [ink.ana, "Ana", [8, 9]],
    [ink.ben, "Ben", [7, 7]],
  ]);
  await seed(stage, [0, 100], [
    [stage.cora, "Cora", [90]],
    [stage.dan, "Dan", [60]],
  ]);

  await signInAsSuperAdmin(page);
  await page.goto("/admin");
  await page.getByRole("link", { name: "New overall" }).click();
  await page.getByLabel("Name").fill(OVERALL);
  await page.getByRole("button", { name: "Create overall" }).click();
  await expect(page).toHaveURL(/\/admin\/overall\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByRole("heading", { name: OVERALL, level: 1 })).toBeVisible();

  // The quests, at 60% and 40%.
  for (const [name, weight] of [
    [ink.name, "60"],
    [stage.name, "40"],
  ]) {
    await page.getByLabel("Add a quest").selectOption({ label: name });
    await page.getByLabel("Weight (%)").fill(weight);
    await page.getByRole("button", { name: "Add quest" }).click();
    await expect(page.getByRole("link", { name })).toBeVisible();
  }
  await expect(page.getByText(/Weights add up to/)).toHaveCount(0);

  // The teams, then each entry's.
  for (const team of ["Team A", "Team B"]) {
    await page.getByLabel("Add a team").fill(team);
    await page.getByRole("button", { name: "Add team" }).click();
    await expect(page.getByLabel("Team name").last()).toHaveValue(team);
  }
  for (const [entry, team] of [
    ["Ana", "Team A"],
    ["Ben", "Team B"],
    ["Cora", "Team B"],
    ["Dan", "Team A"],
  ]) {
    const select = page.getByLabel(`${entry}’s team`);
    await select.selectOption({ label: team });
    // Saved, not just picked: a refused save puts the picker back.
    await expect(select).toBeEnabled();
    await expect(select.locator("option:checked")).toHaveText(team);
  }
  await expect(page.getByText("Every participant has a team.")).toBeVisible();

  // A team has one entry in each quest: Team A already has Ana in Ink Star.
  await expect(page.getByLabel("Ben’s team").getByRole("option", { name: "Team A (has an entry)" })).toBeDisabled();

  // B 78 (42 + 36), A 75 (51 + 24), and both quests are final.
  await page.reload();
  const table = page.getByRole("region", { name: "Standings table" });
  await expect(table.getByRole("row").nth(1)).toHaveText(/^1\s*Team B\s*42\.00\s*36\.00\s*78\.00$/);
  await expect(table.getByRole("row").nth(2)).toHaveText(/^2\s*Team A\s*51\.00\s*24\.00\s*75\.00$/);
  await expect(page.getByText("Final: every quest’s results are in.")).toBeVisible();
  await expectAccessible(page);

  // The standings as a PDF.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download PDF" }).click()]);
  expect(download.suggestedFilename()).toMatch(/-overall-standings\.pdf$/);
  expect(readFileSync((await download.path())!).subarray(0, 5).toString()).toBe("%PDF-");

  // A quest removed: its entries lose their teams, and it no longer counts.
  await page.getByRole("button", { name: `Remove ${stage.name}` }).click();
  await page.getByRole("button", { name: "Remove quest" }).click();
  await expect(page.getByRole("link", { name: stage.name })).toHaveCount(0);
  const teams = (await (await fetch(`${api.url}/rest/v1/entries?activity_id=eq.${stage.id}&select=team_id`, { headers: api.headers })).json()) as { team_id: string | null }[];
  expect(teams.every((e) => e.team_id === null)).toBe(true);
  await expect(table.getByRole("row").nth(1)).toHaveText(/^1\s*Team A\s*51\.00\s*51\.00$/);
});
