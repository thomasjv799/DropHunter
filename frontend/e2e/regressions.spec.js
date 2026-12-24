import { button, expect, openSample, test } from "./fixtures.js";

test("removing the selected first game moves on to a game that exists", async ({
  page,
}) => {
  await openSample(page);
  await expect(page.locator("article h2")).toHaveText("Alan Wake 2");
  await button(page, "Remove Alan Wake 2").click();
  await button(page.getByRole("dialog"), "Remove").click();
  await expect(page.locator("article h2")).toHaveText("Armored Core VI");
  await expect(page.getByText("Alan Wake 2 removed")).toBeVisible();
});

test("a cancelled target edit is forgotten", async ({ page }) => {
  await openSample(page);
  const dialog = page.getByRole("dialog", { name: "Edit target" });
  await button(page, "Edit target").click();
  const field = dialog.getByLabel("Target price");
  const before = await field.inputValue();
  await field.fill("lots");
  await button(dialog, "Save target").click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await button(dialog, "Cancel").click();
  await button(page, "Edit target").click();
  await expect(field).toHaveValue(before);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});

test("pressing Enter early in the palette waits for the match", async ({
  page,
}) => {
  await openSample(page);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("Stardew");
  await page.keyboard.press("Enter");
  await expect(page.locator("article h2")).toHaveText("Stardew Valley");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

const game = (id, title, price) => ({
  id,
  title,
  price,
  target_price: null,
  store: "Steam",
  fetched_at: new Date().toISOString(),
});
async function live(page, handlers = {}) {
  await page.addInitScript(() =>
    localStorage.setItem(
      "sb-test-auth-token",
      JSON.stringify({
        access_token: "t",
        refresh_token: "r",
        token_type: "bearer",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: "b08b0d32-9b0d-4ac7-b45b-c460853d7023" },
      }),
    ),
  );
  const games = [game("a", "Alpha", 499), game("b", "Beta", 0)];
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname,
      key = route.request().method() + " " + path,
      id = path.split("/")[3];
    await handlers[key]?.();
    const body = {
      "/api/config": {
        google: { url: "https://test.supabase.co", key: "sb_publishable_x" },
        sso: null,
      },
      "/api/me": { email: "live@example.test", sandbox: false },
      "/api/summary": { games: 2, at_target: 0, unknown: 0, stale: 0 },
      "/api/status": { games: null, watches: null },
      "/api/games": { items: games, total: 2, page: 1, limit: 10 },
    }[path] ?? {
      game: games.find((g) => g.id === id),
      points: [48, 24, 0].map((hours) => ({
        price: games.find((g) => g.id === id)?.price,
        regular_price: 999,
        store: "Steam",
        fetched_at: new Date(Date.now() - hours * 3600000).toISOString(),
      })),
    };
    await route.fulfill({ json: body });
  });
}

test("a price that never changed, or is free, still draws", async ({ page }) => {
  await live(page);
  await page.goto("/");
  for (const title of ["Alpha", "Beta"]) {
    await button(page, title).click();
    await expect(
      page.getByRole("img", { name: `${title}: 3 recorded` }),
    ).toBeVisible();
    expect(await page.locator("article svg[role=img]").innerHTML()).not.toMatch(
      /NaN|Infinity/,
    );
  }
});

test("a slow save closes only its own dialog", async ({ page }) => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await live(page, { "PATCH /api/games/a": () => held });
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "Edit target" });
  await button(page, "Alpha").click();
  await button(page, "Edit target").click();
  await button(dialog, "Save target").click();
  await button(dialog, "Cancel").click();
  await button(page, "Beta").click();
  await button(page, "Edit target").click();
  await dialog.getByLabel("Target price").fill("321");
  release();
  await expect(page.getByText("Alpha: alerting")).toBeVisible();
  await expect(dialog.getByLabel("Target price")).toHaveValue("321");
});

test("choosing sample data wins over a session still loading", async ({
  page,
}) => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await live(page, { "GET /api/config": () => held });
  await page.goto("/");
  await button(page, "Explore with sample data").click();
  await expect(page.getByText("1–10 of 100 games")).toBeVisible();
  const config = page.waitForResponse("**/api/config");
  release();
  await config;
  await page.waitForTimeout(500);
  await expect(page.getByText("1–10 of 100 games")).toBeVisible();
});

test("a refused Google sign-in is explained", async ({ page }) => {
  await live(page);
  await page.addInitScript(() => localStorage.clear());
  await page.goto("/?error=access_denied");
  await expect(page.getByText("Google sign-in didn’t finish")).toBeVisible();
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("the sheet shows save messages and stays closed after leaving", async ({
    page,
  }) => {
    await openSample(page);
    await button(page, "Watches").click();
    await button(page, "Games").click();
    await button(page, "Celeste").click();
    await button(page, "Edit target").click();
    await button(
      page.getByRole("dialog", { name: "Edit target" }),
      "Save target",
    ).click();
    const toast = page.getByText("Celeste: target set to");
    await expect(toast).toBeVisible();
    expect(await toast.evaluate((n) => !!n.closest("dialog.sheet"))).toBe(true);
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Watches" })).toBeVisible();
    await button(page, "Games").click();
    await expect(page.getByText("1–10 of 100 games")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});
