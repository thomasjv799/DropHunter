import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Plus,
  Search,
} from "lucide-react";
import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { useMedia, useQuery } from "../lib/hooks.ts";
import {
  ago,
  checkHealth,
  formatMoney,
  plural,
  priceStatus,
} from "../lib/model.ts";
import type { CheckStatus, Game, GamePage, Summary } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { inputStyle } from "../ui/field.tsx";
import { Segmented } from "../ui/segmented.tsx";
import { Sheet } from "../ui/sheet.tsx";
import {
  Empty,
  gapText,
  LoadError,
  Skeleton,
  StatusBadge,
  TargetRail,
} from "./bits.tsx";
import { useRestoreFocus, useWorkspace } from "./context.ts";
import { GameDetail } from "./GameDetail.tsx";

const LIMIT = 10;
export type Selection = { game: Game; open: boolean } | null;

export function Overview({
  selection,
  onSelect,
  onTrack,
}: {
  selection: Selection;
  onSelect: Dispatch<SetStateAction<Selection>>;
  onTrack: () => void;
}) {
  const { call, version } = useWorkspace(),
    wide = useMedia("(min-width: 1024px)"),
    [text, setText] = useState(""),
    [query, setQuery] = useState(""),
    [status, setStatus] = useState("all"),
    [sort, setSort] = useState("name"),
    [page, setPage] = useState(1);
  useEffect(() => {
    if (text === query) return;
    const timer = setTimeout(() => {
      setQuery(text);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [text, query]);
  const summary = useQuery<Summary>(call, "/summary", version).data,
    list = useQuery<GamePage>(
      call,
      "/games?" +
        new URLSearchParams({
          page: String(page),
          limit: String(LIMIT),
          q: query,
          status,
          sort,
        }),
      version,
    ),
    items = list.data?.items ?? [],
    total = list.data?.total ?? 0;

  useEffect(() => {
    if (list.data && !list.data.items.length && list.data.total && page > 1)
      setPage(Math.ceil(list.data.total / LIMIT));
  }, [list.data, page]);
  // Wide screens always have room for a detail; phones open it on request.
  useEffect(() => {
    // While reloading, the first row may be the game that was just removed.
    if (wide && !selection && !list.loading && items.length)
      onSelect({ game: items[0], open: false });
  }, [wide, selection, items, list.loading, onSelect]);
  // The sheet belongs to this visit and this width; it must not reappear later.
  useEffect(() => {
    const close = () => onSelect((s) => (s?.open ? { ...s, open: false } : s));
    if (wide) close();
    return close;
  }, [wide, onSelect]);
  useRestoreFocus(list.data);

  const selected = selection?.game,
    count = (n?: number) =>
      n === undefined ? null : (
        <>
          {" "}
          <span className="ml-0.5 text-muted tabular-nums">{n}</span>
        </>
      );
  const detail = selected && (
    <GameDetail
      key={selected.id}
      game={items.find((g) => g.id === selected.id) ?? selected}
      onRemoved={() =>
        onSelect((s) => (s?.game.id === selected.id ? null : s))
      }
    />
  );
  return (
    <>
      <section className="flex flex-wrap items-end justify-between gap-4 pb-6 sm:pt-12">
        {/* On phones the button stays below, and a second line of the title grows
            into the space above it, so the page doesn't move as it loads. */}
        <div className="max-sm:w-full">
          <h1 className="text-[clamp(1.875rem,5vw,3rem)] leading-[1.05] font-semibold tracking-[-0.03em] max-sm:flex max-sm:min-h-[calc(2rem+1lh)] max-sm:items-end">
            {!summary
              ? "Your watchlist"
              : summary.at_target
                ? `${plural(summary.at_target, "game")} at your price.`
                : summary.games
                  ? "None at your price yet."
                  : "Track your first game."}
          </h1>
          <Checks />
        </div>
        <Button variant="primary" size="lg" onClick={onTrack}>
          <Plus aria-hidden className="size-5" />
          Track a game
        </Button>
      </section>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <section
          aria-labelledby="list-title"
          className="min-w-0 rounded-3xl bg-surface p-2"
        >
          <h2 id="list-title" className="sr-only">
            Tracked games
          </h2>
          <div className="space-y-2 p-2">
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <Search
                  aria-hidden
                  className="pointer-events-none absolute top-3 left-3.5 size-5 text-muted"
                />
                <input
                  aria-label="Search tracked games"
                  name="search"
                  type="text"
                  placeholder="Search"
                  maxLength={150}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  className={cn(inputStyle, "pl-11")}
                />
              </div>
              <select
                aria-label="Sort games"
                name="sort"
                value={sort}
                onChange={(e) => {
                  setSort(e.target.value);
                  setPage(1);
                }}
                className={cn(inputStyle, "w-36 truncate font-medium")}
              >
                <option value="name">Title A–Z</option>
                <option value="price">Lowest price</option>
                <option value="gap">Closest to target</option>
              </select>
            </div>
            <div className="-mx-2 overflow-x-auto px-2 [scrollbar-width:none]">
              <Segmented
                className="w-max min-w-full"
                label="Filter games"
                value={status}
                onChange={(value) => {
                  setStatus(value);
                  setPage(1);
                }}
                options={[
                  { value: "all", label: <>All{count(summary?.games)}</> },
                  {
                    value: "deal",
                    label: <>At target{count(summary?.at_target)}</>,
                  },
                  { value: "watching", label: "Watching" },
                  {
                    value: "unknown",
                    label: <>Not checked{count(summary?.unknown)}</>,
                  },
                ]}
              />
            </div>
          </div>

          {list.error ? (
            <LoadError message={list.error} onRetry={list.retry} />
          ) : !list.data ? (
            <Skeleton rows={8} />
          ) : !items.length ? (
            summary?.games === 0 ? (
              <Empty title="Your watchlist is empty">
                Track a game and we’ll check its price every 12 hours.
              </Empty>
            ) : (
              <Empty title="No games match">
                Try another title or choose All.
              </Empty>
            )
          ) : (
            <ul
              aria-busy={list.loading}
              className={cn(
                "transition-opacity duration-150",
                list.loading && "opacity-60",
              )}
            >
              {items.map((game) => (
                <GameRow
                  key={game.id}
                  game={game}
                  selected={wide && game.id === selected?.id}
                  onSelect={() => onSelect({ game, open: !wide })}
                />
              ))}
            </ul>
          )}
          {/* Not before the rows, which would push it down the page. */}
          {list.data && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 text-sm text-muted">
              <span aria-live="polite" className="tabular-nums">
                {total > 1
                  ? `${(page - 1) * LIMIT + 1}–${Math.min(page * LIMIT, total)} of ${total} games`
                  : total
                    ? "1 game"
                    : "No matching games"}
              </span>
              <span className="flex gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Previous page"
                  disabled={page === 1}
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeft aria-hidden className="size-5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Next page"
                  disabled={page * LIMIT >= total}
                  onClick={() => setPage(page + 1)}
                >
                  <ChevronRight aria-hidden className="size-5" />
                </Button>
              </span>
            </div>
          )}
        </section>

        {wide ? (
          <section
            aria-label="Selected game"
            className="sticky top-20 min-w-0 rounded-3xl bg-surface p-6"
          >
            {detail ?? (
              <Empty title="Select a game to see its price history" />
            )}
          </section>
        ) : (
          <Sheet
            open={!!selection?.open}
            onClose={() =>
              onSelect((s) => s && { game: s.game, open: false })
            }
            label="Game details"
          >
            {detail}
          </Sheet>
        )}
      </div>
    </>
  );
}

function GameRow({
  game,
  selected,
  onSelect,
}: {
  game: Game;
  selected: boolean;
  onSelect: () => void;
}) {
  const status = priceStatus(game);
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          "grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 rounded-2xl px-3 py-2.5 text-left transition-colors duration-100 active:bg-sunken",
          selected ? "bg-brand-wash" : "hover:bg-sunken/60",
        )}
      >
        <span className="truncate font-medium">{game.title}</span>
        <span className="text-right font-semibold tabular-nums">
          {game.price == null ? "—" : formatMoney(game.price)}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-sm text-muted">
          {status === "watching" ? (
            // The store gives way first: above or below target matters more.
            <span className="shrink-[9999] truncate">
              {game.store}
              <span className="sr-only">, </span>
            </span>
          ) : (
            <StatusBadge status={status} />
          )}
          <span className="truncate">
            {gapText(game.price, game.target_price)}
          </span>
        </span>
        <TargetRail
          price={game.price}
          target={game.target_price}
          className="w-20 sm:w-28"
        />
      </button>
    </li>
  );
}

/** Says whether prices can be trusted right now, and shouts only when they can't. */
export function Checks({ kind = "games" }: { kind?: keyof CheckStatus }) {
  const { call, version } = useWorkspace(),
    { data, error } = useQuery<CheckStatus>(call, "/status", version);
  if (!data || error)
    return (
      <p className="mt-3 min-h-lh text-muted">
        {error && "Check status is unavailable right now."}
      </p>
    );
  const check = data[kind],
    health = checkHealth(check);
  if (health === "ok")
    return (
      <p className="mt-3 text-muted">
        Prices checked {ago(check!.finished_at)}.
        {/* On phones a second line would push the page down as it loads. */}
        <span className="max-sm:hidden"> Checks run every 12 hours.</span>
      </p>
    );
  return (
    <p className="mt-4 flex w-fit items-start gap-2 rounded-2xl bg-warn-wash px-3.5 py-2 text-sm font-medium text-warn">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      {health === "never"
        ? "No price checks have been recorded yet."
        : health === "overdue"
          ? `Price checks look paused. The last one ran ${ago(check!.finished_at)}.`
          : `The last check, ${ago(check!.finished_at)}, had errors. Some prices may be old.`}
    </p>
  );
}
