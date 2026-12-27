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
