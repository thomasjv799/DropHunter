import { useEffect, useRef, type PointerEvent, type ReactNode } from "react";
import { project, rubberband, spring } from "../lib/spring.ts";

/** Bottom sheet that tracks the finger, can be caught mid-flight, and keeps its momentum. */
export function Sheet({
  open,
  onClose,
  label,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    y = useRef(0),
    stop = useRef(() => {}),
    drag = useRef<{
      id: number;
      start: number;
      from: number;
      track: [number, number][];
    } | null>(null);
  const move = (value: number) => {
    y.current = value;
    ref.current!.style.transform = value ? `translateY(${value}px)` : "";
  };
  const settle = (to: number, velocity = 0, done?: () => void) => {
    stop.current();
    stop.current = spring(
      y.current,
      to,
      velocity,
      { response: 0.34, damping: velocity ? 0.85 : 1 },
      move,
      done,
    );
  };
  const leave = (velocity = 0) => {
    const node = ref.current!;
    node.classList.add("closing");
    // Critically damped on the way out: overshoot would only be hidden below the edge.
    stop.current();
    stop.current = spring(
      y.current,
      node.offsetHeight,
      velocity,
      { response: 0.3 },
      move,
      () => node.close(),
    );
  };
  useEffect(() => {
    const node = ref.current!;
    if (open && !node.open) {
      node.classList.remove("closing");
      node.showModal();
      move(node.offsetHeight);
      settle(0);
    } else if (open) {
      node.classList.remove("closing");
      settle(0);
    } else if (node.open) leave();
  }, [open]);
  useEffect(() => () => stop.current(), []);

  const down = (e: PointerEvent) => {
    if (drag.current || (e.target as Element).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    stop.current();
    ref.current!.classList.remove("closing");
    drag.current = {
      id: e.pointerId,
      start: e.clientY,
      from: y.current,
      track: [[e.timeStamp, e.clientY]],
    };
  };
  const track = (e: PointerEvent) => {
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    d.track.push([e.timeStamp, e.clientY]);
    if (d.track.length > 5) d.track.shift();
    const next = d.from + e.clientY - d.start;
    move(next < 0 ? rubberband(next, ref.current!.offsetHeight) : next);
  };
  const up = (e: PointerEvent) => {
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    drag.current = null;
    const [t0, y0] = d.track[0],
      elapsed = e.timeStamp - t0,
      velocity = elapsed > 0 ? ((e.clientY - y0) / elapsed) * 1000 : 0;
    if (y.current + project(velocity) > ref.current!.offsetHeight / 2)
      leave(velocity);
    else settle(0, velocity);
  };
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        leave();
      }}
      onClick={(e) => e.target === e.currentTarget && leave()}
      className="sheet fixed inset-x-0 top-auto bottom-0 m-0 max-h-[92dvh] w-full max-w-none flex-col overflow-visible rounded-t-3xl bg-surface text-ink shadow-lift open:flex"
    >
      {/* Covers the gap when the sheet is pulled up past its edge. */}
      <span
        aria-hidden
        className="absolute inset-x-0 top-full h-40 bg-surface"
      />
      <div
        onPointerDown={down}
        onPointerMove={track}
        onPointerUp={up}
        onPointerCancel={up}
        className="flex shrink-0 cursor-grab touch-none items-center justify-center pt-3 pb-4"
      >
        <span aria-hidden className="h-1.5 w-10 rounded-full bg-line" />
        <button
          type="button"
          onClick={() => leave()}
          className="press absolute top-3 right-4 h-8 rounded-full bg-sunken px-3 text-sm font-medium"
        >
          Done
        </button>
      </div>
      <div className="overflow-y-auto overscroll-contain px-5 pt-2 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
        {children}
      </div>
    </dialog>
  );
}
