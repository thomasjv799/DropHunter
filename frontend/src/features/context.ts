import { createContext, useContext, useEffect } from "react";
import type { Call, Game } from "../lib/types.ts";
import type { Notify } from "../ui/toast.tsx";

export interface WorkspaceContext {
  call: Call;
  notify: Notify;
  /** Changes after every mutation so open views reload. */
  version: number;
  refresh: () => void;
  editTarget: (item: TargetItem) => void;
  confirmRemove: (item: RemoveItem) => void;
}
export interface TargetItem {
  path: string;
  name: string;
  target: number | null;
  required: boolean;
}
export interface TrackItem {
  title: string;
}
/** Close whatever is open, or only this item if it is still the one shown. */
export type CloseItem<T> = (item?: T) => void;
export interface RemoveItem {
  path: string;
  name: string;
  onRemoved?: () => void;
  /** Wording for things other than tracked items. */
  copy?: { title: string; text: string; keep: string; action: string; done: string };
}
export const Workspace = createContext<WorkspaceContext>(null!);
export const useWorkspace = () => useContext(Workspace);
export const gameTarget = (game: Game): TargetItem => ({
  path: "/games/" + game.id,
  name: game.title,
  target: game.target_price == null ? null : Number(game.target_price),
  required: false,
});
/** After a change removes the focused control, continue from the page, not the top. */
export function useRestoreFocus(data: unknown) {
  const { version } = useWorkspace();
  useEffect(() => {
    if (version > 0 && document.activeElement === document.body)
      document.getElementById("main")?.focus({ preventScroll: true });
  }, [data, version]);
}
