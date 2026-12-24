import { readFile } from "node:fs/promises";
import { button, expect, openSample, test } from "./fixtures.js";

const chart = (page) => page.getByRole("img", { name: /recorded prices/ });

test.describe("desktop", () => {
  test.beforeEach(({ page }) => openSample(page));

  test("100 games paginate, search, select, and change date range", async ({
    page,
  }) => {
    await button(page, "Celeste").click();
    await expect(chart(page)).toHaveAccessibleName(
      "Celeste: 60 recorded prices in 30 days",
    );
    await button(page, "7 days").click();
    await expect(chart(page)).toHaveAccessibleName(
      "Celeste: 14 recorded prices in 7 days",
    );
    await button(page, "Next page").click();
    await expect(page.getByText("11–20 of 100 games")).toBeVisible();
    const search = page.getByRole("textbox", { name: "Search tracked games" });
    await search.fill("No such game");
    await expect(page.getByText("No matching games")).toBeVisible();
    await search.fill("Hades");
    await expect(page.getByText("1–1 of 1 games")).toBeVisible();
  });

  test("chart points can be inspected with the keyboard", async ({ page }) => {
    await button(page, "Celeste").click();
    const region = page.getByRole("group", { name: /^Price history/ });
    await region.focus();
    await page.keyboard.press("Home");
    const first = await page.locator("article p[aria-live]").textContent();
    expect(first).toMatch(/^₹[\d,]+, (Steam|GOG) · /);
    await page.keyboard.press("End");
    await expect(page.locator("article p[aria-live]")).not.toHaveText(first);
  });

  test("editing target validates inline and updates the selected game", async ({
    page,
  }) => {
    await button(page, "Celeste").click();
    await button(page, "Edit target").click();
    const dialog = page.getByRole("dialog", { name: "Edit target" });
    await dialog.getByLabel("Target price").fill("lots");
    await button(dialog, "Save target").click();
    await expect(dialog.getByRole("alert")).toContainText("between ₹0");
    await dialog.getByLabel("Target price").fill("999");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(
      page.locator("article").getByText("Target: ₹999"),
    ).toBeVisible();
  });

  test("game limit rejects addition and removal allows confirmed addition", async ({
    page,
  }) => {
    const track = page.getByRole("dialog", { name: "Track a PC game" });
    const add = async () => {
      await button(page, "Track a game").click();
      await track.getByLabel("Game title").fill("New test game");
      await button(track, "Find game").click();
      await button(track, "Confirm and track").click();
    };
    await add();
    await expect(track.getByRole("alert")).toContainText("100 games");
    await button(track, "Cancel").click();
    await button(page, "Celeste").click();
    await button(page, "Remove Celeste").click();
    const confirm = page.getByRole("dialog", { name: "Remove Celeste?" });
    await button(confirm, "Keep tracking").click();
    await expect(page.getByText("1–10 of 100 games")).toBeVisible();
    await button(page, "Remove Celeste").click();
    await button(confirm, "Remove").click();
    await expect(page.getByText("1–10 of 99 games")).toBeVisible();
    await add();
    await expect(track).toBeHidden();
    await expect(page.getByText("1–10 of 100 games")).toBeVisible();
  });

  test("command palette finds games beyond the current page", async ({
    page,
  }) => {
    await page.keyboard.press("Control+k");
    await page.keyboard.type("Stardew");
    await expect(
      page.getByRole("option", { name: /Stardew Valley/ }),
    ).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Stardew Valley" }),
    ).toBeVisible();
    await page.keyboard.press("Control+k");
    await page.keyboard.type("dark");
    await page.getByRole("option", { name: "Use dark theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("watch targets change and watches can be removed", async ({ page }) => {
    await button(page, "Watches").click();
    await button(page, "Edit target for Casio G-Shock G1714").click();
    const dialog = page.getByRole("dialog", { name: "Edit target" });
    await dialog.getByLabel("Target price").fill("");
    await button(dialog, "Save target").click();
    await expect(dialog.getByRole("alert")).toHaveText("Enter a target price.");
    await dialog.getByLabel("Target price").fill("20,000");
    await button(dialog, "Save target").click();
    await expect(page.getByText("₹6,995 above target")).toBeVisible();
    await button(page, "Remove Casio G-Shock G1714").click();
    await button(page.getByRole("dialog"), "Remove").click();
    await expect(
      page.getByRole("heading", { name: "Casio G-Shock G1714" }),
    ).toHaveCount(0);
  });

  test("watchlist exports as CSV and back returns to the last page", async ({
    page,
  }) => {
    await button(page, "Activity").click();
    await expect(page.getByRole("img", { name: "Watch" })).toBeVisible();
    await button(page, "Settings").click();
    const download = page.waitForEvent("download");
    await button(page, "Export as CSV").click();
    const file = await (await download).path();
    const lines = (await readFile(file, "utf8")).trim().split("\r\n");
    expect(lines).toHaveLength(104);
    expect(lines[0]).toBe(
      "type,title,latest_price,target_price,store,last_checked",
    );
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test.beforeEach(({ page }) => openSample(page));

  test("game sheet opens, drags away, and nothing overflows", async ({
    page,
  }) => {
    const fits = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
    expect(await fits()).toBe(true);
    await button(page, "Celeste").click();
    const sheet = page.getByRole("dialog", { name: "Game details" });
    await expect(sheet.getByRole("heading", { name: "Celeste" })).toBeVisible();
    await expect(chart(page)).toBeVisible();
    expect(await fits()).toBe(true);
    // Wait for the opening spring to settle, then drag the handle down.
    await expect
      .poll(() => sheet.evaluate((node) => node.style.transform))
      .toBe("");
    const box = await sheet.boundingBox();
    await page.mouse.move(195, box.y + 15);
    await page.mouse.down();
    await page.mouse.move(195, box.y + 40);
    await page.mouse.up();
    await expect(sheet).toBeVisible();
    await page.mouse.move(195, box.y + 15);
    await page.mouse.down();
    await page.mouse.move(195, box.y + 500, { steps: 6 });
    await page.mouse.up();
    await expect(sheet).toBeHidden();
  });

  test("preferences save from the bottom bar", async ({ page }) => {
    await button(page, "Settings").click();
    await page.getByLabel("Notification email").fill("demo@example.com");
    await button(page, "Save preferences").click();
    await expect(page.getByText("Preferences saved.")).toBeVisible();
  });
});
