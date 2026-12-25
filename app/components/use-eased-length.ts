import { useEffect, useRef, useState } from "react";

// Keep fractional progress between frames. A null cursor shows history and edits immediately.
export function useEasedLength(target: number, streaming: boolean) {
  // A remounted message already has a visible prefix. Animate only future additions.
  const [cursor, setCursor] = useState<number | null>(streaming ? target : null);
  const position = useRef(target);
  const active = cursor !== null;
  if (streaming && !active) setCursor(0);

  useEffect(() => {
    if (!active) {
      position.current = 0;
      return;
    }
    if (streaming && position.current === target) return;

    let previous = performance.now();
    const immediate = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    function advance() {
      const now = performance.now();
      const elapsed = now - previous;
      previous = now;
      const remaining = target - position.current;

      // Follow the backlog during generation, then drain the tail more quickly.
      const tau = streaming ? 120 : 45;
      const step = Math.max(remaining * -Math.expm1(-elapsed / tau), elapsed / 32);
      position.current = immediate ? target : Math.min(target, position.current + step);

      const caughtUp = position.current === target;
      setCursor(caughtUp && !streaming ? null : Math.floor(position.current));

      if (!caughtUp) {
        frame = requestAnimationFrame(advance);
      }
    }

    let frame = requestAnimationFrame(advance);

    return () => cancelAnimationFrame(frame);
  }, [active, streaming, target]);

  return cursor ?? target;
}
