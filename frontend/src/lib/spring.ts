export const reducedMotion = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Spring from the current value, keeping the velocity (px/s) of the gesture that
 * released it. Returns a stop function so it can be grabbed mid-flight.
 */
export function spring(
  from: number,
  to: number,
  velocity: number,
  { response = 0.34, damping = 1 },
  onUpdate: (value: number) => void,
  onDone?: () => void,
) {
  if (reducedMotion()) {
    onUpdate(to);
    onDone?.();
    return () => {};
  }
  const stiffness = (2 * Math.PI / response) ** 2,
    friction = (4 * Math.PI * damping) / response;
  let value = from,
    last = performance.now(),
    frame = requestAnimationFrame(function tick(now) {
      let left = Math.min(0.064, Math.max(0, (now - last) / 1000));
      last = now;
      while (left > 0) {
        const dt = Math.min(left, 0.004);
        velocity += (-stiffness * (value - to) - friction * velocity) * dt;
        value += velocity * dt;
        left -= dt;
      }
      if (Math.abs(value - to) < 0.5 && Math.abs(velocity) < 10) {
        onUpdate(to);
        onDone?.();
        return;
      }
      onUpdate(value);
      frame = requestAnimationFrame(tick);
    });
  return () => cancelAnimationFrame(frame);
}
/** Where a flick would come to rest, using scroll-style deceleration. */
export const project = (velocity: number, rate = 0.998) =>
  ((velocity / 1000) * rate) / (1 - rate);
export const rubberband = (over: number, size: number) =>
  (over * size * 0.55) / (size + 0.55 * Math.abs(over));
