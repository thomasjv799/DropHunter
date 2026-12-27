import { Download, Gamepad2, Pencil, Trash2, Watch } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { messageOf } from "../lib/api.ts";
import { setTheme, useQuery, useTheme, type Theme } from "../lib/hooks.ts";
import { ago, formatMoney, priceStatus } from "../lib/model.ts";
import type { Alert, Watch as WatchItem } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { Field } from "../ui/field.tsx";
import { Segmented } from "../ui/segmented.tsx";
import {
  Empty,
  gapText,
  LoadError,
  Skeleton,
  StatusBadge,
  TargetRail,
} from "./bits.tsx";
import { useRestoreFocus, useWorkspace } from "./context.ts";
import { Assistants } from "./Assistants.tsx";
import { Checks } from "./Overview.tsx";

const Heading = ({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) => (
  <header className="pt-8 pb-6 sm:pt-12">
    <h1 className="text-[clamp(1.875rem,5vw,3rem)] leading-[1.05] font-semibold tracking-[-0.03em]">
      {title}
    </h1>
    {children}
  </header>
);

export function Watches() {
  const { call, version, editTarget, confirmRemove } = useWorkspace(),
    { data, error, retry } = useQuery<{ items: WatchItem[] }>(
      call,
      "/watches",
      version,
    );
  useRestoreFocus(data);
  return (
    <>
      <Heading title="Watches">
        <Checks kind="watches" />
      </Heading>
      <section className="rounded-3xl bg-surface p-2">
        {error ? (
          <LoadError message={error} onRetry={retry} />
        ) : !data ? (
          <Skeleton rows={3} />
        ) : !data.items.length ? (
          <Empty title="No watches tracked">
            Send the Discord bot a Swiss Time House link and a target price to
            start.
          </Empty>
        ) : (
          <ul>
            {data.items.map((watch) => (
              <li
                key={watch.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 rounded-2xl px-4 py-3.5 sm:grid-cols-[minmax(0,1fr)_9rem_8rem_auto]"
              >
                <div className="min-w-0">
                  <h2 className="font-medium break-words">{watch.name}</h2>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
                    <StatusBadge status={priceStatus(watch)} />
                    {gapText(watch.price, watch.target_price)}
                  </p>
                </div>
                {/* Holds its column even when there is no price to mark. */}
                <div className="max-sm:hidden">
                  <TargetRail price={watch.price} target={watch.target_price} />
                </div>
                <div className="text-right">
                  <p className="font-semibold tabular-nums">
                    {formatMoney(watch.price)}
                  </p>
                  {watch.fetched_at && (
                    <p className="text-xs text-muted">
                      {ago(watch.fetched_at)}
                    </p>
                  )}
                </div>
                <div className="flex gap-1 max-sm:col-span-2">
                  <Button
                    size="sm"
                    aria-label={"Edit target for " + watch.name}
                    onClick={() =>
                      editTarget({
                        path: "/watches/" + watch.id,
                        name: watch.name,
                        target: Number(watch.target_price),
                        required: true,
                      })
                    }
                  >
                    <Pencil aria-hidden className="size-3.5" />
                    Edit target
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    aria-label={"Remove " + watch.name}
                    onClick={() =>
                      confirmRemove({
                        path: "/watches/" + watch.id,
                        name: watch.name,
                      })
                    }
                  >
                    <Trash2 aria-hidden className="size-3.5" />
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function Activity() {
  const { call, version } = useWorkspace(),
    { data, error, retry } = useQuery<{ items: Alert[] }>(
      call,
      "/activity",
      version,
    );
  return (
    <>
      <Heading title="Activity">
        <p className="mt-3 text-muted">
          The latest deal alerts sent to you, newest first.
        </p>
      </Heading>
      <section className="rounded-3xl bg-surface p-2">
        {error ? (
          <LoadError message={error} onRetry={retry} />
        ) : !data ? (
          <Skeleton rows={4} />
        ) : !data.items.length ? (
          <Empty title="No alerts yet">
            You’ll see one here when a price reaches your target.
          </Empty>
        ) : (
          <ul>
            {data.items.map((item, i) => {
              const Icon = item.kind === "watch" ? Watch : Gamepad2;
              return (
                <li key={i} className="flex items-center gap-3.5 px-4 py-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-deal-wash text-deal">
                    <Icon
                      className="size-5"
                      aria-label={item.kind === "watch" ? "Watch" : "Game"}
                      role="img"
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{item.title}</p>
                    <p className="text-sm text-muted">
                      <time
                        dateTime={item.notified_at}
                        title={new Date(item.notified_at).toLocaleString()}
                      >
                        {ago(item.notified_at)}
                      </time>
                    </p>
                  </div>
                  <p className="font-semibold tabular-nums">
                    {formatMoney(item.price)}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
export function SettingsPage({
  account,
  onSignOut,
}: {
  account: string;
  onSignOut: () => void;
}) {
  const theme = useTheme();
  return (
    <>
      <Heading title="Settings" />
      <div className="max-w-2xl space-y-5">
        <Panel
          title="Email alerts"
          text="Sent alongside your Discord messages once the server’s email provider is set up."
        >
          <EmailForm />
        </Panel>
        <Panel
          title="AI assistants"
          text="Let Claude and other MCP apps read your watchlist, and change it if you allow that."
        >
          <Assistants />
        </Panel>
        <Panel title="Appearance" text="Saved on this device.">
          <Segmented
            label="Theme"
            options={THEMES}
            value={theme}
            onChange={setTheme}
            className="sm:w-fit"
          />
        </Panel>
        <Panel
          title="Your data"
          text="Every tracked game and watch with its latest price and target."
        >
          <ExportButton />
        </Panel>
        <Panel title="Account" text={account}>
          <Button onClick={onSignOut}>Sign out</Button>
        </Panel>
      </div>
    </>
  );
}
const Panel = ({
  title,
  text,
  children,
}: {
  title: string;
  text: string;
  children: ReactNode;
}) => (
  <section className="rounded-3xl bg-surface p-6">
    <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
    <p className="mt-0.5 mb-4 break-words text-muted">{text}</p>
    {children}
  </section>
);
function EmailForm() {
  const { call, notify } = useWorkspace(),
    { data, error, retry } = useQuery<{ email: string | null }>(
      call,
      "/settings",
    ),
    [email, setEmail] = useState(""),
    [problem, setProblem] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) setEmail(data.email ?? "");
  }, [data]);
  if (error) return <LoadError message={error} onRetry={retry} />;
  return (
    <form
      noValidate
      className="flex flex-wrap items-start gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setProblem(null);
        try {
          await call("/settings", {
            method: "PATCH",
            body: { email: email.trim() || null },
          });
          notify("Preferences saved.");
        } catch (e) {
          setProblem(messageOf(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field
        className="min-w-60 flex-1"
        label="Notification email"
        type="email"
        autoComplete="email"
        maxLength={254}
        disabled={!data}
        value={email}
        onChange={(e) => {
          setEmail(e.target.value);
          setProblem(null);
        }}
        error={problem}
        hint="Leave blank to turn email off."
      />
      <Button
        type="submit"
        variant="primary"
        disabled={busy || !data}
        className="sm:mt-7"
      >
        {busy ? "Saving…" : "Save preferences"}
      </Button>
    </form>
  );
}
function ExportButton() {
  const { call, notify } = useWorkspace(),
    [busy, setBusy] = useState(false);
  return (
    <Button
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const blob = await call<Blob>("/export", { as: "blob" }),
            link = document.createElement("a");
          link.href = URL.createObjectURL(blob);
          link.download = "drophunter-watchlist.csv";
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        } catch (e) {
          notify(messageOf(e), "error");
        } finally {
          setBusy(false);
        }
      }}
    >
      <Download aria-hidden className="size-4" />
      {busy ? "Preparing…" : "Export as CSV"}
    </Button>
  );
}
