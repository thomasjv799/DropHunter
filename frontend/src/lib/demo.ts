import { toCsv } from "./model.ts";
import type { Call, Connection, Game, McpToken, Point, Watch } from "./types.ts";

const names = [
  "EVERSPACE 2",
  "Elden Ring",
  "Hades",
  "Baldur’s Gate 3",
  "Cyberpunk 2077",
  "Hollow Knight",
  "Celeste",
  "Stardew Valley",
  "Red Dead Redemption 2",
  "Disco Elysium",
  "Control",
  "Alan Wake 2",
  "DOOM Eternal",
  "Forza Horizon 5",
  "Death Stranding",
  "The Witcher 3",
  "Sekiro",
  "Dark Souls III",
  "Armored Core VI",
  "Resident Evil 4",
];
const HOUR = 3600000;
const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * HOUR).toISOString();
const round = (value: number) => Math.round(value / 50) * 50 - 1;

/** The sample workspace: everything lives in this closure and vanishes with the page. */
export function createDemo(email: string): Call {
  let notifications: string | null = null;
  let tokens: McpToken[] = [];
  let connections: Connection[] = [
    {
      id: "sample-app",
      name: "Claude",
      can_write: false,
      created_at: hoursAgo(200),
      expires_at: hoursAgo(-24 * 30),
      last_used_at: hoursAgo(5),
    },
  ];
  let games: Game[] = Array.from({ length: 100 }, (_, i) => {
    const regular = round(900 + ((i * 731) % 3200)),
      price =
        i % 17 === 0 ? null : round(regular * [1, 0.75, 0.5, 0.33, 0.6][i % 5]);
    return {
      id: String(i),
      title: names[i] ?? `Sample game ${i + 1}`,
      price,
      regular_price: price && regular,
      target_price: i % 9 === 0 ? null : round(regular * 0.45),
      store: price == null ? null : ["Steam", "GOG", "Epic"][i % 3],
      fetched_at: price == null ? null : hoursAgo(i % 13 === 0 ? 48 : 2),
    };
  });
  let watches: Watch[] = [
    ["Casio G-Shock G1714", "Casio", 28000, 26995],
    ["Seiko 5 Sports SRPD55", "Seiko", 22000, 27500],
    ["Tissot PRX Powermatic 80", "Tissot", 55000, 64500],
  ].map(([name, brand, target_price, price], i) => ({
    id: `watch-${i}`,
    name: name as string,
    brand: brand as string,
    target_price: target_price as number,
    price: price as number,
    fetched_at: hoursAgo(3),
  }));

  const atTarget = (g: Game) =>
    g.price != null && g.target_price != null && g.price <= g.target_price;
  const history = (game: Game, days: number): Point[] =>
    game.price == null
      ? []
      : Array.from({ length: days * 2 }, (_, i) => {
          const back = days * 2 - 1 - i,
            regular = game.regular_price!,
            sale = Math.floor((back + Number(game.id) * 5) / 9) % 4,
            price =
              back < 6
                ? game.price!
                : round(regular * [1, 0.7, 0.85, 0.5][sale]);
          return {
            price,
            regular_price: regular,
            store: back < 6 ? game.store! : ["Steam", "GOG"][sale % 2],
            fetched_at: hoursAgo(back * 12 + 1),
          };
        });

  const handle = (path: string, method: string, data: any): unknown => {
    const url = new URL(path, "https://demo.invalid"),
      params = url.searchParams,
      [, resource, id, child] = url.pathname.split("/");
    if (resource === "me") return { email };
    if (resource === "status") {
      const check = { status: "ok", finished_at: hoursAgo(2) };
      return { games: check, watches: check };
    }
    if (resource === "summary")
      return {
        games: games.length,
        at_target: games.filter(atTarget).length,
        unknown: games.filter((g) => g.price == null).length,
        stale: games.filter(
          (g) =>
            g.fetched_at && Date.now() - Date.parse(g.fetched_at) > 24 * HOUR,
        ).length,
        last_observed: hoursAgo(2),
      };
    if (resource === "search")
      return { title: data.title, selection: data.title };
    if (resource === "activity")
      return {
        items: [
          ["game", "Hades", 499, 3],
          ["watch", "Casio G-Shock G1714", 26995, 27],
          ["game", "Celeste", 299, 75],
          ["game", "Hollow Knight", 349, 170],
        ].map(([kind, title, price, hours]) => ({
          kind,
          title,
          price,
          notified_at: hoursAgo(hours as number),
        })),
      };
    if (resource === "settings") {
      if (method === "PATCH") notifications = data.email;
      return { email: notifications };
    }
    if (resource === "connections") {
      if (method === "DELETE")
        connections = connections.filter((c) => c.id !== id);
      return { items: connections };
    }
    if (resource === "tokens") {
      if (method === "DELETE") tokens = tokens.filter((t) => t.id !== id);
      if (method === "POST") {
        const item: McpToken = {
          id: crypto.randomUUID(),
          name: data.name,
          can_write: data.can_write,
          created_at: hoursAgo(0),
          expires_at: hoursAgo(-24 * data.days),
          last_used_at: null,
        };
        tokens = [item, ...tokens];
        return { token: "dhmcp_sample-token-that-opens-nothing", item };
      }
      return { items: tokens };
    }
    if (resource === "export")
      return new Blob(
        [
          toCsv([
            [
              "type",
              "title",
              "latest_price",
              "target_price",
              "store",
              "last_checked",
            ],
            ...games.map((g) => [
              "game",
              g.title,
              g.price,
              g.target_price,
              g.store,
              g.fetched_at,
            ]),
            ...watches.map((w) => [
              "watch",
              w.name,
              w.price,
              w.target_price,
              "Swiss Time House",
              w.fetched_at,
            ]),
          ]),
        ],
        { type: "text/csv" },
      );
    if (resource === "watches") {
      if (method === "PATCH")
        watches = watches.map((w) =>
          w.id === id ? { ...w, target_price: data.target_price } : w,
        );
      if (method === "DELETE") watches = watches.filter((w) => w.id !== id);
      return { items: watches };
    }
    if (resource === "games" && child === "history") {
      const game = games.find((g) => g.id === id)!;
      return { game, points: history(game, Number(params.get("days") ?? 30)) };
    }
    if (resource === "games" && method === "PATCH") {
      games = games.map((g) =>
        g.id === id ? { ...g, target_price: data.target_price } : g,
      );
      return { ok: true };
    }
    if (resource === "games" && method === "DELETE") {
      games = games.filter((g) => g.id !== id);
      return { ok: true };
    }
    if (resource === "games" && method === "POST") {
      if (games.some((g) => g.title === data.selection))
        return { existing: true };
      if (games.length >= 100)
        throw new Error(
          "You can track up to 100 games. Remove one to try adding another.",
        );
      const game: Game = {
        id: crypto.randomUUID(),
        title: data.selection,
        target_price: data.target_price,
        price: null,
      };
      games = [...games, game];
      return game;
    }
    if (resource === "games") {
      const query = (params.get("q") ?? "").toLowerCase(),
        status = params.get("status") ?? "all",
        sort = params.get("sort") ?? "name",
        page = Number(params.get("page") ?? 1),
        limit = Number(params.get("limit") ?? 10);
      const gap = (g: Game) =>
        g.price != null && g.target_price != null
          ? g.price - g.target_price
          : Infinity;
      const compare = (a: number, b: number) => (a === b ? 0 : a - b);
      const rows = games
        .filter((g) => g.title.toLowerCase().includes(query))
        .filter((g) =>
          status === "deal"
            ? atTarget(g)
            : status === "unknown"
              ? g.price == null
              : status === "watching"
                ? g.target_price == null ||
                  (g.price != null && g.price > g.target_price)
                : true,
        )
        .sort((a, b) =>
          sort === "price"
            ? compare(a.price ?? Infinity, b.price ?? Infinity)
            : sort === "gap"
              ? compare(gap(a), gap(b))
              : a.title.localeCompare(b.title),
        );
      return {
        items: rows.slice((page - 1) * limit, page * limit),
        total: rows.length,
        limit,
        page,
      };
    }
    throw new Error("Unknown demo operation");
  };
  return async (path, options = {}) =>
    handle(path, options.method ?? "GET", options.body) as never;
}
