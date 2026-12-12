import { expect, test, type Page } from "@playwright/test";
import { ADMIN_PASSWORD, signInAsSuperAdmin, supabaseAdmin } from "./helpers";

// Passkeys, with Chromium's virtual authenticator standing in for a fingerprint: added on Profile after the password,
// then signing in without it. Skipped where the database lacks migration 052 (CI's, from schema.sql, has it).

/** Signed out in this browser: its cookies go (Sign out itself waits while any of the account's activities is running). */
async function signOut(page: Page) {
  await page.context().clearCookies();
  await page.goto("/admin/login");
}

test("the super admin adds a passkey on Profile and signs in with it; once removed, it no longer signs in", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The virtual authenticator is Chromium's.");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const made = async () =>
    (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials.map((c) => c.credentialId.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));

  try {
    await signInAsSuperAdmin(page);
    await page.goto("/admin/profile");
    // Before migration 052, Profile says so and the sign-in page offers no passkey.
    if (await page.getByText("Passkeys need a database update").isVisible()) {
      await signOut(page);
      await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toHaveCount(0);
      test.skip(true, "This database lacks migration 052.");
    }

    // The password first, then the device makes the passkey.
    await page.getByRole("button", { name: "Add a passkey" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a passkey" });
    await dialog.getByLabel("Your password").fill("not it");
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("That password isn't right.");
    expect(await made()).toHaveLength(0);
    await dialog.getByLabel("Your password").fill(ADMIN_PASSWORD);
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(dialog).toBeHidden();
    const list = page.getByRole("list", { name: "Your passkeys" });
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list).toContainText("not used yet");
    expect(await made()).toHaveLength(1);

    // Signed out, the passkey signs in: no password.
    await signOut(page);
    await page.goto("/admin/login?as=super");
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await expect(page).toHaveURL(/\/admin$/);
    await page.goto("/admin/profile");
    await expect(list).not.toContainText("not used yet");

    // Removed, it no longer does.
    await list.getByRole("button", { name: /^Remove/ }).click();
    await expect(list).toHaveCount(0);
    await signOut(page);
    await page.goto("/admin/login?as=super");
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    // (Next.js has its own, empty, alert for route announcements: this one by its text.)
    await expect(page.getByRole("alert").filter({ hasText: "That passkey" })).toHaveText("That passkey isn't on any account here. Sign in with your password.");
    await expect(page).toHaveURL(/\/admin\/login/);
  } finally {
    // Whatever was left of this test's passkeys on the database.
    const api = supabaseAdmin();
    const ids = await made().catch(() => []);
    if (api && ids.length) await fetch(`${api.url}/rest/v1/admin_passkeys?credential_id=in.(${ids.map((id) => `"${id}"`).join(",")})`, { method: "DELETE", headers: api.headers });
  }
});
