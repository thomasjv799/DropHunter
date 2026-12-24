import type { SupabaseClient } from "@supabase/supabase-js";
import type { Call, RequestOptions } from "./types.ts";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
export interface Config {
  google: { url: string; key: string } | null;
  sso: { mode: "dummy" } | null;
}
export const messageOf = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : "Connection failed. Please retry.";

async function send<T>(
  path: string,
  { method = "GET", body, as = "json" }: RequestOptions = {},
  token?: string,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch("/api" + path, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch (error) {
    throw new ApiError(
      (error as Error).name === "TimeoutError"
        ? "That took too long. Please retry."
        : "Can’t reach DropHunter. Check your connection and retry.",
      0,
    );
  }
  if (response.ok && as === "blob") return (await response.blob()) as T;
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null)
    throw new ApiError(
      data?.error ?? "Service temporarily unavailable. Please retry.",
      response.status,
    );
  return data as T;
}

export const getConfig = () => send<Config>("/config");
export async function googleClient(config: NonNullable<Config["google"]>) {
  const { createClient } = await import("@supabase/supabase-js");
  return createClient(config.url, config.key, {
    auth: { flowType: "pkce", detectSessionInUrl: true },
  });
}
export function googleCall(auth: SupabaseClient): Call {
  let user: string | undefined;
  return async (path, options) => {
    const { data } = await auth.auth.getSession();
    if (!data.session) throw new ApiError("Please sign in again.", 401);
    // Tabs share one session: never mix a new account's data into this view.
    user ??= data.session.user.id;
    if (data.session.user.id !== user)
      throw new ApiError(
        "The account changed in another tab. Reload to continue.",
        401,
      );
    return send(path, options, data.session.access_token);
  };
}

// SSO round trip. A real identity provider only changes what the server returns.
const STATE = "drophunter-sso-state",
  TOKEN = "drophunter-sso-token";
export async function startSso(email: string) {
  const state = crypto.randomUUID();
  sessionStorage.setItem(STATE, state);
  const { redirect_url } = await send<{ redirect_url: string }>("/sso/start", {
    method: "POST",
    body: { email, state },
  });
  location.assign(redirect_url);
}
export async function finishSso(params: URLSearchParams) {
  const code = params.get("sso_code"),
    state = params.get("state"),
    expected = sessionStorage.getItem(STATE);
  sessionStorage.removeItem(STATE);
  if (!code || !state || state !== expected)
    throw new ApiError("That sign-in link isn’t valid. Please try again.", 401);
  const { access_token } = await send<{ access_token: string }>(
    "/sso/callback",
    { method: "POST", body: { code, state } },
  );
  sessionStorage.setItem(TOKEN, access_token);
}
export const ssoToken = () => sessionStorage.getItem(TOKEN);
export const clearSso = () => sessionStorage.removeItem(TOKEN);
export const ssoIdentity = (token: string) =>
  send<{ email: string; sandbox: boolean }>("/me", {}, token);
