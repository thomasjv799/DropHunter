import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { messageOf } from "./api.ts";
import type { Call } from "./types.ts";

/**
 * Loads a path and keeps showing the previous result while the next one loads.
 * `path` names the request `data` came from. `loading` is true from the very
 * render that asks for something new, so callers never act on outdated data.
 */
export function useQuery<T>(call: Call, path: string | null, version = 0) {
  const [state, setState] = useState<{
    path: string | null;
    data: T | null;
    error: string | null;
    finished: string | null;
  }>({ path: null, data: null, error: null, finished: null });
  const [attempt, setAttempt] = useState(0),
    request = path === null ? null : `${version}.${attempt} ${path}`,
    loading = state.finished !== request;
  useEffect(() => {
    if (path === null) return;
    let current = true;
    call<T>(path).then(
      (data) =>
        current && setState({ path, data, error: null, finished: request }),
      (error) =>
        current &&
        setState((s) => ({
          ...s,
          error: messageOf(error),
          finished: request,
        })),
    );
    return () => {
      current = false;
    };
  }, [call, path, request]);
  return {
    path: state.path,
    data: state.data,
    error: loading ? null : state.error,
    loading,
    retry: useCallback(() => setAttempt((n) => n + 1), []),
  };
}

export function useMedia(query: string) {
  return useSyncExternalStore(
    useCallback(
      (notify) => {
        const media = matchMedia(query);
        media.addEventListener("change", notify);
        return () => media.removeEventListener("change", notify);
      },
      [query],
    ),
    () => matchMedia(query).matches,
  );
}

export type Theme = "system" | "light" | "dark";
const KEY = "drophunter-theme";
const listeners = new Set<() => void>();
export function getTheme(): Theme {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}
export function applyTheme(theme: Theme) {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}
export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Private browsing: the choice lasts for this page only.
  }
  applyTheme(theme);
  listeners.forEach((notify) => notify());
}
export const useTheme = () =>
  useSyncExternalStore((notify) => {
    listeners.add(notify);
    return () => listeners.delete(notify);
  }, getTheme);
