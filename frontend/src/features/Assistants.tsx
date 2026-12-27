import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { messageOf } from "../lib/api.ts";
import { useQuery } from "../lib/hooks.ts";
import { ago } from "../lib/model.ts";
import type { McpToken } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { Field } from "../ui/field.tsx";
import { Segmented } from "../ui/segmented.tsx";
import { LoadError, Skeleton } from "./bits.tsx";
import { useRestoreFocus, useWorkspace } from "./context.ts";

const ACCESS = [
  { value: "read", label: "Read only" },
  { value: "write", label: "Read and change" },
];
const DAYS = [
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
  { value: 365, label: "1 year" },
];
const endpoint = () => location.origin + "/mcp";

/** Tokens for MCP clients. The secret is held only until this page is left. */
export function Assistants() {
  const { call, version, refresh } = useWorkspace(),
    { data, error, retry } = useQuery<{ items: McpToken[] }>(
      call,
      "/tokens",
      version,
    ),
    [created, setCreated] = useState<{ id: string; token: string } | null>(
      null,
    ),
    panel = useRef<HTMLDivElement>(null);
  useRestoreFocus(data);
  return (
    <div ref={panel} tabIndex={-1} className="space-y-5 outline-none">
      {/* Shown whatever happens to the list: there is no second chance to copy it. */}
      {created && (
        <NewToken
          token={created.token}
          onDone={() => {
            setCreated(null);
            // The button is about to disappear; keep the keyboard in this panel.
            panel.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {error ? (
        <LoadError message={error} onRetry={retry} />
      ) : !data ? (
        <Skeleton rows={1} />
      ) : (
        <>
          <TokenList
            items={data.items}
            onRevoked={(id) => setCreated((c) => (c?.id === id ? null : c))}
          />
          {!created && (
            <CreateToken
              onCreated={(result) => {
                setCreated(result);
                refresh();
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

function TokenList({
  items,
  onRevoked,
}: {
  items: McpToken[];
  onRevoked: (id: string) => void;
}) {
  const { confirmRemove } = useWorkspace();
  if (!items.length) return null;
  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <li key={item.id} className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="font-medium break-words">{item.name}</h3>
            <p className="text-sm text-muted">
              {item.can_write ? "Read and change" : "Read only"} ·{" "}
              {item.last_used_at
                ? "Used " + ago(item.last_used_at)
                : "Never used"}{" "}
              · {expiry(item.expires_at)}
            </p>
          </div>
          <Button
            size="sm"
            variant="danger"
            aria-label={"Revoke " + item.name}
            onClick={() =>
              confirmRemove({
                path: "/tokens/" + item.id,
                name: item.name,
                onRemoved: () => onRevoked(item.id),
                copy: {
                  title: `Revoke ${item.name}?`,
                  text: "Apps using this token lose access right away.",
                  keep: "Keep token",
                  action: "Revoke",
                  done: `${item.name} revoked`,
                },
              })
            }
          >
            Revoke
          </Button>
        </li>
      ))}
    </ul>
  );
}

function expiry(value: string) {
  const date = new Date(value);
  return (
    (date.getTime() <= Date.now() ? "Expired " : "Expires ") +
    date.toLocaleDateString(undefined, { dateStyle: "medium" })
  );
}

function CreateToken({
  onCreated,
}: {
  onCreated: (result: { id: string; token: string }) => void;
}) {
  const { call } = useWorkspace(),
    [name, setName] = useState(""),
    [access, setAccess] = useState("read"),
    [days, setDays] = useState(90),
    [problem, setProblem] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim())
          return setProblem("Enter a name, such as the app you’ll use it in.");
        setBusy(true);
        setProblem(null);
        try {
          const { token, item } = await call<{ token: string; item: McpToken }>(
            "/tokens",
            {
              method: "POST",
              body: { name: name.trim(), can_write: access === "write", days },
            },
          );
          onCreated({ id: item.id, token });
        } catch (e) {
          setProblem(messageOf(e));
          setBusy(false);
        }
      }}
    >
      <Field
        label="Token name"
        placeholder="Claude on my laptop"
        autoComplete="off"
        maxLength={60}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          setProblem(null);
        }}
        error={problem}
      />
      <div className="flex flex-wrap gap-3">
        <div className="max-sm:w-full">
          <p aria-hidden className="mb-1.5 text-sm font-medium">
            Access
          </p>
          <Segmented
            label="Access"
            options={ACCESS}
            value={access}
            onChange={setAccess}
          />
        </div>
        <div className="max-sm:w-full">
          <p aria-hidden className="mb-1.5 text-sm font-medium">
            Expires after
          </p>
          <Segmented
            label="Expires after"
            options={DAYS}
            value={days}
            onChange={setDays}
          />
        </div>
      </div>
      <Button type="submit" variant="primary" disabled={busy}>
        {busy ? "Creating…" : "Create token"}
      </Button>
    </form>
  );
}

function NewToken({ token, onDone }: { token: string; onDone: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="space-y-4">
      <div>
        <h3 ref={heading} tabIndex={-1} className="font-semibold outline-none">
          Copy your token now
        </h3>
        <p className="text-sm text-muted">
          It won’t be shown again. Anyone who has it can use it, so keep it
          private.
        </p>
      </div>
      <Copyable label="Token" value={token} />
      <Copyable label="Server address" value={endpoint()} />
      <Copyable
        label="Claude Code command"
        value={`claude mcp add --transport http drophunter ${endpoint()} --header "Authorization: Bearer ${token}"`}
      />
      <Button onClick={onDone}>Done</Button>
    </div>
  );
}

function Copyable({ label, value }: { label: string; value: string }) {
  const { notify } = useWorkspace(),
    [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const Icon = copied ? Check : Copy;
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium">{label}</p>
      <div className="flex items-start gap-2 rounded-xl bg-sunken py-1.5 pr-1.5 pl-3.5">
        <code className="min-w-0 flex-1 py-1 text-sm break-all">{value}</code>
        <Button
          size="sm"
          variant="ghost"
          aria-label={"Copy " + label.toLowerCase()}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied(true);
            } catch {
              notify("Couldn’t copy. Select the text instead.", "error");
            }
          }}
        >
          <Icon aria-hidden className="size-4" />
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </Button>
      </div>
    </div>
  );
}
