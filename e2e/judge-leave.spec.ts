import { randomBytes, randomUUID } from "node:crypto";
import { devices, expect, test } from "@playwright/test";
import { openJudgeLink, supabaseAdmin, tapScore } from "./helpers";

// Once judging has started, a judge's screen asks before they leave it: Back opens its own dialog (on every browser,
// iPhone and iPad included), and reloading or closing the tab gets the browser's "Leave site?" prompt.

const api = supabaseAdmin()!;
const RUN = Date.now().toString(36);
const activity = { id: randomUUID(), publicId: randomBytes(5).toString("hex") };
const judge = randomUUID();
const entry = randomUUID();
const CODE = `L${RUN.toUpperCase().replace(/[^A-Z2-9]/g, "X").slice(-5).padStart(5, "X")}`;
const REALTIME = { timeout: 20_000 };

async function rest(path: string, body: unknown, method = "POST") {
  const response = await fetch(`${api.url}/rest/v1/${path}`, {
    method,
    headers: { ...api.headers, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(body),
  });
  expect(response.ok, await response.text()).toBe(true);
}

test.beforeAll(async () => {
  await rest("activities", { id: activity.id, name: "E2E Leave judging", public_id: activity.publicId, min_score: 1, max_score: 10, decimals: 0, live_scoring: true });
  await rest("judges", { id: judge, activity_id: activity.id, name: "Ana Cruz", first_name: "Ana", last_name: "Cruz", position: 0 });
  await rest("judge_access", { judge_id: judge, code: CODE });
  await rest("entries", { id: entry, activity_id: activity.id, name: "Agila", position: 0 });
  await rest(`activities?id=eq.${activity.id}`, { session_state: "live", session_started_at: new Date().toISOString(), current_entry_id: entry }, "PATCH");
});

test.afterAll(async () => {
  await fetch(`${api.url}/rest/v1/activities?id=eq.${activity.id}`, { method: "DELETE", headers: api.headers });
});

test("a judge's screen asks before Back or closing the tab takes them away from judging", async ({ browser }) => {
  const context = await browser.newContext({ ...devices["Pixel 7"] });
  const phone = await context.newPage();
  await openJudgeLink(phone, CODE);
  await rest(`judge_devices?judge_id=eq.${judge}`, { status: "approved" }, "PATCH");
  await rest(`judges?id=eq.${judge}`, { devices_updated_at: new Date().toISOString() }, "PATCH");
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText("Agila", REALTIME);

  // The judge's first tap arms it; Back then asks, and Keep judging stays.
  await tapScore(phone, "7");
  const leave = phone.getByRole("dialog", { name: "Leave judging?" });
  await phone.evaluate(() => history.back());
  await expect(leave).toBeVisible();
  await expect(leave).toContainText("You're still judging as Ana Cruz.");
  await leave.getByRole("button", { name: "Keep judging" }).click();
  await expect(leave).toBeHidden();
  await expect(phone).toHaveURL(/\/judge\/score$/);
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText("Agila");

  // Asked again, Leave goes back to where the judge came from: the sign-in, their code filled in.
  await phone.evaluate(() => history.back());
  await leave.getByRole("button", { name: "Leave" }).click();
  await expect(phone).toHaveURL(/\/judge\?code=/);

  // Back on the screen, closing the tab gets the browser's own prompt.
  await phone.goto("/judge/score");
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText("Agila", REALTIME);
  await tapScore(phone, "7");
  const prompt = new Promise<string>((resolve) => phone.once("dialog", (dialog) => void dialog.dismiss().then(() => resolve(dialog.type()))));
  await phone.close({ runBeforeUnload: true });
  expect(await prompt).toBe("beforeunload");
  await context.close();
});
