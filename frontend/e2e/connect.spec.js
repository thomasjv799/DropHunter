import { button, expect, openSample, signedIn, test } from "./fixtures.js";

const REQUEST = "?client_id=app&state=s%261&redirect_uri=https%3A%2F%2Fapp.example%2Fcb";
const APP = {
  name: "Claude",
  destination: "app.example",
  may_write: true,
  problem: null,
};
/** Opens the consent page and records what it decides. */
async function connect(page, app = APP) {
  const decisions = [];
  await page.route("https://app.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Back in the app</h1>" }),
  );
  await signedIn(page, { "/api/authorize/check": app }, "/authorize" + REQUEST);
  await page.route("**/api/authorize", (route) => {
    decisions.push(route.request().postDataJSON());
    return route.fulfill({
      json: { redirect_url: "https://app.example/cb?state=s%261" },
    });
  });
  return decisions;
}

test("connecting an app is read only unless chosen", async ({ page }) => {
  const decisions = await connect(page);
  await expect(page.getByRole("heading", { name: "Connect Claude?" })).toBeVisible();
  await expect(page.getByText("app.example", { exact: true })).toBeVisible();
  await expect(page.getByText("private-fixture@example.test")).toBeVisible();
  await expect(page.getByText("but not change anything")).toBeVisible();
  await button(page, "Connect").click();
  await expect(page.getByRole("heading", { name: "Back in the app" })).toBeVisible();
  expect(decisions).toEqual([{ query: REQUEST, approve: true, can_write: false }]);
});

test("change access must be chosen, and cancelling grants nothing", async ({
  page,
}) => {
  const decisions = await connect(page);
  await button(page, "Read and change").click();
  await expect(page.getByText("remove items with their price history")).toBeVisible();
  await button(page, "Cancel").click();
  await expect(page.getByRole("heading", { name: "Back in the app" })).toBeVisible();
  expect(decisions).toEqual([{ query: REQUEST, approve: false, can_write: false }]);
});

test("an app that only reads is not offered more", async ({ page }) => {
  await connect(page, { ...APP, may_write: false });
  await expect(button(page, "Connect")).toBeVisible();
  await expect(button(page, "Read and change")).toHaveCount(0);
});

test("an invalid request can only go back", async ({ page }) => {
  const decisions = await connect(page, { ...APP, problem: "PKCE is required." });
  await expect(page.getByText("PKCE is required.")).toBeVisible();
  await expect(button(page, "Connect")).toHaveCount(0);
  await button(page, "Go back").click();
  await expect.poll(() => decisions.length).toBe(1);
  expect(decisions[0].approve).toBe(false);
});

test("a refused request is explained without leaving the page", async ({ page }) => {
  await signedIn(page, {}, "/authorize" + REQUEST);
  await page.route("**/api/authorize/check", (route) =>
    route.fulfill({ status: 400, json: { error: "DropHunter doesn’t recognise this app." } }),
  );
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("doesn’t recognise");
  await expect(button(page, "Connect")).toHaveCount(0);
});

test("the request survives signing in with Google", async ({ page }) => {
  await page.route("**/api/config", (route) =>
    route.fulfill({
      json: {
        google: { url: "https://test.supabase.co", key: "sb_publishable_fixture" },
        sso: { mode: "dummy" },
      },
    }),
  );
  // Stands in for Google and Supabase: straight back, without having signed in.
  let returnTo;
  await page.route("https://test.supabase.co/**", (route) => {
    returnTo = new URL(route.request().url()).searchParams.get("redirect_to");
    return route.fulfill({
      status: 302,
      headers: { location: returnTo + "?error=access_denied" },
    });
  });
  await page.goto("/authorize" + REQUEST);
  await expect(
    page.getByRole("heading", { name: "Sign in to connect an app" }),
  ).toBeVisible();
  await expect(button(page, "Explore with sample data")).toHaveCount(0);
  await expect(button(page, "Continue with SSO")).toHaveCount(0);
  await button(page, "Continue with Google").click();
  await expect(page.getByRole("status")).toContainText("didn’t finish");
  expect(new URL(returnTo).pathname).toBe("/"); // The only address Supabase allows.
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(
    "/authorize" + REQUEST,
  );
  // It is used once: a later visit opens the dashboard.
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
});

test("a connected app can be disconnected in Settings", async ({ page }) => {
  await openSample(page);
  await button(page, "Settings").click();
  await button(page, "Disconnect Claude").click();
  await expect(page.getByRole("dialog")).toContainText("loses access right away");
  await button(page, "Disconnect").click();
  await expect(page.getByText("Claude disconnected")).toBeVisible();
  await expect(button(page, "Disconnect Claude")).toHaveCount(0);
});
