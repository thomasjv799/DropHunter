import { ArrowLeft, Building2 } from "lucide-react";
import { useState } from "react";
import { messageOf, startSso } from "../lib/api.ts";
import { Button } from "../ui/button.tsx";
import { Field } from "../ui/field.tsx";

export const Brand = () => (
  <a
    href="/"
    className="flex items-center gap-1.5 rounded text-lg font-semibold tracking-tight"
  >
    DropHunter
    <svg aria-hidden viewBox="0 0 16 16" className="size-4 text-brand">
      <path
        d="M2 3h5v5h5v4.5M9 10l3 3 3-3"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  </a>
);
const GoogleMark = () => (
  <svg aria-hidden viewBox="0 0 24 24" className="size-5">
    <path
      fill="#4285F4"
      d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.500 5.500 0 0 1-2.400 3.600v3h3.900c2.300-2.100 3.500-5.200 3.500-8.700z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.200 0 6-1.100 8-2.900l-3.900-3c-1.100.700-2.500 1.200-4.100 1.200-3.100 0-5.800-2.100-6.700-5h-4v3.100A12 12 0 0 0 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.300 14.300a7.200 7.200 0 0 1 0-4.600V6.600h-4a12 12 0 0 0 0 10.800l4-3.100z"
    />
    <path
      fill="#EA4335"
      d="M12 4.800c1.800 0 3.300.600 4.600 1.800l3.400-3.400A12 12 0 0 0 1.300 6.600l4 3.100c.900-2.900 3.600-4.900 6.700-4.900z"
    />
  </svg>
);

export interface SignInState {
  loading: boolean;
  message: string | null;
  google: (() => Promise<void>) | null;
  sso: boolean;
  /** Signed in, but the owner has not approved the account. */
  pending: { retry: () => Promise<void>; signOut: () => Promise<void> } | null;
}
export function SignIn({
  state,
  connecting,
  onDemo,
}: {
  state: SignInState;
  /** Signing in to let another app in, so sample data is no use. */
  connecting: boolean;
  onDemo: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false),
    [problem, setProblem] = useState<string | null>(null),
    [work, setWork] = useState(false),
    [email, setEmail] = useState("");
  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const message = problem ?? state.message;
  return (
    <div className="mx-auto flex min-h-dvh max-w-6xl flex-col px-5 sm:px-8">
      <header className="flex h-16 items-center">
        <Brand />
      </header>
      <main className="grid flex-1 items-center gap-10 pt-6 pb-16 lg:grid-cols-[1fr_22rem] lg:gap-20">
        <div>
          <h1 className="text-[clamp(2.75rem,8vw,5.5rem)] leading-[0.98] font-semibold tracking-[-0.045em]">
            Buy it when it drops.
          </h1>
          <p className="mt-5 max-w-[34rem] text-lg text-muted">
            Set the price you’d pay for a game. DropHunter checks the stores
            twice a day and messages you when it gets there.
          </p>
          <Drop />
        </div>
        <section
          aria-label="Sign in"
          className="rounded-3xl bg-surface p-6 sm:p-7"
        >
          {work ? (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                act(() => startSso(email.trim()));
              }}
            >
              <Button
                variant="ghost"
                size="sm"
                className="mb-4 -ml-3"
                onClick={() => {
                  setWork(false);
                  setProblem(null);
                }}
              >
                <ArrowLeft aria-hidden className="size-4" />
                Back
              </Button>
              <h2 className="text-xl font-semibold tracking-tight">
                Sign in with SSO
              </h2>
              <p className="mt-1 mb-5 text-sm text-muted">
                This server uses a test identity provider. Any work email opens
                the sample workspace, not real watchlists.
              </p>
              <Field
                label="Work email"
                type="email"
                autoComplete="email"
                autoFocus
                placeholder="you@company.com"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setProblem(null);
                }}
                error={problem}
              />
              <Button
                variant="primary"
                size="lg"
                type="submit"
                disabled={busy}
                className="mt-5 w-full"
              >
                {busy ? "Redirecting…" : "Continue"}
              </Button>
            </form>
          ) : (
            <>
              <h2 className="text-xl font-semibold tracking-tight">
                {state.pending
                  ? "Waiting for approval"
                  : connecting
                    ? "Sign in to connect an app"
                    : "Sign in"}
              </h2>
              <p
                role="status"
                className="mt-1 mb-5 min-h-10 text-sm text-muted"
              >
                {message ??
                  (state.loading
                    ? "Connecting to the sign-in service…"
                    : connecting
                      ? "You’ll choose what the app can do before it gets any access."
                      : "Access needs the owner’s approval, and is linked to your Discord watchlist.")}
              </p>
              <div className="space-y-2.5">
                {state.pending ? (
                  <>
                    <Button
                      variant="primary"
                      size="lg"
                      className="w-full"
                      disabled={busy}
                      onClick={() => act(state.pending!.retry)}
                    >
                      Check approval again
                    </Button>
                    <Button
                      size="lg"
                      className="w-full"
                      disabled={busy}
                      onClick={() => act(state.pending!.signOut)}
                    >
                      Use another account
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="lg"
                      className="w-full"
                      disabled={busy || !state.google}
                      onClick={() => act(state.google!)}
                    >
                      <GoogleMark />
                      Continue with Google
                    </Button>
                    {state.sso && !connecting && (
                      <Button
                        size="lg"
                        className="w-full"
                        disabled={busy}
                        onClick={() => setWork(true)}
                      >
                        <Building2 aria-hidden className="size-5" />
                        Continue with SSO
                      </Button>
                    )}
                  </>
                )}
              </div>
              {!connecting && (
                <div className="mt-5 border-t border-line pt-4">
                  <Button
                    variant="ghost"
                    className="w-full"
                    disabled={busy}
                    onClick={() => act(onDemo)}
                  >
                    Explore with sample data
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  );
}

/** The product in one line: a price stepping down until it crosses a target. */
const Drop = () => (
  <svg
    aria-hidden
    viewBox="0 0 640 190"
    className="mt-10 w-full max-w-[40rem] max-lg:hidden"
  >
    <path
      d="M0 142H640"
      className="stroke-muted"
      strokeWidth={1.5}
      strokeDasharray="6 4"
    />
    <text x={0} y={166} className="fill-muted text-sm">
      Your price ₹999
    </text>
    <path
      pathLength={1}
      d="M2 24H112V52H214V36H300V84H398V66H462V112H548V158H618"
      fill="none"
      className="draw stroke-brand"
      strokeWidth={4}
      strokeLinejoin="round"
      strokeLinecap="round"
    />
    <circle
      cx={618}
      cy={158}
      r={9}
      strokeWidth={4}
      className="fill-brand stroke-canvas"
    />
  </svg>
);
