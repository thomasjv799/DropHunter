import {
  Bell,
  Gamepad2,
  Monitor,
  Moon,
  Plus,
  Settings,
  Sun,
  Tag,
  Watch,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { setTheme, useQuery } from "../lib/hooks.ts";
import { formatMoney } from "../lib/model.ts";
import type { Game, GamePage } from "../lib/types.ts";
import { cn } from "../ui/cn.ts";
import { useWorkspace } from "./context.ts";
import type { Page } from "./WorkspaceView.tsx";

interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  run: () => void;
}
export function Palette({
  open,
  onClose,
  onPage,
  onGame,
  onTrack,
}: {
  open: boolean;
  onClose: () => void;
  onPage: (page: Page) => void;
  onGame: (game: Game) => void;
  onTrack: (title: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && !ref.current!.open) ref.current!.showModal();
    else if (!open) ref.current!.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label="Command palette"
      onClose={onClose}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      className="modal instant mx-auto mt-[12vh] mb-0 w-[min(36rem,calc(100vw-2rem))] overflow-hidden rounded-3xl bg-surface text-ink shadow-lift"
    >
      {open && <Commands {...{ onClose, onPage, onGame, onTrack }} />}
    </dialog>
  );
}
function Commands({
  onClose,
  onPage,
  onGame,
  onTrack,
}: Omit<Parameters<typeof Palette>[0], "open">) {
  const { call, version } = useWorkspace(),
    [text, setText] = useState(""),
    [query, setQuery] = useState(""),
    [index, setIndex] = useState(0),
    term = text.trim();
  useEffect(() => {
    const timer = setTimeout(() => setQuery(term), 120);
    return () => clearTimeout(timer);
  }, [term]);
  const path =
      query && "/games?" + new URLSearchParams({ q: query, limit: "6" }),
    found = useQuery<GamePage>(call, path || null, version),
    settled = !term || (query === term && !found.loading),
    // Enter pressed before the answer arrives waits for it.
    [deferred, setDeferred] = useState(false);
  const actions: Command[] = [
    ["Games", Gamepad2, () => onPage("games")],
    ["Watches", Watch, () => onPage("watches")],
    ["Activity", Bell, () => onPage("activity")],
    ["Settings", Settings, () => onPage("settings")],
    ["Use light theme", Sun, () => setTheme("light")],
    ["Use dark theme", Moon, () => setTheme("dark")],
    ["Match system theme", Monitor, () => setTheme("system")],
  ].map(([label, icon, run]) => ({
    id: label as string,
    label: label as string,
    icon: icon as LucideIcon,
    run: run as () => void,
  }));
  const games =
    (term && settled && found.path === path && found.data?.items) || [];
  const commands: Command[] = [
    ...games.map((game) => ({
      id: game.id,
      label: game.title,
      hint: formatMoney(game.price),
      icon: Tag,
      run: () => onGame(game),
    })),
    ...actions.filter((a) =>
      a.label.toLowerCase().includes(term.toLowerCase()),
    ),
    {
      id: "track",
      label: term ? `Track “${term}”` : "Track a game",
      icon: Plus,
      run: () => onTrack(term),
    },
  ];
  const at = Math.min(index, commands.length - 1);
  const choose = (command: Command) => {
    onClose();
    command.run();
  };
  const key = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setIndex((at + step + commands.length) % commands.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (settled || at > 0) choose(commands[at]);
      else setDeferred(true);
    }
  };
  useEffect(() => {
    if (deferred && settled) choose(commands[at]);
  }, [deferred, settled]);
  return (
    <>
      <input
        autoFocus
        role="combobox"
        aria-expanded
        aria-controls="palette-list"
        aria-activedescendant={"palette-" + at}
        aria-label="Search games and commands"
        name="command"
        placeholder="Search games and commands"
        maxLength={150}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setIndex(0);
          setDeferred(false);
        }}
        onKeyDown={key}
        className="h-14 w-full border-b border-line bg-transparent px-5 text-lg outline-none placeholder:text-muted"
      />
      <ul
        id="palette-list"
        role="listbox"
        aria-label="Results"
        className="max-h-[50vh] overflow-y-auto p-2"
      >
        {commands.map((command, i) => (
          <li
            key={command.id}
            id={"palette-" + i}
            role="option"
            aria-selected={i === at}
            ref={(node) => {
              if (i === at) node?.scrollIntoView({ block: "nearest" });
            }}
            onPointerMove={() => i !== at && setIndex(i)}
            onClick={() => choose(command)}
            className={cn(
              "flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5",
              i === at && "bg-sunken",
            )}
          >
            <command.icon aria-hidden className="size-4.5 text-muted" />
            <span className="min-w-0 flex-1 truncate">{command.label}</span>
            {command.hint && (
              <span className="text-sm text-muted tabular-nums">
                {command.hint}
              </span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
