import type { SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";
import { SignIn, type SignInState } from "./features/SignIn.tsx";
import { WorkspaceView } from "./features/WorkspaceView.tsx";
import {
  ApiError,
  clearSso,
  finishSso,
  getConfig,
  googleCall,
  googleClient,
  messageOf,
  ssoIdentity,
  ssoToken,
} from "./lib/api.ts";
import type { Call } from "./lib/types.ts";

interface Session {
  id: number;
  call: Call;
  account: string;
  banner?: string;
}
const DEMO = "Sample workspace. Changes stay in this tab and reset on reload.";

export function App() {
  const [session, setSession] = useState<Session | null>(null),
    [signIn, setSignIn] = useState<SignInState>({
      loading: true,
      message: null,
      google: null,
      sso: false,
      pending: null,
    }),
    auth = useRef<SupabaseClient>(null),
    // Bumped whenever the workspace changes, so late responses are ignored.
    generation = useRef(0);

  const openSample = useCallback(async (account: string, banner: string) => {
    const id = ++generation.current,
      { createDemo } = await import("./lib/demo.ts");
    if (id === generation.current)
      setSession({ id, call: createDemo(account), account, banner });
  }, []);

  const openGoogle = useCallback(async () => {
    const id = ++generation.current,
      transport = googleCall(auth.current!);
    const lost = (error: ApiError) => {
      generation.current++;
      setSession(null);
      setSignIn((s) => ({
        ...s,
        message: error.message,
        pending:
          error.status === 403
            ? {
                retry: openGoogle,
                signOut: async () => {
                  await auth.current!.auth.signOut();
                  location.assign("/");
                },
              }
            : null,
      }));
    };
    const call: Call = async (path, options) => {
      try {
        const result = await transport(path, options);
        if (id !== generation.current) throw new Error("Session changed.");
        return result as never;
      } catch (error) {
        if (
          id === generation.current &&
          error instanceof ApiError &&
          [401, 403].includes(error.status)
        )
          lost(error);
        throw error;
      }
    };
    const me = await call<{ email?: string }>("/me");
    setSession({ id, call, account: me.email ?? "Your private workspace" });
  }, []);

  useEffect(() => {
    let current = true;
    const started = generation.current;
    const params = new URLSearchParams(location.search);
    (async () => {
      const config = await getConfig();
      if (!current) return;
      setSignIn((s) => ({ ...s, sso: !!config.sso }));
      if (config.google) {
        auth.current = await googleClient(config.google);
        if (!current) return;
        setSignIn((s) => ({
          ...s,
          google: async () => {
            const { error } = await auth.current!.auth.signInWithOAuth({
              provider: "google",
              options: { redirectTo: location.origin + "/" },
            });
            if (error) throw error;
          },
        }));
      }
      if (params.has("sso_code")) {
        history.replaceState(null, "", "/");
        await finishSso(params);
      }
      const token = config.sso && ssoToken();
      if (token) {
        try {
          const me = await ssoIdentity(token);
          if (current && started === generation.current)
            await openSample(
              me.email,
              `Signed in as ${me.email} through test SSO. ${DEMO}`,
            );
        } catch (error) {
          clearSso();
          throw error;
        }
        return;
      }
      if (!auth.current) return;
      const { data, error } = await auth.current.auth.getSession();
      if (location.search) history.replaceState(null, "", "/" + location.hash);
      if (error) throw error;
      if (!data.session && (params.has("error") || params.has("code")))
        throw new Error("Google sign-in didn’t finish. Please try again.");
      if (data.session && current && started === generation.current)
        await openGoogle();
    })()
      .catch(
        (error) =>
          current && setSignIn((s) => ({ ...s, message: messageOf(error) })),
      )
      .finally(
        () => current && setSignIn((s) => ({ ...s, loading: false })),
      );
    return () => {
      current = false;
    };
  }, [openGoogle, openSample]);

  if (!session)
    return (
      <SignIn
        state={signIn}
        onDemo={async () => {
          history.replaceState(null, "", "/");
          await openSample("Sample workspace", DEMO);
        }}
      />
    );
  return (
    <WorkspaceView
      key={session.id}
      call={session.call}
      account={session.account}
      banner={session.banner}
      onSignOut={async () => {
        clearSso();
        if (!session.banner) await auth.current?.auth.signOut();
        location.assign("/");
      }}
    />
  );
}
