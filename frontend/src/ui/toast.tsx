import { useCallback, useRef, useState } from "react";
import { cn } from "./cn.ts";

interface Item {
  id: number;
  text: string;
  tone: "info" | "error";
  leaving?: boolean;
}
export type Notify = (text: string, tone?: Item["tone"]) => void;

export function useToasts() {
  const [items, setItems] = useState<Item[]>([]),
    next = useRef(0);
  const notify = useCallback<Notify>((text, tone = "info") => {
    const id = next.current++;
    setItems((all) => [...all.slice(-2), { id, text, tone }]);
    setTimeout(
      () =>
        setItems((all) =>
          all.map((i) => (i.id === id ? { ...i, leaving: true } : i)),
        ),
      tone === "error" ? 7000 : 4000,
    );
    setTimeout(
      () => setItems((all) => all.filter((i) => i.id !== id)),
      tone === "error" ? 7300 : 4300,
    );
  }, []);
  const toaster = (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-50 flex flex-col items-center gap-2 px-4 md:bottom-6"
    >
      {items.map((item) => (
        <p
          key={item.id}
          className={cn(
            "toast max-w-md rounded-2xl px-4 py-2.5 text-sm font-medium shadow-lift",
            item.tone === "error"
              ? "bg-danger text-on-danger"
              : "bg-ink text-canvas",
            item.leaving && "leaving",
          )}
        >
          {item.text}
        </p>
      ))}
    </div>
  );
  return { notify, toaster };
}
