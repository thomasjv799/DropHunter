import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "./cn.ts";

/** One choice from a few. The selection slides so the change reads as one object. */
export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
  current = "pressed",
  className,
}: {
  label: string;
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  current?: "pressed" | "page";
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null),
    [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const root = ref.current!;
    const measure = () => {
      const active = root.querySelector<HTMLElement>("[data-active=true]");
      setPill(
        active && { left: active.offsetLeft, width: active.offsetWidth },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const child of root.children) observer.observe(child);
    return () => observer.disconnect();
  }, [value, options.length]);
  return (
    <div
      ref={ref}
      role={current === "page" ? undefined : "group"}
      aria-label={current === "page" ? undefined : label}
      className={cn("relative flex rounded-full bg-sunken p-1", className)}
    >
      {pill && (
        <span
          aria-hidden
          className="pill absolute inset-y-1 left-0 rounded-full bg-raised shadow-sm transition-[transform,width] duration-200 ease-out"
          style={{
            transform: `translateX(${pill.left}px)`,
            width: pill.width,
          }}
        />
      )}
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            data-active={active}
            aria-pressed={current === "pressed" ? active : undefined}
            aria-current={current === "page" && active ? "page" : undefined}
            onClick={() => onChange(option.value)}
            className={cn(
              "press relative flex-1 rounded-full px-3.5 py-1.5 text-sm font-medium whitespace-nowrap",
              active ? "text-ink" : "text-muted hover:text-ink",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
