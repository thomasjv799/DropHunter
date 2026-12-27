import { useEffect, useRef, useState, type FormEvent } from "react";
import { messageOf } from "../lib/api.ts";
import { formatMoney, parseTarget } from "../lib/model.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { Field } from "../ui/field.tsx";
import {
  useWorkspace,
  type CloseItem,
  type RemoveItem,
  type TargetItem,
} from "./context.ts";

/** Keeps the last content while a dialog closes; each opening gets a fresh key. */
function useLast<T>(value: T | null) {
  const last = useRef({ item: null as T | null, key: 0 });
  if (value && value !== last.current.item)
    last.current = { item: value, key: last.current.key + 1 };
  return last.current;
}
function useSubmit(action: () => Promise<void>) {
  const [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  return {
    error,
    setError,
    busy,
    run: async () => {
      setBusy(true);
      setError(null);
      try {
        await action();
      } catch (e) {
        setError(messageOf(e));
      } finally {
        setBusy(false);
      }
    },
  };
}

export function TargetDialog({
  item,
  onClose,
}: {
  item: TargetItem | null;
  onClose: CloseItem<TargetItem>;
}) {
  const { item: shown, key } = useLast(item);
  return (
    <Dialog open={!!item} onClose={() => onClose()} title="Edit target">
      {shown && (
        <TargetForm
          key={key}
          item={shown}
          onClose={() => onClose(shown)}
        />
      )}
    </Dialog>
  );
}
function TargetForm({
  item,
  onClose,
}: {
  item: TargetItem;
  onClose: () => void;
}) {
  const { call, notify, refresh } = useWorkspace(),
    [text, setText] = useState(item.target?.toString() ?? "");
  const { run, busy, error, setError } = useSubmit(async () => {
    const parsed = parseTarget(text, { required: item.required });
    if ("error" in parsed) throw new Error(parsed.error);
    await call(item.path, {
      method: "PATCH",
      body: { target_price: parsed.value },
    });
    notify(
      parsed.value == null
        ? `${item.name}: alerting at the historical low`
        : `${item.name}: target set to ${formatMoney(parsed.value)}`,
    );
    refresh();
    onClose();
  });
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        run();
      }}
    >
      <p className="mt-1 text-muted">{item.name}</p>
      <Field
        className="mt-5"
        label="Target price (₹)"
        inputMode="decimal"
        autoFocus
        autoComplete="off"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        error={error}
        hint={
          item.required
            ? "You’re alerted when the price reaches this or less."
            : "Leave blank to be alerted at the historical low."
        }
      />
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save target"}
        </Button>
      </div>
    </form>
  );
}

export function RemoveDialog({
  item,
  onClose,
}: {
  item: RemoveItem | null;
  onClose: CloseItem<RemoveItem>;
}) {
  const { item: shown, key } = useLast(item);
  return (
    <Dialog
      open={!!item}
      onClose={() => onClose()}
      title={shown?.copy?.title ?? `Remove ${shown?.name ?? ""}?`}
    >
      {shown && (
        <RemoveForm key={key} item={shown} onClose={() => onClose(shown)} />
      )}
    </Dialog>
  );
}
function RemoveForm({
  item,
  onClose,
}: {
  item: RemoveItem;
  onClose: () => void;
}) {
  const { call, notify, refresh } = useWorkspace();
  const { run, busy, error } = useSubmit(async () => {
    await call(item.path, { method: "DELETE" });
    item.onRemoved?.();
    notify(item.copy?.done ?? `${item.name} removed`);
    refresh();
    onClose();
  });
  return (
    <>
      <p className="mt-2 text-muted">
        {item.copy?.text ??
          "This stops tracking and permanently deletes its recorded price history."}
      </p>
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={onClose} autoFocus>
          {item.copy?.keep ?? "Keep tracking"}
        </Button>
        <Button variant="destructive" disabled={busy} onClick={run}>
          {busy ? "Removing…" : (item.copy?.action ?? "Remove")}
        </Button>
      </div>
    </>
  );
}

export function TrackDialog({
  open,
  initial,
  onClose,
}: {
  open: boolean;
  initial: string;
  onClose: () => void;
}) {
  const [session, setSession] = useState(0),
    current = useRef(0);
  useEffect(() => {
    if (open) setSession(++current.current);
  }, [open]);
  return (
    <Dialog open={open} onClose={onClose} title="Track a PC game">
      <TrackForm
        key={session}
        initial={initial}
        onClose={() => session === current.current && onClose()}
      />
    </Dialog>
  );
}
function TrackForm({
  initial,
  onClose,
}: {
  initial: string;
  onClose: () => void;
}) {
  const { call, notify, refresh } = useWorkspace(),
    [title, setTitle] = useState(initial),
    [target, setTarget] = useState(""),
    [match, setMatch] = useState<{ title: string; selection: string } | null>(
      null,
    ),
    // Typing or closing while a search is in flight must discard its answer.
    search = useRef(0);
  useEffect(
    () => () => {
      search.current++;
    },
    [],
  );
  const { run, busy, error, setError } = useSubmit(async () => {
    if (title.trim().length < 2)
      throw new Error("Enter at least 2 characters of the title.");
    const parsed = parseTarget(target);
    if ("error" in parsed) throw new Error(parsed.error);
    if (!match) {
      const id = ++search.current;
      const found = await call<{ title: string; selection: string }>(
        "/search",
        { method: "POST", body: { title: title.trim() } },
      );
      if (id === search.current) setMatch(found);
      return;
    }
    const added = await call<{ existing?: boolean }>("/games", {
      method: "POST",
      body: { selection: match.selection, target_price: parsed.value },
    });
    notify(
      added.existing
        ? `You already track ${match.title}. Its target hasn’t changed.`
        : `Tracking ${match.title}. Its price appears after the next check.`,
    );
    refresh();
    onClose();
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run();
  };
  return (
    <form noValidate onSubmit={submit} className="mt-5 space-y-4">
      <Field
        label="Game title"
        autoFocus
        autoComplete="off"
        maxLength={150}
        placeholder="Elden Ring"
        value={title}
        onChange={(e) => {
          search.current++;
          setTitle(e.target.value);
          setMatch(null);
          setError(null);
        }}
      />
      <Field
        label="Target price (₹)"
        inputMode="decimal"
        autoComplete="off"
        placeholder="Optional"
        value={target}
        onChange={(e) => {
          setTarget(e.target.value);
          setError(null);
        }}
        hint="Leave blank to be alerted at the historical low."
      />
      <div aria-live="polite">
        {match && (
          <p className="rounded-xl bg-deal-wash px-3.5 py-2.5 text-sm text-deal">
            Found <strong className="font-semibold">{match.title}</strong> for
            PC. Is this the one?
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2 pt-1">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={busy}>
          {match
            ? busy
              ? "Adding…"
              : "Confirm and track"
            : busy
              ? "Finding…"
              : "Find game"}
        </Button>
      </div>
    </form>
  );
}
