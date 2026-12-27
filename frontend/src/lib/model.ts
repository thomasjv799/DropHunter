import type { Check, Game, Point } from "./types.ts";

const DAY = 86400000;
const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  trailingZeroDisplay: "stripIfInteger",
});
export const formatMoney = (value: number | null | undefined) =>
  value == null ? "Not checked" : rupees.format(Number(value));
export const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

export type Status = "deal" | "watching" | "stale" | "unknown";
export function priceStatus(
  game: Pick<Game, "price" | "target_price" | "fetched_at">,
  now = Date.now(),
): Status {
  if (game.price == null || !game.fetched_at) return "unknown";
  if (now - Date.parse(game.fetched_at) > DAY) return "stale";
  return game.target_price != null &&
    Number(game.price) <= Number(game.target_price)
    ? "deal"
    : "watching";
}

/** Split where checks are missing, so an outage never looks like a steady price. */
export function chartSegments<T extends { fetched_at: string }>(points: T[]) {
  const segments: T[][] = [];
  for (const point of points) {
    const last = segments.at(-1);
    if (
      !last ||
      Date.parse(point.fetched_at) - Date.parse(last.at(-1)!.fetched_at) >
        DAY * 1.5
    )
      segments.push([point]);
    else last.push(point);
  }
  return segments;
}

export function insights(points: Point[]) {
  const latest = points.at(-1);
  if (!latest) return null;
  let low = points[0],
    sum = 0;
  for (const point of points) {
    if (Number(point.price) < Number(low.price)) low = point;
    sum += Number(point.price);
  }
  const regular = Number(latest.regular_price ?? 0),
    price = Number(latest.price);
  return {
    latest,
    low,
    average: Math.round(sum / points.length),
    discount: regular > price ? Math.round((1 - price / regular) * 100) : 0,
    atLow: price <= Number(low.price),
  };
}

/** Position on the target rail: 0.5× target at the left, target at 40%, 2.5× at the right. */
export const RAIL_TARGET = 0.4;
export function railPosition(price: number, target: number) {
  if (target <= 0) return price <= 0 ? RAIL_TARGET : 1;
  const ratio = price / target;
  const at =
    ratio <= 1
      ? RAIL_TARGET * ((ratio - 0.5) / 0.5)
      : RAIL_TARGET + (1 - RAIL_TARGET) * ((ratio - 1) / 1.5);
  return Math.min(1, Math.max(0, at));
}

/** Round axis values covering the data, about four of them. */
export function ticks(min: number, max: number) {
  // A price that barely moved must not look like a swing.
  const span = Math.max(max - min, max / 10, 10),
    power = 10 ** Math.floor(Math.log10(span / 3)),
    step =
      [1, 2, 5, 10].map((n) => n * power).find((n) => span / n <= 4) ??
      10 * power,
    from = Math.max(0, Math.floor(min / step) * step),
    values = [from];
  // A flat price still needs a scale with height.
  while (values.length < 2 || values.at(-1)! < max) values.push(values.at(-1)! + step);
  return values;
}

export function ago(value: string, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - Date.parse(value)) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}
/** Checks run every 12 hours; a full missed day means something is wrong. */
export function checkHealth(check: Check | null, now = Date.now()) {
  if (!check) return "never" as const;
  if (now - Date.parse(check.finished_at) > DAY) return "overdue" as const;
  return check.status === "error" ? ("failed" as const) : ("ok" as const);
}

export function parseTarget(
  text: string,
  { required = false } = {},
): { value: number | null } | { error: string } {
  const trimmed = text.replace(/[₹,\s]/g, "");
  if (!trimmed)
    return required ? { error: "Enter a target price." } : { value: null };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > 1000000)
    return { error: "Enter a price between ₹0 and ₹1,000,000." };
  if (required && value === 0)
    return { error: "Enter a price above ₹0." };
  return { value: Math.round(value * 100) / 100 };
}

const cell = (value: unknown) => {
  let text = value == null ? "" : String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
export const toCsv = (rows: unknown[][]) =>
  rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
