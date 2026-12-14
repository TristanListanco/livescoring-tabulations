import { expect, test } from "@playwright/test";
import { choosePhoto, deleteOrganizerByEmail, signInAsOrganizer, signInAsSuperAdmin, supabaseAdmin } from "./helpers";

// Anyone changes their own photo on their profile: an organizer's (also their activities' logo), and the super admin's,
// kept in super_admin (migration 053). The menu shows it by their name.

const api = supabaseAdmin()!;
const RUN = Date.now().toString(36);
const ORGANIZER = { name: `E2E Photo ${RUN}`, email: `e2e-photo-${RUN}@example.com`, password: `e2e-photo-${RUN}-1!` };

test.afterAll(() => deleteOrganizerByEmail(ORGANIZER.email));

test("an organizer changes their own photo on their profile", async ({ page }) => {
  await signInAsSuperAdmin(page);
  await page.goto("/admin/organizers/new");
  await page.getByLabel("Organizer name").fill(ORGANIZER.name);
  await page.getByLabel("Email").fill(ORGANIZER.email);
  await page.getByLabel("Password", { exact: true }).fill(ORGANIZER.password);
  await page.getByRole("checkbox", { name: /The organizer asked for this account/ }).check();
  await page.getByRole("button", { name: "Create organizer" }).click();
  await expect(page).toHaveURL(/\/admin\/organizers$/);
  await page.context().clearCookies();

  await signInAsOrganizer(page, ORGANIZER.email, ORGANIZER.password);
  await page.goto("/admin/profile");
  await expect(page.locator('a[href="/admin/profile"] img')).toHaveCount(0);
  await choosePhoto(page, "Your photo");
  await expect(page.getByText("Your photo updated", { exact: true })).toBeVisible();
  // By their name in the menu, from the organizers' photos.
  await expect(page.locator('a[href="/admin/profile"] img').first()).toHaveAttribute("src", /organizer-photos/);
});

test("the super admin sets a photo of their own", async ({ page }) => {
  const kept = await fetch(`${api.url}/rest/v1/super_admin?select=photo_path`, { headers: api.headers });
  test.skip(kept.status !== 200, "This database doesn’t have migration 053 yet.");
  // A shared database's own photo isn't replaced (replacing one deletes its file).
  test.skip(((await kept.json()) as { photo_path: string | null }[])[0]?.photo_path != null, "The super admin has a photo here already.");
  await signInAsSuperAdmin(page);
  await page.goto("/admin/profile");
  await expect(page.getByRole("heading", { name: "Super admin" })).toBeVisible();
  await choosePhoto(page, "Your photo");
  await expect(page.getByText("Your photo updated", { exact: true })).toBeVisible();
  await expect(page.locator('a[href="/admin/profile"] img').first()).toHaveAttribute("src", /organizer-photos\/super-/);

  // Removed, the menu goes back to its icon.
  await page.getByRole("button", { name: "View photo of Super admin" }).click();
  await page.getByRole("button", { name: "Remove photo of Super admin" }).click();
  await expect(page.getByText("Your photo removed", { exact: true })).toBeVisible();
  await expect(page.locator('a[href="/admin/profile"] img')).toHaveCount(0);
});

