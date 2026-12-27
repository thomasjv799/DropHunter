import { Pencil, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useQuery } from "../lib/hooks.ts";
import { ago, formatMoney, insights, plural, priceStatus } from "../lib/model.ts";
import type { Game, Point } from "../lib/types.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";
import { Segmented } from "../ui/segmented.tsx";
import { gapText, LoadError, Skeleton, StatusBadge } from "./bits.tsx";
import { gameTarget, useWorkspace } from "./context.ts";
import { PriceChart } from "./PriceChart.tsx";

const RANGES = [7, 30, 90].map((value) => ({ value, label: `${value} days` }));
const moment = (value: string) =>
  new Date(value).toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  });

export function GameDetail({
  game: listed,
  onRemoved,
}: {
  game: Game;
  onRemoved: () => void;
}) {
  const { call, version, editTarget, confirmRemove } = useWorkspace(),
    [days, setDays] = useState(30),
    [active, setActive] = useState<number | null>(null);
  const { data, path, error, loading, retry } = useQuery<{
    game: Game;
    points: Point[];
  }>(call, `/games/${listed.id}/history?days=${days}`, version);
  // Never show one game's history under another game's name.
  const mine = data?.game.id === listed.id ? data : null,
    game = { ...listed, ...mine?.game },
    points = mine?.points ?? [],
    shownDays = Number(path?.split("days=")[1] ?? days),
    facts = insights(points),
    inspected = active != null ? points[active] : undefined;
  return (
    <article>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight break-words">
            {game.title}
          </h2>
          <p className="mt-1 text-4xl font-semibold tracking-[-0.03em] tabular-nums">
            {formatMoney(inspected?.price ?? game.price)}
          </p>
          <p className="mt-1 min-h-5 text-sm text-muted" aria-live="polite">
            {inspected && (
              <span className="sr-only">{formatMoney(inspected.price)}, </span>
            )}
            {inspected
              ? `${inspected.store} · ${moment(inspected.fetched_at)}`
              : game.fetched_at
                ? `${game.store} · checked ${ago(game.fetched_at)}`
                : "A price appears after the next scheduled check."}
          </p>
        </div>
        <StatusBadge status={priceStatus(game)} />
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 max-sm:justify-between">
        <Button onClick={() => editTarget(gameTarget(game))}>
          <Pencil aria-hidden className="size-4" />
          Edit target
        </Button>
        <span className="text-sm max-sm:order-first max-sm:w-full sm:mr-auto sm:px-1">
          {game.target_price == null ? (
            "Alerts at the historical low"
          ) : (
            <>
              Target: {formatMoney(game.target_price)}
              <span className="text-muted">
                {game.price != null &&
                  " · " + gapText(game.price, game.target_price)}
              </span>
            </>
          )}
        </span>
        <Button
          variant="danger"
          aria-label={"Remove " + game.title}
          onClick={() =>
            confirmRemove({
              path: "/games/" + game.id,
              name: game.title,
              onRemoved,
            })
          }
        >
          <Trash2 aria-hidden className="size-4" />
          Remove
        </Button>
      </div>

      <Segmented
        label="Chart date range"
        options={RANGES}
        value={days}
        onChange={(value) => {
          setActive(null);
          setDays(value);
        }}
        className="mt-5 sm:w-fit"
      />
      <div
        className={cn(
          "mt-4 min-h-[220px] transition-opacity duration-150",
          loading && mine && "opacity-50",
        )}
        aria-busy={loading}
      >
        {error ? (
          <LoadError message={error} onRetry={retry} />
        ) : !mine ? (
          <Skeleton rows={4} />
        ) : points.length ? (
          <PriceChart
            title={game.title}
            points={points}
            days={shownDays}
            target={
              game.target_price == null ? null : Number(game.target_price)
            }
            active={inspected ? active : null}
            onActive={setActive}
          />
        ) : (
          <p className="grid h-[220px] place-items-center rounded-2xl bg-sunken px-8 text-center text-muted">
            No prices recorded in this range. Try a longer range or wait for the
            next check.
          </p>
        )}
      </div>

      {facts && (
        <>
          <dl className="mt-4 grid grid-cols-3 gap-4 border-t [overflow-wrap:anywhere] border-line pt-4">
            <Fact label={`${shownDays}-day low`} value={formatMoney(facts.low.price)}>
              {facts.atLow ? "Matches the latest price" : facts.low.store}
            </Fact>
            <Fact label="Average check" value={formatMoney(facts.average)}>
              {plural(points.length, "check")}
            </Fact>
            <Fact
              label="Discount"
              value={facts.discount ? `${facts.discount}%` : "None"}
            >
              {facts.latest.regular_price
                ? `from ${formatMoney(facts.latest.regular_price)}`
                : "Regular price unknown"}
            </Fact>
          </dl>
          <details className="mt-4 text-sm">
            <summary className="w-fit rounded font-medium">
              View exact observations and stores
            </summary>
            <div className="mt-3 max-h-64 overflow-auto">
              <table className="w-full text-left tabular-nums">
                <thead className="sticky top-0 bg-surface text-muted">
                  <tr>
                    <th className="py-1.5 pr-3 font-medium">Checked</th>
                    <th className="py-1.5 pr-3 font-medium">Store</th>
                    <th className="py-1.5 text-right font-medium">Price</th>
                  </tr>
                </thead>
                <tbody>
                  {points.toReversed().map((p) => (
                    <tr key={p.fetched_at} className="border-t border-line">
                      <td className="py-1.5 pr-3">{moment(p.fetched_at)}</td>
                      <td className="py-1.5 pr-3">{p.store}</td>
                      <td className="py-1.5 text-right">
                        {formatMoney(p.price)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-muted">
              Best recorded price in India. Breaks in the line are missed
              checks, and this is not a full price history.
            </p>
          </details>
        </>
      )}
    </article>
  );
}
function Fact({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tracking-tight tabular-nums">
        {value}
      </dd>
      <dd className="text-xs text-muted">{children}</dd>
    </div>
  );
}
