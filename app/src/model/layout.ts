// Sizes and positions the charts and tables need, as plain functions so they can be tested in Node.

/** Average width of one character of the charts' 11px sans-serif text, in pixels. */
const CHAR = 6.4;
const LINE = 13;

/** Room for a chart's row labels: enough for the longest, but never more than 40% of a narrow chart. */
export function labelMargin(labels: readonly string[], width: number, max = 200): number {
  const longest = Math.max(0, ...labels.map((l) => l.length));
  // Rounded up, so a label that exactly fits the estimate is not cut by fitLabel a pixel short.
  return Math.ceil(Math.min(max, width * 0.4, Math.max(72, longest * CHAR + 14)));
}

/** A label cut to fit a margin, with an ellipsis; the full text stays in the chart's tooltip. */
export function fitLabel(label: string, margin: number): string {
  const room = Math.floor((margin - 14) / CHAR);
  return label.length <= room ? label : `${label.slice(0, Math.max(1, room - 1))}…`;
}

export interface Frame {
  width: number;
  height: number;
  marginLeft: number;
  marginRight: number;
  marginTop: number;
  marginBottom: number;
  /** The x scale: a log scale when true. */
  xLog: boolean;
  xDomain: readonly [number, number];
  yDomain: readonly [number, number];
}

export interface Placed {
  /** Where the label sits, in data coordinates, so a chart can draw it and its leader line as marks. */
  x: number;
  y: number;
  dx: number;
  dy: number;
  anchor: 'start' | 'middle' | 'end';
  /** True when the label moved far enough from its dot to need a line back to it. */
  leader: boolean;
}

interface Box { x1: number; y1: number; x2: number; y2: number }
const overlaps = (a: Box, b: Box) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;

/**
 * Where each point's label goes so no two labels overlap, and none covers a dot. Points that sit close
 * together (several policies near the same speed and win rate) get stacked labels with a leader line.
 * Greedy, highest point first; a label that finds no free place keeps the first candidate.
 */
export function placeLabels(points: readonly { x: number; y: number; label: string }[], f: Frame): Placed[] {
  const px = (x: number) => {
    const [a, b] = f.xLog ? [Math.log(f.xDomain[0]), Math.log(f.xDomain[1])] : f.xDomain;
    const v = f.xLog ? Math.log(x) : x;
    return f.marginLeft + ((v - a) / (b - a)) * (f.width - f.marginLeft - f.marginRight);
  };
  const py = (y: number) => {
    const [a, b] = f.yDomain;
    return f.height - f.marginBottom - ((y - a) / (b - a)) * (f.height - f.marginTop - f.marginBottom);
  };
  const unx = (v: number) => {
    const [a, b] = f.xLog ? [Math.log(f.xDomain[0]), Math.log(f.xDomain[1])] : f.xDomain;
    const t = a + ((v - f.marginLeft) / (f.width - f.marginLeft - f.marginRight)) * (b - a);
    return f.xLog ? Math.exp(t) : t;
  };
  const uny = (v: number) => {
    const [a, b] = f.yDomain;
    return a + ((f.height - f.marginBottom - v) / (f.height - f.marginTop - f.marginBottom)) * (b - a);
  };
  const dots: Box[] = points.map((p) => ({ x1: px(p.x) - 5, y1: py(p.y) - 5, x2: px(p.x) + 5, y2: py(p.y) + 5 }));
  const taken: Box[] = [];
  const out: Placed[] = new Array(points.length);
  const order = points.map((_, i) => i).sort((i, j) => points[j]!.y - points[i]!.y || points[i]!.x - points[j]!.x);

  for (const i of order) {
    const p = points[i]!;
    const cx = px(p.x);
    const cy = py(p.y);
    const w = p.label.length * CHAR;
    type Offset = Omit<Placed, 'x' | 'y'>;
    const candidates: Offset[] = [
      { dx: 0, dy: -11, anchor: 'middle', leader: false },
      { dx: 8, dy: 0, anchor: 'start', leader: false },
      { dx: -8, dy: 0, anchor: 'end', leader: false },
      { dx: 0, dy: 15, anchor: 'middle', leader: false },
    ];
    for (let k = 1; k <= 8; k++) {
      candidates.push({ dx: 14, dy: -11 - k * LINE, anchor: 'start', leader: true });
      candidates.push({ dx: 14, dy: 15 + k * LINE, anchor: 'start', leader: true });
      candidates.push({ dx: -14, dy: -11 - k * LINE, anchor: 'end', leader: true });
    }
    const box = (c: Offset): Box => {
      const x1 = c.anchor === 'start' ? cx + c.dx : c.anchor === 'end' ? cx + c.dx - w : cx + c.dx - w / 2;
      const y1 = cy + c.dy - LINE / 2;
      return { x1, y1, x2: x1 + w, y2: y1 + LINE };
    };
    const inside = (b: Box) => b.y1 >= 0 && b.y2 <= f.height && b.x1 >= 0 && b.x2 <= f.width;
    const free = (b: Box) => inside(b) && !taken.some((t) => overlaps(t, b)) && !dots.some((d) => overlaps(d, b));
    const pick = candidates.find((c) => free(box(c))) ?? candidates[0]!;
    taken.push(box(pick));
    out[i] = { ...pick, x: unx(cx + pick.dx), y: uny(cy + pick.dy) };
  }
  return out;
}
