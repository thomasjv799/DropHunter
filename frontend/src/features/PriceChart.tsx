import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { chartSegments, formatMoney, plural, ticks } from "../lib/model.ts";
import type { Point } from "../lib/types.ts";

const HEIGHT = 220,
  TOP = 14,
  BOTTOM = 26,
  RIGHT = 12;
const day = (time: number) =>
  new Date(time).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

export function PriceChart({
  title,
  points,
  days,
  target,
  active,
  onActive,
}: {
  title: string;
  points: Point[];
  days: number;
  target: number | null;
  active: number | null;
  onActive: (index: number | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null),
    [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width),
    );
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const end = Date.now(),
    start = end - days * 86400000,
    prices = points.map((p) => Number(p.price)),
    range = target == null ? prices : [...prices, target],
    min = Math.min(...range),
    max = Math.max(...range),
    // A target at the bottom needs room for its name underneath.
    axis = ticks(min === target ? min - (max - min) * 0.08 : min, max),
    low = axis[0],
    high = axis.at(-1)!,
    left = 16 + 6.6 * Math.max(...axis.map((v) => formatMoney(v).length));
  const x = (time: number) =>
      left + ((time - start) / (end - start)) * (width - left - RIGHT),
    y = (value: number) =>
      HEIGHT -
      BOTTOM -
      ((value - low) / (high - low)) * (HEIGHT - TOP - BOTTOM);
  const px = (p: Point) => x(Date.parse(p.fetched_at)),
    py = (p: Point) => y(Number(p.price));

  // Keep the target's name on the side the price line leaves free, clear of the dates.
  const nearLabel = points.filter((p) => px(p) < left + 90),
    labelBelow =
      target != null &&
      y(target) < HEIGHT - BOTTOM - 8 &&
      nearLabel.every((p) => Number(p.price) >= target);

  const locate = (e: PointerEvent) => {
    const at = e.clientX - box.current!.getBoundingClientRect().left;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(px(p) - at) < Math.abs(px(points[best]) - at)) best = i;
    });
    onActive(best);
  };
  const key = (e: KeyboardEvent) => {
    const from = active ?? points.length - 1,
      to = {
        ArrowLeft: Math.max(0, active == null ? from : from - 1),
        ArrowRight: Math.min(points.length - 1, from + 1),
        Home: 0,
        End: points.length - 1,
      }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onActive(to);
  };
  const shown = active == null ? points.at(-1)! : points[active];
  return (
    <div
      ref={box}
      tabIndex={0}
      role="group"
      aria-label="Price history. Use the left and right arrow keys to inspect each check."
      className="cursor-crosshair touch-pan-y rounded-xl"
      onPointerDown={locate}
      onPointerMove={locate}
      onPointerLeave={() => onActive(null)}
      onPointerCancel={() => onActive(null)}
      onKeyDown={key}
      onBlur={() => onActive(null)}
    >
      <svg
        role="img"
        aria-label={`${title}: ${plural(points.length, "recorded price")} in ${days} days`}
        width={width}
        height={HEIGHT}
        className="block max-w-full text-[0.6875rem] tabular-nums select-none"
      >
        {width > 0 && (
          <>
            {axis.map((value) => (
              <g key={value}>
                <path
                  d={`M${left} ${y(value)}H${width - RIGHT}`}
                  className="stroke-line"
                />
                <text
                  x={left - 8}
                  y={y(value) + 4}
                  textAnchor="end"
                  className="fill-muted"
                >
                  {formatMoney(value)}
                </text>
              </g>
            ))}
            <text x={left} y={HEIGHT - 6} className="fill-muted">
              {day(start)}
            </text>
            <text
              x={width - RIGHT}
              y={HEIGHT - 6}
              textAnchor="end"
              className="fill-muted"
            >
              Today
            </text>
            {target != null && (
              <path
                d={`M${left} ${y(target)}H${width - RIGHT}`}
                strokeWidth={1.5}
                strokeDasharray="6 4"
                className="stroke-muted"
              />
            )}
            {chartSegments(points).map((segment) => (
              <path
                key={segment[0].fetched_at}
                d={
                  `M${px(segment[0])} ${py(segment[0])}` +
                  segment
                    .slice(1)
                    .map((p) => `H${px(p)}V${py(p)}`)
                    .join("") +
                  // A lone check still needs a visible mark.
                  (segment.length === 1 ? "h0.01" : "")
                }
                fill="none"
                strokeWidth={segment.length === 1 ? 6 : 2}
                strokeLinejoin="round"
                strokeLinecap="round"
                className="stroke-brand"
              />
            ))}
            {target != null && (
              <text
                x={left + 4}
                y={y(target) + (labelBelow ? 14 : -6)}
                className="fill-ink font-medium"
                stroke="var(--surface)"
                strokeWidth={4}
                paintOrder="stroke"
              >
                Target {formatMoney(target)}
              </text>
            )}
            {active != null && (
              <path
                d={`M${px(shown)} ${TOP}V${HEIGHT - BOTTOM}`}
                className="stroke-muted"
              />
            )}
            <circle
              cx={px(shown)}
              cy={py(shown)}
              r={5}
              strokeWidth={2}
              className="fill-brand stroke-surface"
            />
          </>
        )}
      </svg>
    </div>
  );
}
