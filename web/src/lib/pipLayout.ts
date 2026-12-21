export type Point = { x: number; y: number };
export type Bounds = { left: number; top: number; right: number; bottom: number };

export function pipWidth(width: number, available: number) {
  return Math.min(available, 640, Math.max(248, width));
}

export function pipPosition(point: Point, bounds: Bounds, width: number, height: number, snap = false): Point {
  function axis(value: number, min: number, max: number) {
    max = Math.max(min, max);
    if (value < 0) return max;
    const edge = value - min < max - value ? min : max;
    if (snap && Math.abs(value - edge) <= 24) return edge;
    return Math.max(min, Math.min(max, value));
  }
  return {
    x: axis(point.x, bounds.left, bounds.right - width),
    y: axis(point.y, bounds.top, bounds.bottom - height),
  };
}
