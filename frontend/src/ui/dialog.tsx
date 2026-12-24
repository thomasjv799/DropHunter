import { useEffect, useId, useRef, type ReactNode } from "react";
import { cn } from "./cn.ts";

export function Dialog({
  open,
  onClose,
  title,
  children,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    label = useId();
  useEffect(() => {
    if (open && !ref.current!.open) ref.current!.showModal();
    else if (!open) ref.current!.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={label}
      onClose={onClose}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      className={cn(
        "modal m-auto [overflow-wrap:anywhere] w-[min(26rem,calc(100vw-2rem))] rounded-3xl bg-surface text-ink shadow-lift",
        className,
      )}
    >
      <div className="p-6">
        <h2 id={label} className="text-xl font-semibold tracking-tight">
          {title}
        </h2>
        {children}
      </div>
    </dialog>
  );
}
