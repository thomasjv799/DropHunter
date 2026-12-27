import { button, expect, test } from "./fixtures.js";

const summary = {
  games: 0,
  at_target: 0,
  unknown: 0,
  stale: 0,
  last_observed: null,
};
async function signedIn(page, overrides = {}) {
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
  await page.goto("/");
}

test("revoked live session cannot leave private settings visible in demo mode", async ({
  page,
}) => {
  await signedIn(page, { "/api/activity": { error: "Your access was revoked." } });
  await button(page, "Settings").click();
  await expect(page.getByLabel("Notification email")).toHaveValue(
    "private-notifications@example.test",
  );
  await expect(page.getByText("private-fixture@example.test")).toBeVisible();
  await button(page, "Activity").click();
  await expect(page.getByText("Your access was revoked.")).toBeVisible();
  await expect(button(page, "Check approval again")).toBeVisible();
  await button(page, "Explore with sample data").click();
  await expect(page.getByText("1–10 of 100 games")).toBeVisible();
  await expect(page.getByText("private-fixture@example.test")).toHaveCount(0);
  await button(page, "Settings").click();
  await expect(page.getByLabel("Notification email")).toHaveValue("");
  await expect(page.getByText("private-fixture@example.test")).toHaveCount(0);
});

test("stopped price checks are announced on the overview", async ({ page }) => {
  await signedIn(page, {
    "/api/status": {
      games: { status: "ok", finished_at: "2026-01-01T00:00:00Z" },
      watches: null,
    },
  });
  await expect(page.getByText(/Price checks look paused/)).toBeVisible();
});

test("a new token stays on screen when the list cannot reload", async ({ page }) => {
  await signedIn(page);
  await page.route("**/api/tokens", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 201,
          json: { token: "dhmcp_shown-only-once", item: { id: "1" } },
        })
      : route.fulfill({ status: 500, json: { error: "Please retry." } }),
  );
  // The first load works; only the reload after creating the token fails.
  await page.route("**/api/tokens", (route) => route.fulfill({ json: { items: [] } }), {
    times: 1,
  });
  await button(page, "Settings").click();
  await page.getByLabel("Token name").fill("Laptop");
  await button(page, "Create token").click();
  await expect(page.getByText("Please retry.")).toBeVisible();
  await expect(page.getByText("dhmcp_shown-only-once", { exact: true })).toBeVisible();
});
