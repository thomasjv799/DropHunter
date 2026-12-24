import { defineConfig } from "@playwright/test";

const server = (port, env) => ({
  command: `cd .. && python -m flask --app 'web.app:create_app()' run --port ${port}`,
  url: `http://127.0.0.1:${port}/healthz`,
  reuseExistingServer: !process.env.CI,
  env,
});
export default defineConfig({
  testDir: "./e2e",
  use: { baseURL: "http://127.0.0.1:8082", browserName: "chromium" },
  webServer: [
    server(8082, {}),
    server(8083, {
      SSO_MODE: "dummy",
      WEB_SECRET_KEY: "browser-test-signing-secret-not-for-production",
    }),
  ],
});
