import { randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { ADMIN_PASSWORD, lacksMigration051, openJudgeLink, showJudgeBar, signInAsSuperAdmin, supabaseAdmin, tapScore } from "./helpers";

// An event judged with a deliberation, before the deliberation: a judge reopens an entry they've scored from their
// scores and scores it again, with no reason asked, then goes back to the entry on screen. Their note on it opens with
// it, and the start of each note shows in their scores. The organizer reads the notes in the private tally.

const api = supabaseAdmin()!;
const RUN = Date.now().toString(36);
const ev = { id: randomUUID(), publicId: randomBytes(5).toString("hex"), name: `E2E Rescore ${RUN}` };
const judge = randomUUID();
const entry = { agila: randomUUID(), bagwis: randomUUID(), kalaw: randomUUID() };
const CODE = `R${RUN.toUpperCase().replace(/[^A-Z2-9]/g, "X").slice(-5).padStart(5, "X")}`;
const REALTIME = { timeout: 20_000 };
const NOTE = "Strong opening, rushed ending.";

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

test.afterAll(async () => {
  await fetch(`${api.url}/rest/v1/activities?id=eq.${ev.id}`, { method: "DELETE", headers: api.headers });
});

test("before the deliberation a judge scores an entry again, with no reason asked, and reads their notes in their scores", async ({ browser, page }) => {
  test.setTimeout(120_000);
  await rest("activities", { id: ev.id, name: ev.name, public_id: ev.publicId, min_score: 1, max_score: 10, decimals: 0, live_scoring: false });
  await rest("judges", [{ id: judge, activity_id: ev.id, name: "Ana Cruz", first_name: "Ana", last_name: "Cruz", position: 0, is_chair: true }]);
  await rest("entries", [
    { id: entry.agila, activity_id: ev.id, name: "Agila", position: 0 },
    { id: entry.bagwis, activity_id: ev.id, name: "Bagwis", position: 1 },
    { id: entry.kalaw, activity_id: ev.id, name: "Kalaw", position: 2 },
  ]);
  await rest("judge_access", [{ judge_id: judge, code: CODE }]);
  // Ana scored Agila 7 and noted why; Bagwis is on screen now.
  await rest(`activities?id=eq.${ev.id}`, { session_state: "live", current_entry_id: entry.agila }, "PATCH");
  await rest("scores", [{ activity_id: ev.id, judge_id: judge, entry_id: entry.agila, value: 7 }]);
  await rest("judge_notes", [{ judge_id: judge, entry_id: entry.agila, activity_id: ev.id, body: NOTE }]);
  await rest(`activities?id=eq.${ev.id}`, { current_entry_id: entry.bagwis }, "PATCH");
  // Before migration 051 the database keeps every submitted score as it was: the screen says so.
  const missing051 = await lacksMigration051();

  const ana = await (await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true })).newPage();
  await openJudgeLink(ana, CODE);
  await rest(`judge_devices?judge_id=eq.${judge}`, { status: "approved" }, "PATCH");
  await rest(`judges?id=eq.${judge}`, { devices_updated_at: new Date().toISOString() }, "PATCH");
  await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Bagwis", REALTIME);

  // Her scores list Agila's 7 with the start of her note, and a scored entry opens again.
  await showJudgeBar(ana);
  await ana.getByRole("button", { name: /Show your scores/ }).click();
  const sheet = ana.getByRole("dialog", { name: "Your scores" });
  await expect(sheet.getByText(NOTE)).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Kalaw/ })).toHaveCount(0);
  await sheet.getByRole("button", { name: /Agila/ }).click();
  await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Your score is in");
  await expect(ana.getByText("Bagwis is on screen, waiting for your score.")).toBeVisible();
  await expect(ana.getByLabel("Your notes on Agila")).toHaveValue(NOTE);

  // She changes it to 9: no reason asked.
  await ana.getByRole("button", { name: "Change this score" }).click();
  await tapScore(ana, "9");
  await ana.getByRole("button", { name: "Review change" }).click();
  const change = ana.getByRole("dialog", { name: "Change your score for Agila?" });
  await expect(change.getByText("Why does it need correcting?")).toHaveCount(0);
  await change.getByRole("button", { name: "Change score" }).click();
  if (missing051) {
    await expect(change.getByRole("alert")).toContainText("migration 051");
    await change.getByRole("button", { name: "Go back" }).click();
    await ana.getByRole("button", { name: "Cancel" }).click();
  } else {
    await expect(ana.getByText("Your score for Agila is changed.")).toBeVisible(REALTIME);
    // Changed in place, not as a correction: the results list none.
    await expect
      .poll(async () => (await read<{ value: number }[]>(`scores?judge_id=eq.${judge}&entry_id=eq.${entry.agila}&select=value`)).map((s) => Number(s.value)))
      .toEqual([9]);
    expect(await read<unknown[]>(`score_corrections?activity_id=eq.${ev.id}&select=id`)).toEqual([]);
  }

  // Back to Bagwis, still to score.
  await ana.getByRole("button", { name: /Back to it/ }).click();
  await expect(ana.getByRole("heading", { level: 1 })).toHaveText("Bagwis");

  // The organizer reads her note in the private tally.
  await signInAsSuperAdmin(page);
  await page.goto(`/admin/${ev.id}/tally`);
  await page.getByLabel("Super admin password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Open the tally" }).click();
  const notes = page.getByRole("region", { name: "Judges' notes" });
  await expect(notes.getByRole("article", { name: "Agila" })).toContainText("Ana Cruz");
  await expect(notes.getByRole("article", { name: "Agila" })).toContainText(NOTE);
  await ana.context().close();
});
