export interface Game {
  id: string;
  title: string;
  price: number | null;
  regular_price?: number | null;
  target_price: number | null;
  store?: string | null;
  fetched_at?: string | null;
}
export interface Point {
  price: number;
  regular_price?: number;
  store: string;
  fetched_at: string;
}
export interface Watch {
  id: string;
  name: string;
  brand: string | null;
  price: number | null;
  target_price: number;
  fetched_at: string | null;
}
export interface Alert {
  kind: "game" | "watch";
  title: string;
  price: number;
  notified_at: string;
}
export interface Summary {
  games: number;
  at_target: number;
  unknown: number;
  stale: number;
  last_observed: string | null;
}
export interface Check {
  status: "ok" | "error";
  finished_at: string;
}
export interface CheckStatus {
  games: Check | null;
  watches: Check | null;
}
export interface GamePage {
  items: Game[];
  total: number;
  page: number;
  limit: number;
}
export interface McpToken {
  id: string;
  name: string;
  can_write: boolean;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
}
/** An app connected by signing in. It expires unless the app keeps using it. */
export type Connection = McpToken;
/** An app asking to connect. `destination` is checked by the server; `name` is not. */
export interface ConnectionRequest {
  name: string;
  destination: string;
  may_write: boolean;
  problem: string | null;
}
export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  as?: "json" | "blob";
}
export type Call = <T>(path: string, options?: RequestOptions) => Promise<T>;
