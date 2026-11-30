import { expect, type Page, test } from "@playwright/test";
import { AUTH_STATE } from "./global-setup";
import { axeSerious, pending2faState, withIds } from "./helpers";

/**
 * axe (WCAG 2.0–2.2 A/AA): no serious or critical violation on the sign-in steps and the main screens, light and
 * dark, on the desktop, tablet and mobile projects (playwright.config.ts). Signed-in pages use the superadmin session from
 * global-setup; /login/2fa needs a sign-in waiting for its second factor (helpers.ts pending2faState).
 */
/** `{name}` = a demo id (helpers.ts demoIds). */
const SIGNED_IN = ["/", "/users", "/users/{admin}", "/roles", "/roles/{superadminRole}", "/roles/{adminRole}", "/permissions", "/projects", "/projects/{project}", "/audit/activity", "/audit/auth", "/me", "/me/security", "/me/sessions", "/recon-categories", "/spaces/{treasury}/members",
  "/spaces/{treasury}/sources", "/spaces/{treasury}/sources/{biSettlement}", "/spaces/{treasury}/sources/{biSettlement}?tab=quarantine", "/spaces/{treasury}/sources/{coreRtgs}",
  "/spaces/{treasury}/sources/{coreSknbi}", "/spaces/{treasury}/sources/{glNostro}", "/spaces/{treasury}/sources/{bifastIn}",
  "/spaces/{treasury}/sources/new", "/spaces/{treasury}/sources/{biSettlement}?tab=versions", "/spaces/{treasury}/sources/{biSettlement}?tab=activity",
  "/spaces/{treasury}/sources/{biSettlement}/versions/{biSettlementV1}", "/spaces/{treasury}/sources/{biSettlement}/versions/new",
  // Import monitoring and a feed's page: the E2E stack has no staging database, so their "Staging isn't set up" state
  "/imports/monitoring", "/imports/monitoring/{importFeed}",
  // The design system pages (each body mounts after hydration). /ds/visuals is left out: all of its content is vendored affectUI, which axeSerious skips.
  "/ds", "/ds/foundations", "/ds/components", "/ds/forms", "/ds/feedback", "/ds/data", "/ds/motion"];


/** The theme follows the emulated color scheme (next-themes "system"), then axe runs on the settled page. */
async function check(page: Page, dark: boolean) {
  await expect(page.locator("html")).toHaveClass(dark ? /\bdark\b/ : /^(?!.*\bdark\b)/);
  expect(await axeSerious(page)).toEqual([]);
}

for (const colorScheme of ["light", "dark"] as const) {
  const dark = colorScheme === "dark";
  test.describe(`${colorScheme}`, () => {
    test.use({ colorScheme });

    test("/login", async ({ page }) => {
      await page.goto("/login");
      await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
      await check(page, dark);
    });

    test("/login/2fa", async ({ browser }) => {
      // Its own context (the pending second factor), at the project's size and touch.
      const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use;
      const ctx = await browser.newContext({ viewport, isMobile, hasTouch, deviceScaleFactor, colorScheme, storageState: await pending2faState(browser) });
      const page = await ctx.newPage();
      expect(page.viewportSize()?.width).toBe(viewport?.width);
      await page.goto("/login/2fa");
      await expect(page.getByRole("heading", { level: 1, name: "Two-factor authentication" })).toBeVisible();
      await check(page, dark);
      await ctx.close();
    });

    test.describe("signed in", () => {
      test.use({ storageState: AUTH_STATE });
      for (const p of SIGNED_IN) {
        test(p, async ({ page, baseURL }) => {
          await page.goto(await withIds(p, baseURL));
          await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
          await page.waitForLoadState("networkidle");
          await expect(page.locator('[data-slot="body-loading"]')).toHaveCount(0);
          await check(page, dark);
        });
      }
    });
  });
}
