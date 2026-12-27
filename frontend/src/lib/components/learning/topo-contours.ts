/**
 * Deterministic, zero-dependency, SSR-safe Marching Squares topographic contour
 * generator for the Learn trail map.
 *
 * Evaluates a continuous 2D elevation field composed of organic Gaussian hills,
 * valleys, and gently undulating ridges across the full map canvas, extracts
 * non-intersecting elevation isolines, stitches connected segments into open
 * polylines and closed loops, and smooths them into flowing quadratic SVG paths.
 */

export interface TopoContourPath {
  d: string;
  level: number;
  isIndex: boolean;
}

interface Hill {
  u: number;
  v: number;
  amp: number;
  sx: number;
  sy: number;
  cos: number;
  sin: number;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function buildHills(vMax: number): Hill[] {
  const rand = createRng(0x5a7f3c91);
  const hills: Hill[] = [];
  const bandHeight = 0.52;
  const bandCount = Math.ceil((vMax + 0.5) / bandHeight);

  for (let b = -1; b <= bandCount; b++) {
    const baseV = b * bandHeight;
    // Place 2 asymmetric peaks and 1 valley/saddle per band so nested rings form naturally without tiling.
    for (let j = 0; j < 3; j++) {
      const isValley = j === 2;
      const u = 0.06 + ((j * 0.34 + rand() * 0.26) % 0.9);
      const v = baseV + rand() * bandHeight;
      const angle = rand() * Math.PI;
      const sx = 0.14 + rand() * 0.15;
      const sy = 0.1 + rand() * 0.12;
      const amp = isValley ? -(0.45 + rand() * 0.45) : 0.75 + rand() * 0.65;
      hills.push({
        u,
        v,
        amp,
        sx,
        sy,
        cos: Math.cos(angle),
        sin: Math.sin(angle)
      });
    }
  }
  return hills;
}

function sampleElevation(u: number, v: number, hills: readonly Hill[]): number {
  let z = 0.16 * Math.sin(u * 2.4 + v * 0.95 + 0.4) + 0.13 * Math.cos(u * 1.75 - v * 1.35 + 1.1);

  for (let i = 0; i < hills.length; i++) {
    const h = hills[i];
    const dv = v - h.v;
    // Quick vertical culling keeps sampling fast over tall canvases.
    if (dv > 1.35 || dv < -1.35) continue;
    const du = u - h.u;
    const rx = (du * h.cos + dv * h.sin) / h.sx;
    const ry = (-du * h.sin + dv * h.cos) / h.sy;
    const dist2 = rx * rx + ry * ry;
    if (dist2 < 10) {
      z += h.amp * Math.exp(-0.5 * dist2);
    }
  }
  return z;
}

interface Segment {
  aKey: string;
  bKey: string;
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

function interp(a: number, b: number, level: number): number {
  const denom = b - a;
  if (Math.abs(denom) < 1e-6) return 0.5;
  return Math.max(0.02, Math.min(0.98, (level - a) / denom));
}

function smoothPolyline(pts: Array<[number, number]>, closed: boolean): string {
  const n = pts.length;
  if (n < 2) return '';
  if (n === 2) {
    return `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)} L ${pts[1][0].toFixed(1)} ${pts[1][1].toFixed(1)}`;
  }

  const parts: string[] = [];
  if (closed) {
    const startX = (pts[n - 1][0] + pts[0][0]) * 0.5;
    const startY = (pts[n - 1][1] + pts[0][1]) * 0.5;
    parts.push(`M ${startX.toFixed(1)} ${startY.toFixed(1)}`);
    for (let i = 0; i < n; i++) {
      const curr = pts[i];
      const next = pts[(i + 1) % n];
      const mx = (curr[0] + next[0]) * 0.5;
      const my = (curr[1] + next[1]) * 0.5;
      parts.push(`Q ${curr[0].toFixed(1)} ${curr[1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`);
    }
    parts.push('Z');
  } else {
    parts.push(`M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`);
    for (let i = 1; i < n - 1; i++) {
      const curr = pts[i];
      const next = pts[i + 1];
      const mx = (curr[0] + next[0]) * 0.5;
      const my = (curr[1] + next[1]) * 0.5;
      parts.push(`Q ${curr[0].toFixed(1)} ${curr[1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`);
    }
    const last = pts[n - 1];
    parts.push(`L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`);
  }
  return parts.join(' ');
}

function stitchSegments(
  segments: readonly Segment[]
): Array<{ pts: Array<[number, number]>; closed: boolean }> {
  const adj = new Map<string, number[]>();
  const addAdj = (key: string, idx: number) => {
    const list = adj.get(key);
    if (list) list.push(idx);
    else adj.set(key, [idx]);
  };
  for (let i = 0; i < segments.length; i++) {
    addAdj(segments[i].aKey, i);
    addAdj(segments[i].bKey, i);
  }

  const used = new Uint8Array(segments.length);
  const chains: Array<{ pts: Array<[number, number]>; closed: boolean }> = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const seed = segments[i];
    const pts: Array<[number, number]> = [
      [seed.ax, seed.ay],
      [seed.bx, seed.by]
    ];
    let headKey = seed.aKey;
    let tailKey = seed.bKey;

    // Extend forward from tailKey.
    while (true) {
      const neighbors = adj.get(tailKey);
      let nextIdx = -1;
      if (neighbors) {
        for (const cand of neighbors) {
          if (!used[cand]) {
            nextIdx = cand;
            break;
          }
        }
      }
      if (nextIdx === -1) break;
      used[nextIdx] = 1;
      const seg = segments[nextIdx];
      if (seg.aKey === tailKey) {
        pts.push([seg.bx, seg.by]);
        tailKey = seg.bKey;
      } else {
        pts.push([seg.ax, seg.ay]);
        tailKey = seg.aKey;
      }
    }

    // Extend backward from headKey.
    while (true) {
      const neighbors = adj.get(headKey);
      let prevIdx = -1;
      if (neighbors) {
        for (const cand of neighbors) {
          if (!used[cand]) {
            prevIdx = cand;
            break;
          }
        }
      }
      if (prevIdx === -1) break;
      used[prevIdx] = 1;
      const seg = segments[prevIdx];
      if (seg.bKey === headKey) {
        pts.unshift([seg.ax, seg.ay]);
        headKey = seg.aKey;
      } else {
        pts.unshift([seg.bx, seg.by]);
        headKey = seg.bKey;
      }
    }

    const closed = headKey === tailKey && pts.length >= 4;
    if (closed) pts.pop();
    if (pts.length >= 4) {
      chains.push({ pts, closed });
    }
  }

  return chains;
}

/**
 * Generates smooth organic topographic contour SVG paths for the given map dimensions.
 */
export function generateTopoContours(
  widthPx: number,
  heightPx: number,
  levelCount = 10
): TopoContourPath[] {
  const width = Math.max(240, Math.round(widthPx));
  const height = Math.max(300, Math.round(heightPx));

  // Keep grid resolution fast (<4ms) yet fine enough for smooth nested contour rings.
  const cell = width < 460 ? 18 : 22;
  const cols = Math.max(10, Math.ceil(width / cell));
  const rows = Math.max(14, Math.ceil(height / cell));
  const dx = width / cols;
  const dy = height / rows;

  const vMax = height / width;
  const hills = buildHills(vMax);

  const stride = cols + 1;
  const field = new Float32Array((rows + 1) * stride);
  let minE = Infinity;
  let maxE = -Infinity;

  for (let r = 0; r <= rows; r++) {
    const v = (r * dy) / width;
    const rowOff = r * stride;
    for (let c = 0; c <= cols; c++) {
      const u = (c * dx) / width;
      const val = sampleElevation(u, v, hills);
      field[rowOff + c] = val;
      if (val < minE) minE = val;
      if (val > maxE) maxE = val;
    }
  }

  const span = maxE - minE;
  if (span < 1e-4) return [];

  const paths: TopoContourPath[] = [];

  for (let l = 0; l < levelCount; l++) {
    const t = 0.14 + (l / Math.max(1, levelCount - 1)) * 0.76;
    const level = minE + t * span;
    const segments: Segment[] = [];

    for (let r = 0; r < rows; r++) {
      const row0 = r * stride;
      const row1 = (r + 1) * stride;
      const y0 = r * dy;
      const y1 = y0 + dy;

      for (let c = 0; c < cols; c++) {
        const tl = field[row0 + c];
        const tr = field[row0 + c + 1];
        const br = field[row1 + c + 1];
        const bl = field[row1 + c];

        const code =
          (tl >= level ? 8 : 0) |
          (tr >= level ? 4 : 0) |
          (br >= level ? 2 : 0) |
          (bl >= level ? 1 : 0);

        if (code === 0 || code === 15) continue;

        const x0 = c * dx;
        const x1 = x0 + dx;

        const edge = (which: 0 | 1 | 2 | 3): [string, number, number] => {
          switch (which) {
            case 0: // top
              return [`h:${c},${r}`, x0 + interp(tl, tr, level) * dx, y0];
            case 1: // right
              return [`v:${c + 1},${r}`, x1, y0 + interp(tr, br, level) * dy];
            case 2: // bottom
              return [`h:${c},${r + 1}`, x0 + interp(bl, br, level) * dx, y1];
            case 3: // left
              return [`v:${c},${r}`, x0, y0 + interp(tl, bl, level) * dy];
          }
        };

        const emit = (e1: 0 | 1 | 2 | 3, e2: 0 | 1 | 2 | 3) => {
          const [aKey, ax, ay] = edge(e1);
          const [bKey, bx, by] = edge(e2);
          segments.push({ aKey, bKey, ax, ay, bx, by });
        };

        switch (code) {
          case 1:
          case 14:
            emit(3, 2);
            break;
          case 2:
          case 13:
            emit(2, 1);
            break;
          case 3:
          case 12:
            emit(3, 1);
            break;
          case 4:
          case 11:
            emit(0, 1);
            break;
          case 5: {
            const avg = (tl + tr + br + bl) * 0.25;
            if (avg >= level) {
              emit(3, 0);
              emit(2, 1);
            } else {
              emit(3, 2);
              emit(0, 1);
            }
            break;
          }
          case 6:
          case 9:
            emit(0, 2);
            break;
          case 7:
          case 8:
            emit(3, 0);
            break;
          case 10: {
            const avg = (tl + tr + br + bl) * 0.25;
            if (avg >= level) {
              emit(0, 1);
              emit(3, 2);
            } else {
              emit(3, 0);
              emit(2, 1);
            }
            break;
          }
        }
      }
    }

    const chains = stitchSegments(segments);
    const isIndex = l % 3 === 1;
    for (const chain of chains) {
      const d = smoothPolyline(chain.pts, chain.closed);
      if (d) paths.push({ d, level: l, isIndex });
    }
  }

  return paths;
}
