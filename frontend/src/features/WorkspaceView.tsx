import {
  Bell,
  Gamepad2,
  LogOut,
  Search,
  Settings,
  Watch,
  type LucideIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { Call } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Segmented } from "../ui/segmented.tsx";
import { useToasts } from "../ui/toast.tsx";
import { Brand } from "./SignIn.tsx";
import { Workspace, type CloseItem, type RemoveItem, type TargetItem } from "./context.ts";
import { RemoveDialog, TargetDialog, TrackDialog } from "./dialogs.tsx";
import { Overview, type Selection } from "./Overview.tsx";
import { Palette } from "./Palette.tsx";
import { Activity, SettingsPage, Watches } from "./pages.tsx";

const PAGES = [
  ["games", "Games", Gamepad2],
  ["watches", "Watches", Watch],
  ["activity", "Activity", Bell],
  ["settings", "Settings", Settings],
] as const satisfies [string, string, LucideIcon][];
export type Page = (typeof PAGES)[number][0];

const readPage = (): Page =>
  PAGES.find(([id]) => "#" + id === location.hash)?.[0] ?? "games";
const usePage = () =>
  useSyncExternalStore((notify) => {
    addEventListener("hashchange", notify);
    return () => removeEventListener("hashchange", notify);
  }, readPage);
const go = (page: Page) => {
  location.hash = page;
  scrollTo(0, 0);
};

const closeItem =
  <T,>(set: Dispatch<SetStateAction<T | null>>): CloseItem<T> =>
  (item) =>
    set((shown) => (!item || shown === item ? null : shown));

export function WorkspaceView({
  call,
  account,
  banner,
  onSignOut,
}: {
  call: Call;
  account: string;
  banner?: string;
  onSignOut: () => void;
}) {
  const page = usePage(),
    { notify, toaster } = useToasts(),
    [version, setVersion] = useState(0),
    [selection, setSelection] = useState<Selection>(null),
    [target, setTarget] = useState<TargetItem | null>(null),
    [removal, setRemoval] = useState<RemoveItem | null>(null),
    [palette, setPalette] = useState(false),
    [track, setTrack] = useState({ open: false, title: "" });
  const refresh = useCallback(() => setVersion((n) => n + 1), []);
  const context = useMemo(
    () => ({
      call,
      notify,
      version,
      refresh,
      editTarget: setTarget,
      confirmRemove: setRemoval,
    }),
    [call, notify, version, refresh],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        // Another open dialog keeps the keyboard until it is dealt with.
        setPalette(
          (open) => !open && !document.querySelector("dialog[open]"),
        );
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);

  return (
    <Workspace value={context}>
      {/* First, so it hands focus back before the dialog it opens takes over. */}
      <Palette
        open={palette}
        onClose={() => setPalette(false)}
        onPage={go}
        onGame={(game) => {
          go("games");
          setSelection({
            game,
            open: !matchMedia("(min-width: 1024px)").matches,
          });
        }}
        onTrack={(title) => {
          go("games");
          setTrack({ open: true, title });
        }}
      />
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")!.focus();
        }}
        className="sr-only z-50 rounded-full bg-ink px-4 py-2 text-canvas focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <header className="glass sticky top-0 z-30">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:px-6">
          <Brand />
          <nav
            aria-label="Main navigation"
            className="mx-auto max-md:hidden"
          >
            <Segmented
              label="Pages"
              current="page"
              options={PAGES.map(([value, label]) => ({ value, label }))}
              value={page}
              onChange={go}
            />
          </nav>
          <Button
            variant="ghost"
            onClick={() => setPalette(true)}
            className="max-md:ml-auto max-md:w-10 max-md:px-0"
          >
            <Search aria-hidden className="size-5" />
            <span className="sr-only">Search games and commands</span>
            <kbd className="font-sans text-xs max-md:hidden">
              {navigator.platform.startsWith("Mac") ? "⌘K" : "Ctrl K"}
            </kbd>
          </Button>
          <Button variant="ghost" size="icon" aria-label="Sign out" onClick={onSignOut}>
            <LogOut aria-hidden className="size-5" />
          </Button>
        </div>
      </header>
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto max-w-7xl px-4 pb-32 outline-none sm:px-6 md:pb-16"
      >
        {banner && (
          <p className="mt-2 rounded-2xl bg-brand-wash px-4 py-2.5 text-sm font-medium max-sm:mb-3">
            {banner}
          </p>
        )}
        {page === "games" && (
          <Overview
            selection={selection}
            onSelect={setSelection}
            onTrack={() => setTrack({ open: true, title: "" })}
          />
        )}
        {page === "watches" && <Watches />}
        {page === "activity" && <Activity />}
        {page === "settings" && (
          <SettingsPage account={account} onSignOut={onSignOut} />
        )}
      </main>
      <nav
        aria-label="Main navigation"
        className="glass fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-line pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {PAGES.map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            aria-current={page === id ? "page" : undefined}
            onClick={() => go(id)}
            className={cn(
              "press flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium",
              page === id ? "text-brand" : "text-muted",
            )}
          >
            <Icon aria-hidden className="size-5.5" />
            {label}
          </button>
        ))}
      </nav>
      <TrackDialog
        open={track.open}
        initial={track.title}
        onClose={() => setTrack((t) => ({ ...t, open: false }))}
      />
      <TargetDialog item={target} onClose={closeItem(setTarget)} />
      <RemoveDialog item={removal} onClose={closeItem(setRemoval)} />
      {toaster}
    </Workspace>
  );
}
