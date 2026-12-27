import { button, expect, openSample, row, test } from "./fixtures.js";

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
    const answer = await handlers[key]?.();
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
    await route.fulfill({ json: answer ?? body });
  });
}

test("a price that never changed, or is free, still draws", async ({ page }) => {
  await live(page);
  await page.goto("/");
  for (const title of ["Alpha", "Beta"]) {
    await row(page, title).click();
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
  await row(page, "Alpha").click();
  await button(page, "Edit target").click();
  await button(dialog, "Save target").click();
  await button(dialog, "Cancel").click();
  await row(page, "Beta").click();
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

test("tracking a game twice says its target did not change", async ({ page }) => {
  await live(page, {
    "POST /api/search": () => ({ title: "Alpha", selection: "signed" }),
    "POST /api/games": () => ({ id: "a", existing: true }),
  });
  await page.goto("/");
  await button(page, "Track a game").click();
  const dialog = page.getByRole("dialog", { name: "Track a PC game" });
  await dialog.getByLabel("Game title").fill("alpha");
  await dialog.getByLabel("Target price").fill("300");
  await button(dialog, "Find game").click();
  await button(dialog, "Confirm and track").click();
  await expect(
    page.getByText("You already track Alpha. Its target hasn’t changed."),
  ).toBeVisible();
});

test("a dialog keeps what is typed the moment it opens", async ({ page }) => {
  await openSample(page);
  // From inside the page: a test step would usually come too late to notice.
  const typed = page.evaluate(
    () =>
      new Promise((resolve) =>
        new MutationObserver((_, observer) => {
          if (!document.querySelector("dialog[open]")) return;
          observer.disconnect();
          document.execCommand("insertText", false, "alpha");
          setTimeout(
            () => resolve(document.querySelector("dialog[open] input").value),
            200,
          );
        }).observe(document, { subtree: true, attributeFilter: ["open"] }),
      ),
  );
  await button(page, "Track a game").click();
  expect(await typed).toBe("alpha");
});

test("a pressed button keeps keyboard focus while it works", async ({ page }) => {
  let release,
    searches = 0;
  const held = new Promise((resolve) => (release = resolve));
  await live(page, { "POST /api/search": () => (searches++, held) });
  await page.goto("/");
  await button(page, "Track a game").click();
  const dialog = page.getByRole("dialog", { name: "Track a PC game" });
  await dialog.getByLabel("Game title").fill("alpha");
  await button(dialog, "Find game").press("Enter");
  await expect(button(dialog, "Finding…")).toBeDisabled();
  await expect(button(dialog, "Finding…")).toBeFocused();
  await page.keyboard.press("Enter");
  release({ title: "Alpha", selection: "signed" });
  await expect(button(dialog, "Confirm and track")).toBeFocused();
  expect(searches).toBe(1);
});

test("keyboard focus stays on the pager at the last page", async ({ page }) => {
  await openSample(page);
  await page.getByRole("button", { name: /^At target/ }).click();
  await expect(page.getByText("1–10 of 19 games")).toBeVisible();
  const next = button(page, "Next page");
  await next.press("Enter");
  await expect(page.getByText("11–19 of 19 games")).toBeVisible();
  await expect(next).toBeDisabled();
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("11–19 of 19 games")).toBeVisible();
});

test("closing a dialog opened from the palette returns to where you were", async ({
  page,
}) => {
  await openSample(page);
  await button(page, "Edit target").focus();
  await page.keyboard.press("Control+k");
  await page.keyboard.type("No such game");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Track a PC game" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button(page, "Edit target")).toBeFocused();
});

test("a watch without a price lines up with the others", async ({ page }) => {
  const watch = (id, name, price) => ({
    id,
    name,
    price,
    target_price: 45000,
    fetched_at: price && new Date().toISOString(),
  });
  await live(page, {
    "GET /api/watches": () => ({
      items: [watch("1", "Khaki Field", null), watch("2", "PRX 40", 27000)],
    }),
  });
  await page.goto("/#watches");
  const left = async (name) =>
    (await button(page, "Remove " + name).boundingBox()).x;
  expect(await left("Khaki Field")).toBe(await left("PRX 40"));
});

test("watch names keep their room on small tablets", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 900 });
  await openSample(page);
  await button(page, "Watches").click();
  const name = page.getByRole("heading", { name: "Tissot PRX Powermatic 80" });
  expect((await name.boundingBox()).height).toBeLessThan(30); // One line.
});

test("the space beside the page dims with it behind a dialog", async ({
  page,
}) => {
  await openSample(page);
  // Room for a scroll bar, which a dialog hides and its backdrop can't cover.
  const end = (await page.locator("body").boundingBox()).width;
  expect(page.viewportSize().width).toBeGreaterThan(end);
  await button(page, "Track a game").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    // The last pixel of the page and the first one beside it.
    const png = await page.screenshot({
      animations: "disabled",
      clip: { x: end - 1, y: 300, width: 2, height: 1 },
    });
    const colours = await page.evaluate(
      async (bytes) => {
        const image = new Blob([new Uint8Array(bytes)]),
          canvas = new OffscreenCanvas(2, 1).getContext("2d");
        canvas.drawImage(await createImageBitmap(image), 0, 0);
        return [...canvas.getImageData(0, 0, 2, 1).data];
      },
      [...png],
    );
    for (const i of [0, 1, 2])
      expect(
        Math.abs(colours[i] - colours[i + 4]),
        `${colorScheme}: ${colours}`,
      ).toBeLessThan(3);
  }
});

test("high contrast themes keep edges and show what is selected", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await openSample(page);
  const fill = (locator) =>
    locator.evaluate((node) => getComputedStyle(node).backgroundColor);
  for (const [on, off] of [
    [button(page, "Games"), button(page, "Watches")],
    [button(page, "30 days"), button(page, "7 days")],
    [row(page, "Alan Wake 2"), row(page, "Celeste")],
  ])
    expect(await fill(on)).not.toBe(await fill(off));
  for (const control of [
    page.getByLabel("Search tracked games"),
    page.getByLabel("Sort games"),
    button(page, "Track a game"),
  ])
    await expect(control).toHaveCSS("border-top-width", "1px");
});

for (const target_price of [100, 0])
  test(`a target of ₹${target_price} keeps its name clear of the dates`, async ({
    page,
  }) => {
    const item = { ...game("a", "Alpha", 450), target_price };
    const checked = [600, 24, 0].map((hours) => ({
      price: 450,
      regular_price: 999,
      store: "Steam",
      fetched_at: new Date(Date.now() - hours * 3600000).toISOString(),
    }));
    await live(page, {
      "GET /api/games": () => ({ items: [item], total: 1, page: 1, limit: 10 }),
      "GET /api/games/a/history": () => ({ game: item, points: checked }),
    });
    await page.goto("/");
    const text = page.locator("article svg[role=img] text"),
      name = await text.filter({ hasText: "Target" }).boundingBox(),
      date = await text.filter({ hasText: /^\d+ [A-Z]/ }).boundingBox();
    expect(name.y + name.height).toBeLessThanOrEqual(date.y + 1);
  });

test("form fields can be told apart by autofill", async ({ page }) => {
  await openSample(page);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("combobox", { name: /commands/ })).toBeVisible();
  await expect(
    page.locator(":is(input, select):not([id], [name])"),
  ).toHaveCount(0);
});

test("the page's files are compressed, kept, and include an icon", async ({
  page,
  request,
}) => {
  const files = [];
  page.on("response", (r) => r.url().includes("/assets/") && files.push(r));
  await page.goto("/");
  await expect(button(page, "Explore with sample data")).toBeEnabled();
  expect(files.length).toBeGreaterThan(1);
  for (const file of files) {
    const headers = await file.allHeaders();
    expect(headers["content-encoding"]).toBe("gzip");
    expect(headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  }
  const icon = await page.locator("link[rel=icon]").getAttribute("href");
  const image = await request.get(icon);
  expect(image.headers()["content-type"]).toContain("image/svg+xml");
  // Names change with their content, so only these files may be kept.
  for (const path of ["/", "/assets/gone.js", "/api/config"])
    expect((await request.get(path)).headers()["cache-control"]).toBe("no-store");
});

test.describe("phone", () => {
  test.use({
    viewport: { width: 360, height: 800 },
    hasTouch: true,
    isMobile: true,
  });
  test("the sheet shows save messages and stays closed after leaving", async ({
    page,
  }) => {
    await openSample(page);
    await button(page, "Watches").click();
    await button(page, "Games").click();
    await row(page, "Celeste").click();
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
  // The title wraps at 320 px in every font; from 412 px the button fits beside a short one.
  for (const width of [320, 360, 430])
    test(`nothing jumps while the page loads at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      let showGames, showRest;
      const games = new Promise((resolve) => (showGames = resolve)),
        rest = new Promise((resolve) => (showRest = resolve));
      await live(page, {
        "GET /api/games": () => games,
        "GET /api/summary": () =>
          rest.then(() => ({ games: 59, at_target: 17, unknown: 0, stale: 0 })),
        "GET /api/status": () =>
          rest.then(() => ({
            games: { status: "ok", finished_at: new Date().toISOString() },
          })),
      });
      await page.goto("/");
      await expect(page.getByRole("status", { name: "Loading" })).toBeVisible();
      // The rows are taller than their placeholder and would push the pager down.
      await expect(button(page, "Next page")).toHaveCount(0);
      showGames();
      const before = await row(page, "Alpha").boundingBox();
      await expect(button(page, "Next page")).toBeVisible();
      showRest();
      await expect(page.getByText(/^Prices checked/)).toBeVisible();
      await expect(page.getByRole("heading", { level: 1 })).toContainText("17");
      expect(await row(page, "Alpha").boundingBox()).toEqual(before);
    });

  test("a long store name gives way to the distance from the target", async ({
    page,
  }) => {
    const item = {
      ...game("a", "Alpha", 2696),
      store: "GreenManGaming",
      target_price: 1234.5,
    };
    await live(page, {
      "GET /api/games": () => ({ items: [item], total: 1, page: 1, limit: 10 }),
    });
    await page.goto("/");
    const gap = row(page, "Alpha").getByText("₹1,461.50 above target");
    expect(await gap.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  });
});
