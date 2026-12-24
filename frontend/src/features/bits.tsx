import { CheckCircle2, Clock, Eye, HelpCircle } from "lucide-react";
import type { ReactNode } from "react";
import {
  formatMoney,
  railPosition,
  RAIL_TARGET,
  type Status,
} from "../lib/model.ts";
import { Button } from "../ui/button.tsx";
import { cn } from "../ui/cn.ts";

const STATUS = {
  deal: ["At target", CheckCircle2, "bg-deal-wash text-deal"],
  watching: ["Watching", Eye, "bg-sunken text-muted"],
  stale: ["Stale price", Clock, "bg-warn-wash text-warn"],
  unknown: ["Not checked", HelpCircle, "bg-sunken text-muted"],
} as const;
export function StatusBadge({ status }: { status: Status }) {
  const [label, Icon, tone] = STATUS[status];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium",
        tone,
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {label}
    </span>
  );
}

/** Where the price sits against the target. The words beside it carry the same fact. */
export function TargetRail({
  price,
  target,
  className,
}: {
  price: number | null;
  target: number | null;
  className?: string;
}) {
  if (price == null || target == null) return null;
  const at = railPosition(Number(price), Number(target)),
    reached = Number(price) <= Number(target);
  return (
    <span
      aria-hidden
      className={cn("relative block h-3 w-full", className)}
    >
      <span className="absolute inset-x-0 top-1 h-1 rounded-full bg-sunken" />
      <span
        className="absolute top-0 h-3 w-0.5 -translate-x-1/2 rounded-full bg-muted"
        style={{ left: `${RAIL_TARGET * 100}%` }}
      />
      <span
        className={cn(
          "absolute top-0.5 size-2 -translate-x-1/2 rounded-full ring-2 ring-surface",
          reached ? "bg-deal" : "bg-ink",
        )}
        style={{ left: `${at * 100}%` }}
      />
    </span>
  );
}
export function gapText(price: number | null, target: number | null) {
  if (target == null) return "Historical-low alert";
  if (price == null) return `Target ${formatMoney(target)}`;
  const gap = Number(price) - Number(target);
  if (gap > 0) return `${formatMoney(gap)} above target`;
  return gap === 0 ? "Exactly at target" : `${formatMoney(-gap)} under target`;
}

export function Empty({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="px-6 py-14 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="mt-1 text-muted">{children}</div>}
    </div>
  );
}
export function LoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div role="alert" className="px-6 py-12 text-center">
      <p className="mb-3">{message}</p>
      <Button size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
export const Skeleton = ({ rows = 6 }: { rows?: number }) => (
  <div role="status" aria-label="Loading" className="space-y-3 p-4 opacity-70">
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="h-10 rounded-xl bg-sunken" />
    ))}
  </div>
);
