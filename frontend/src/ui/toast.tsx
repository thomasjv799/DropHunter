import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "./cn.ts";

interface Item {
  id: number;
  text: string;
  tone: "info" | "error";
  leaving?: boolean;
}
export type Notify = (text: string, tone?: Item["tone"]) => void;

/** Everything outside an open sheet is inert, so messages must live inside it. */
const findHost = () =>
  document.querySelector("dialog.sheet[open]") ?? document.body;

export function useToasts() {
  const [items, setItems] = useState<Item[]>([]),
    next = useRef(0),
    region = useRef<HTMLDivElement>(null),
    [host, setHost] = useState<Element>(document.body);
  const notify = useCallback<Notify>((text, tone = "info") => {
    const id = next.current++;
    setHost(findHost());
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
  // When the sheet closes, bring its message back to the page.
  useEffect(() => {
    const move = () => setHost(findHost());
    document.addEventListener("close", move, true);
    return () => document.removeEventListener("close", move, true);
  }, []);
  // Popovers share the dialogs' top layer, so messages aren't covered by them.
  const visible = items.length > 0;
  useEffect(() => {
    region.current!.togglePopover(visible);
  }, [visible, host]);
  const toaster = createPortal(
    <div
      ref={region}
      popover="manual"
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-auto m-0 w-full max-w-none overflow-visible border-0 bg-transparent open:flex bottom-[calc(5.5rem+env(safe-area-inset-bottom))] flex-col items-center gap-2 px-4 md:bottom-6"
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
    </div>,
    host,
  );
  return { notify, toaster };
}
