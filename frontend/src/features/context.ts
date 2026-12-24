import { createContext, useContext } from "react";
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
export interface RemoveItem {
  path: string;
  name: string;
  onRemoved?: () => void;
}
export const Workspace = createContext<WorkspaceContext>(null!);
export const useWorkspace = () => useContext(Workspace);
export const gameTarget = (game: Game): TargetItem => ({
  path: "/games/" + game.id,
  name: game.title,
  target: game.target_price == null ? null : Number(game.target_price),
  required: false,
});
