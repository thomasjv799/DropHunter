import { button, expect, openSample, test } from "./fixtures.js";

test("creates, copies and revokes an assistant token", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openSample(page);
  await button(page, "Settings").click();
  await button(page, "Create token").click();
  await expect(page.getByRole("alert")).toContainText("Enter a name");
  await page.getByLabel("Token name").fill("Claude on my laptop");
  await button(page, "Read and change").click();
  await button(page, "Create token").click();

  await expect(
    page.getByRole("heading", { name: "Copy your token now" }),
  ).toBeFocused();
  await button(page, "Copy claude code command").click();
  const command = await page.evaluate(() => navigator.clipboard.readText());
  expect(command).toBe(
    'claude mcp add --transport http drophunter http://127.0.0.1:8082/mcp --header "Authorization: Bearer dhmcp_sample-token-that-opens-nothing"',
  );
  await expect(page.getByText(/^Read and change · Never used/)).toBeVisible();

  await button(page, "Done").click();
  await expect(page.getByText("dhmcp_")).toHaveCount(0);
  await page.keyboard.press("Tab"); // The keyboard carries on from here, not the page top.
  await expect(button(page, "Revoke Claude on my laptop")).toBeFocused();
  await button(page, "Revoke Claude on my laptop").click();
  await expect(page.getByRole("dialog")).toContainText("lose access right away");
  await button(page, "Revoke").click();
  await expect(page.getByText("Claude on my laptop revoked")).toBeVisible();
  await expect(button(page, "Revoke Claude on my laptop")).toHaveCount(0);
});
