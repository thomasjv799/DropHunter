import test from "node:test";
import assert from "node:assert/strict";
import {
  chartSegments,
  checkHealth,
  formatMoney,
  insights,
  parseTarget,
  plural,
  priceStatus,
  railPosition,
  RAIL_TARGET,
  ticks,
  toCsv,
} from "./model.ts";

test("a missing observation is unknown, not a zero price deal", () => {
  assert.equal(priceStatus({ price: null, target_price: 500 }), "unknown");
  assert.equal(formatMoney(null), "Not checked");
});
test("old price is stale even when below target", () => {
  assert.equal(
    priceStatus(
      { price: 200, target_price: 500, fetched_at: "2020-01-01T00:00:00Z" },
      Date.parse("2026-09-26"),
    ),
    "stale",
  );
});
test("outages split the chart instead of inventing price continuity", () => {
  const points = [
    { price: 100, fetched_at: "2026-09-01T00:00:00Z" },
    { price: 90, fetched_at: "2026-09-01T12:00:00Z" },
    { price: 80, fetched_at: "2026-09-20T00:00:00Z" },
  ];
  assert.deepEqual(
    chartSegments(points).map((s) => s.length),
    [2, 1],
  );
});
test("no history stays empty", () => {
  assert.deepEqual(chartSegments([]), []);
  assert.equal(insights([]), null);
});
test("zero is a valid free price", () => assert.equal(formatMoney(0), "₹0"));
test("paise show two digits or none", () => {
  assert.equal(formatMoney(2156.8), "₹2,156.80");
  assert.equal(formatMoney(618.75), "₹618.75");
  assert.equal(formatMoney(2696), "₹2,696");
});
test("one of something is singular", () => {
  assert.equal(plural(1, "check"), "1 check");
  assert.equal(plural(0, "check"), "0 checks");
});

test("insights come only from the recorded observations", () => {
  const at = (price: number, day: number, regular_price = 1000) => ({
    price,
    regular_price,
    store: "Steam",
    fetched_at: `2026-09-0${day}T00:00:00Z`,
  });
  const result = insights([at(900, 1), at(300, 2), at(600, 3)])!;
  assert.equal(result.low.price, 300);
  assert.equal(result.low.fetched_at, "2026-09-02T00:00:00Z");
  assert.equal(result.average, 600);
  assert.equal(result.discount, 40);
  assert.equal(result.atLow, false);
  // A missing or lower regular price is not a negative discount.
  assert.equal(insights([at(600, 1, 0)])!.discount, 0);
});
test("the rail puts the target in one place and never overflows", () => {
  assert.equal(railPosition(500, 500), RAIL_TARGET);
  assert.ok(railPosition(400, 500) < RAIL_TARGET);
  assert.equal(railPosition(99999, 500), 1);
  assert.equal(railPosition(0, 500), 0);
  assert.equal(railPosition(100, 0), 1);
});
test("axis values are round and cover the data", () => {
  assert.deepEqual(ticks(240, 1130), [0, 500, 1000, 1500]);
  // A price that never moved gets a scale in whole rupees, not in paise.
  assert.deepEqual(ticks(450, 450), [440, 460]);
  assert.deepEqual(ticks(0, 0), [0, 5]);
  for (const price of [1, 499, 129999.5]) {
    const flat = ticks(price, price);
    assert.ok(flat.length > 1 && flat[0] <= price && flat.at(-1)! >= price);
    assert.ok(flat.every(Number.isInteger));
  }
});
test("silent schedules are reported as overdue", () => {
  const now = Date.parse("2026-12-24T00:00:00Z");
  const check = (finished_at: string, status: "ok" | "error" = "ok") =>
    checkHealth({ status, finished_at }, now);
  assert.equal(checkHealth(null, now), "never");
  assert.equal(check("2026-12-23T12:00:00Z"), "ok");
  assert.equal(check("2026-12-23T12:00:00Z", "error"), "failed");
  assert.equal(check("2026-12-02T10:00:00Z"), "overdue");
});
test("targets accept rupee formatting and reject nonsense", () => {
  assert.deepEqual(parseTarget("₹1,499.50"), { value: 1499.5 });
  assert.deepEqual(parseTarget(" "), { value: null });
  assert.ok("error" in parseTarget("", { required: true }));
  assert.ok("error" in parseTarget("0", { required: true }));
  for (const bad of ["-1", "1000001", "abc"])
    assert.ok("error" in parseTarget(bad));
});
test("exported text cannot run as a spreadsheet formula", () => {
  assert.equal(
    toCsv([["=1+1", 'Say "hi"', null, 5]]),
    "'=1+1,\"Say \"\"hi\"\"\",,5\r\n",
  );
});
