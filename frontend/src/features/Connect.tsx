import { useCallback, useEffect, useState } from "react";
import { messageOf } from "../lib/api.ts";
import type { Call, ConnectionRequest } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { Segmented } from "../ui/segmented.tsx";
import { ACCESS } from "./Assistants.tsx";
import { LoadError, Skeleton } from "./bits.tsx";
import { Brand } from "./SignIn.tsx";

/** Where someone decides whether an app may use their watchlist, and how. */
export function Connect({
  call,
  account,
  request,
  onSwitch,
}: {
  call: Call;
  account: string;
  request: string;
  onSwitch: () => Promise<void>;
}) {
  const [app, setApp] = useState<ConnectionRequest | null>(null),
    [failed, setFailed] = useState<string | null>(null),
    [access, setAccess] = useState("read"),
    [problem, setProblem] = useState<string | null>(null),
    [state, setState] = useState<"asking" | "busy" | "done">("asking");
  const load = useCallback(() => {
    setFailed(null);
    call<ConnectionRequest>("/authorize/check", {
      method: "POST",
      body: { query: request },
    }).then(setApp, (error) => setFailed(messageOf(error)));
  }, [call, request]);
  useEffect(load, [load]);

  const decide = async (approve: boolean) => {
    setState("busy");
    setProblem(null);
    try {
      const { redirect_url } = await call<{ redirect_url: string }>(
        "/authorize",
        {
          method: "POST",
          body: {
            query: request,
            approve,
            can_write: approve && access === "write",
          },
        },
      );
      // A desktop app opens beside this page, which then stays on screen.
      setState("done");
      location.assign(redirect_url);
    } catch (error) {
      setProblem(messageOf(error));
      setState("asking");
    }
  };
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-5">
      <header className="flex h-16 items-center">
        <Brand />
      </header>
      <main className="flex flex-1 flex-col justify-center pt-6 pb-24">
        <div className="rounded-3xl bg-surface p-6 sm:p-7">
          {failed ? (
            <LoadError message={failed} onRetry={load} />
          ) : !app ? (
            <Skeleton rows={3} />
          ) : state === "done" ? (
            <div role="status">
              <h1 className="text-xl font-semibold tracking-tight">
                Return to the app
              </h1>
              <p className="mt-1 text-sm text-muted">
                You can close this page once the app opens.
              </p>
            </div>
          ) : app.problem ? (
            <>
              <h1 className="text-xl font-semibold tracking-tight break-words">
                {app.name} can’t connect
              </h1>
              <p className="mt-1 mb-5 text-sm text-muted">
                Its request wasn’t valid: {app.problem}
              </p>
              <Button
                size="lg"
                className="w-full"
                disabled={state === "busy"}
                onClick={() => decide(false)}
              >
                Go back
              </Button>
            </>
          ) : (
            <>
              <h1 className="text-xl font-semibold tracking-tight break-words">
                Connect {app.name}?
              </h1>
              <p className="mt-1 text-sm text-muted">
                It gets access to the watchlist of{" "}
                <span className="break-all text-ink">{account}</span>.
              </p>
              <dl className="my-5 space-y-4 text-sm">
                <div>
                  <dt className="font-medium">You’ll be sent back to</dt>
                  <dd className="break-all">{app.destination}</dd>
                  <dd className="mt-1 text-muted">
                    Apps choose their own names. Only continue if you started
                    this and recognise the address.
                  </dd>
                </div>
                <div>
                  <dt className="mb-1.5 font-medium">Access</dt>
                  <dd>
                    {app.may_write && (
                      <Segmented
                        label="Access"
                        options={ACCESS}
                        value={access}
                        onChange={setAccess}
                        className="mb-2"
                      />
                    )}
                    <p className="text-muted">
                      {access === "write"
                        ? "It can see your watchlist, prices and alerts, add games, change targets, and remove items with their price history."
                        : "It can see your watchlist, prices and alerts, but not change anything."}
                    </p>
                  </dd>
                </div>
              </dl>
              {problem && (
                <p role="alert" className="mb-3 text-sm text-danger">
                  {problem}
                </p>
              )}
              <div className="space-y-2.5">
                <Button
                  variant="primary"
                  size="lg"
                  className="w-full"
                  disabled={state === "busy"}
                  onClick={() => decide(true)}
                >
                  {state === "busy" ? "Connecting…" : "Connect"}
                </Button>
                <Button
                  size="lg"
                  className="w-full"
                  disabled={state === "busy"}
                  onClick={() => decide(false)}
                >
                  Cancel
                </Button>
              </div>
              <p className="mt-4 text-sm text-muted">
                You can disconnect it at any time in Settings.
              </p>
            </>
          )}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="mt-3 self-center"
          onClick={onSwitch}
        >
          Use another account
        </Button>
      </main>
    </div>
  );
}
