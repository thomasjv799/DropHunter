import { test as base, expect } from "@playwright/test";

/** Every test fails if the page breaks the Content-Security-Policy or throws. */
export const test = base.extend({
  page: async ({ page }, use) => {
    const problems = [];
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("console", (message) => {
      if (/Content.Security.Policy/i.test(message.text()))
        problems.push(message.text());
    });
    await use(page);
    expect(problems).toEqual([]);
  },
});
export { expect };
export const button = (page, name) =>
  page.getByRole("button", { name, exact: true });
/** A game in the list. Its name goes on with the price and the distance to the target. */
export const row = (page, title) =>
  page.getByRole("button", { name: new RegExp(`^${title} (₹|—)`) });
export async function openSample(page) {
  await page.goto("/");
  await button(page, "Explore with sample data").click();
  await expect(page.getByText("1–10 of 100 games")).toBeVisible();
}
const summary = {
  games: 0,
  at_target: 0,
  unknown: 0,
  stale: 0,
  last_observed: null,
};
/** A live workspace whose API answers are made up. An `error` in one becomes a 403. */
export async function signedIn(page, overrides = {}, path = "/") {
  // Synthetic identity only: no real Google/Supabase credentials or accounts.
  const session = {
    access_token: "test-access-token",
    refresh_token: "test-refresh-token",
    token_type: "bearer",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: "b08b0d32-9b0d-4ac7-b45b-c460853d7023",
      email: "private-fixture@example.test",
    },
  };
  await page.addInitScript((value) => {
    localStorage.setItem("sb-test-auth-token", JSON.stringify(value));
  }, session);
  const bodies = {
    "/api/config": {
      google: { url: "https://test.supabase.co", key: "sb_publishable_fixture" },
      sso: null,
    },
    "/api/me": { email: "private-fixture@example.test", sandbox: false },
    "/api/summary": summary,
    "/api/games": { items: [], total: 0, page: 1, limit: 10 },
    "/api/status": { games: null, watches: null },
    "/api/settings": { email: "private-notifications@example.test" },
    "/api/tokens": { items: [] },
    "/api/connections": { items: [] },
    ...overrides,
  };
  await page.route("**/api/**", (route) => {
    const body = bodies[new URL(route.request().url()).pathname] ?? {};
    return route.fulfill({
      status: body.error ? 403 : 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
  await page.goto(path);
}
