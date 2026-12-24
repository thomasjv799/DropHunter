import { button, expect, test } from "./fixtures.js";

test.use({ baseURL: "http://127.0.0.1:8083" });

test("test SSO completes the round trip into the sample workspace only", async ({
  page,
}) => {
  await page.goto("/");
  await expect(button(page, "Continue with Google")).toBeDisabled();
  await button(page, "Continue with SSO").click();
  await page.getByLabel("Work email").fill("not-an-email");
  await button(page, "Continue").click();
  await expect(page.getByRole("alert")).toContainText("valid email");
  await page.getByLabel("Work email").fill("sam@company.example");
  await button(page, "Continue").click();
  await expect(
    page.getByText("Signed in as sam@company.example through test SSO.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.getByText("1–10 of 100 games")).toBeVisible();
  expect(new URL(page.url()).search).toBe("");

  const token = await page.evaluate(() =>
    sessionStorage.getItem("drophunter-sso-token"),
  );
  const response = await page.request.get("/api/games", {
    headers: { Authorization: "Bearer " + token },
  });
  expect(response.status()).toBe(403);

  await page.reload();
  await expect(page.getByText("1–10 of 100 games")).toBeVisible();
  await button(page, "Sign out").click();
  await expect(button(page, "Continue with SSO")).toBeVisible();
});

test("a sign-in response this browser did not start is refused", async ({
  page,
}) => {
  await page.goto("/?sso_code=forged&state=0123456789abcdef");
  await expect(page.getByRole("status")).toContainText("isn’t valid");
  await expect(page.getByRole("navigation")).toHaveCount(0);
});
