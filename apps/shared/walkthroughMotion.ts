import { useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';

type Edge = { left: number; right: number };
export type WalkthroughMotion = { from: number; to: number; fade: number[]; lead: number; trail: number };

function range(value: number, start: number, end: number) {
  return Math.min(1, Math.max(0, (value - start) / (end - start)));
}

function ease(value: number) {
  return value * value * (3 - 2 * value);
}

export function walkthroughMotion(stage: number, scrollProgress?: number): WalkthroughMotion {
  const fade = [0, 0, 0];
  if (scrollProgress === undefined) {
    fade[stage] = 1;
    return { from: stage, to: stage, fade, lead: 0, trail: 0 };
  }

  const from = scrollProgress < .5 ? 0 : 1;
  const to = from + 1;
  const t = from === 0 ? range(scrollProgress, .225, .445) : range(scrollProgress, .555, .775);
  fade[from] = 1 - ease(range(t, .02, .64));
  fade[to] = ease(range(t, .36, .98));
  // Move the leading edge first, then let the trailing edge catch up at the same linear rate.
  return { from, to, fade, lead: range(t, 0, .67), trail: range(t, .33, 1) };
}

export function useUnderlineEdges(track: RefObject<HTMLDivElement | null>) {
  const [edges, setEdges] = useState<Edge[]>([]);
  useLayoutEffect(() => {
    const root = track.current;
    if (!root) return;
    const targets = Array.from(root.querySelectorAll<HTMLElement>('[data-underline-target]'));
    const measure = () => {
      const next = targets.map(target => ({ left: target.offsetLeft, right: target.offsetLeft + target.offsetWidth }));
      setEdges(previous => previous.length === next.length &&
        previous.every((edge, index) => edge.left === next[index].left && edge.right === next[index].right) ? previous : next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    targets.forEach(target => observer.observe(target));
    measure();
    return () => observer.disconnect();
  }, [track]);
  return edges;
}

export function underlineTransform(edges: Edge[], { from, to, lead, trail }: WalkthroughMotion) {
  if (!edges[from] || !edges[to]) return undefined;
  const start = edges[from];
  const end = edges[to];
  const forward = end.left >= start.left;
  const left = start.left + (end.left - start.left) * (forward ? trail : lead);
  const right = start.right + (end.right - start.right) * (forward ? lead : trail);
  return `translateX(${left}px) scaleX(${Math.max(1, right - left)})`;
}
