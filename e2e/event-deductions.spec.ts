import { expect, test } from "@playwright/test";
import { ADMIN_PASSWORD, deleteActivityNamed, fillEntries, livePathOf, pickScoring, signInAsSuperAdmin, supabaseAdmin } from "./helpers";

// An event's deductions: named on the create form ("Late", off the total raw score; "Overtime", off each judge's score),
// given at the desk with their points, counted in the live results and the ranked desk, and final once judging ends.
// (The private tally counts them the same way, but a live-scoring event has none: its live results show every score.)
// Agila has 9 and 8 (8.50), Bagwis 8 and 8 (8.00).

const api = supabaseAdmin()!;
const RUN = Date.now().toString(36);
const NAME = `E2E Deductions ${RUN}`;
const REALTIME = { timeout: 20_000 };
let activityId = "";
// Before migration 053 there's nowhere to keep them: the file skips.
let missing053 = false;

test.describe.serial("event deductions", () => {
  test.beforeAll(async () => {
    missing053 = (await fetch(`${api.url}/rest/v1/activities?select=deduction_types&limit=1`, { headers: api.headers })).status !== 200;
  });

  test.afterAll(() => deleteActivityNamed(NAME));

  test("named on the create form, given at the desk and counted in every ranking", async ({ page }) => {
    test.skip(missing053, "This database doesn’t have migration 053 yet.");
    await signInAsSuperAdmin(page);
    await page.goto("/admin/new");
    await page.getByLabel("Name", { exact: true }).fill(NAME);
    await page.getByRole("button", { name: "Remove judge 3" }).click();
    await page.getByLabel("Judge 1 first name").fill("Ana");
    await page.getByLabel("Judge 1 last name").fill("Cruz");
    await page.getByLabel("Judge 2 first name").fill("Ben");
    await page.getByLabel("Judge 2 last name").fill("Reyes");
    await fillEntries(page, ["Agila", "Bagwis"]);
    await pickScoring(page, { live: true });
    await page.getByRole("checkbox", { name: /^Deductions/ }).check();
    await page.getByLabel("Deduction 1", { exact: true }).fill("Late");
    await page.getByRole("button", { name: "Add a deduction" }).click();
    await page.getByLabel("Deduction 2", { exact: true }).fill("Overtime");
    await page.getByRole("group", { name: "How Overtime counts" }).getByRole("radio", { name: "Off each judge’s score" }).check();
    await page.getByLabel("Signatory 1 full name").fill("Maria Reyes");
    await page.getByRole("checkbox", { name: /I have their consent/ }).check();
    await page.getByRole("button", { name: "Create activity" }).click();
    await expect(page).toHaveURL(/\/admin\/[0-9a-f-]{36}$/, { timeout: 20_000 });
    activityId = new URL(page.url()).pathname.split("/").pop()!;

    // Judging under way, the scores in (straight into the database: the judges' screens have their own tests).
    const judges = (await (await fetch(`${api.url}/rest/v1/judges?activity_id=eq.${activityId}&select=id,first_name`, { headers: api.headers })).json()) as { id: string; first_name: string }[];
    const entries = (await (await fetch(`${api.url}/rest/v1/entries?activity_id=eq.${activityId}&select=id,name`, { headers: api.headers })).json()) as { id: string; name: string }[];
    const judgeId = (first: string) => judges.find((j) => j.first_name === first)!.id;
    const entryId = (name: string) => entries.find((e) => e.name === name)!.id;
    const send = (path: string, body: unknown, method = "POST") =>
      fetch(`${api.url}/rest/v1/${path}`, { method, headers: { ...api.headers, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(body) });
    expect((await send(`activities?id=eq.${activityId}`, { session_state: "live" }, "PATCH")).ok).toBe(true);
    const score = (entry: string, judge: string, value: number) => ({ activity_id: activityId, entry_id: entryId(entry), judge_id: judgeId(judge), value });
    const sent = await send("scores", [score("Agila", "Ana", 9), score("Agila", "Ben", 8), score("Bagwis", "Ana", 8), score("Bagwis", "Ben", 8)]);
    expect(sent.ok, await sent.text()).toBe(true);

    await page.goto(`/admin/${activityId}?tab=session`);
    const card = page.getByRole("region", { name: "Deductions" });
    await expect(card).toContainText("None given");
    await card.getByRole("button", { name: "Give a deduction" }).click();
    const dialog = page.getByRole("dialog", { name: "Deductions" });
    const give = async (entry: string, deduction: string, points: string) => {
      await dialog.getByLabel("Entry", { exact: true }).selectOption({ label: entry });
      await dialog.getByLabel("Deduction", { exact: true }).selectOption({ label: deduction });
      await dialog.getByLabel("Points off").fill(points);
      // Exact: each take-back button is named for its "deduction".
      await dialog.getByRole("button", { name: "Deduct", exact: true }).click();
    };
    await give("No. 1 Agila", "Late, off the total raw score", "1");
    await expect(dialog.getByText("1 point off Agila’s score: Late.")).toBeVisible(REALTIME);
    await give("No. 2 Bagwis", "Overtime, off each judge’s score", "0.25");
    await expect(dialog.getByText("0.25 points off Bagwis’s score: Overtime.")).toBeVisible(REALTIME);
    // One given by mistake, and taken back.
    await give("No. 2 Bagwis", "Late, off the total raw score", "5");
    await expect(dialog.getByText("5 points off Bagwis’s score: Late.")).toBeVisible(REALTIME);
    await dialog.getByRole("button", { name: "Take back Bagwis’s deduction for Late" }).click();
    await expect(dialog.getByText("Took back Bagwis’s deduction for Late.")).toBeVisible(REALTIME);
    const given = dialog.getByRole("listitem");
    await expect(given).toHaveText([/Agila\s*Late, off the total raw score\s*−1/, /Bagwis\s*Overtime, off each judge’s score\s*−0\.25/]);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(card).toContainText("2 given");

    // Agila: (17 − 1) ÷ 2 = 8.00. Bagwis: 0.25 off each judge's 8, 7.75.
    const livePath = await livePathOf(activityId);
    await page.goto(livePath);
    await expect(page.locator("li[data-entry]", { hasText: "Agila" })).toContainText("8.00", REALTIME);
    await expect(page.locator("li[data-entry]", { hasText: "Bagwis" })).toContainText("7.75");
    // What they were for is the organizer's to know.
    await expect(page.getByText("Late", { exact: true })).toHaveCount(0);

    // Judging ends: the deductions are final, and the desk ranks the results with them.
    await page.goto(`/admin/${activityId}?tab=session`);
    await page.getByRole("button", { name: "End session" }).first().click();
    const end = page.getByRole("dialog");
    await end.getByLabel("Your password").fill(ADMIN_PASSWORD);
    await end.getByRole("button", { name: "End session" }).click();
    await expect(page.getByRole("region", { name: "Judging has ended" })).toBeVisible(REALTIME);
    await expect(page.getByRole("list", { name: "Results", exact: true }).getByRole("listitem")).toHaveText([/Agila\s*8\.00$/, /Bagwis\s*7\.75$/]);
    await page.getByRole("region", { name: "Deductions" }).getByRole("button", { name: "See them" }).click();
    await expect(dialog).toContainText("Judging has ended, so they’re final.");
    await expect(dialog.getByRole("button", { name: "Deduct", exact: true })).toHaveCount(0);
  });
});
