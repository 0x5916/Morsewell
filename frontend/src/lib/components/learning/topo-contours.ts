/**
 * Deterministic, zero-dependency, SSR-safe Marching Squares topographic contour
 * generator for the Learn trail map.
 *
 * Anchors the continuous 2D elevation field directly to the 39 Koch lesson
 * waypoints and their curriculum difficulty scores:
 * - Tight, steep peaks & ridge shoulders cluster around `'ridge'` lessons so
 *   the trail visibly climbs through dense concentric contour rings.
 * - Broad, calm saddles & valley basins open up around `'breather'` lessons.
 * - Subtle off-trail terrain fills the map corners into one cohesive sheet.
 */

import type { KochTerrainTier } from './koch-terrain';

export interface TopoContourPath {
  d: string;
  level: number;
  isIndex: boolean;
}

export interface TopoTerrainAnchor {
  x: number;
  y: number;
  elevation: number;
  climbScore: number;
  tier: KochTerrainTier;
}

interface TerrainFeature {
  u: number;
  v: number;
  amp: number;
  sx: number;
  sy: number;
  cos: number;
  sin: number;
  cullV: number;
}

interface ValleyMask {
  u: number;
  v: number;
  sx: number;
  sy: number;
  strength: number;
  cullV: number;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function buildFallbackFeatures(vMax: number): {
  features: TerrainFeature[];
  valleys: ValleyMask[];
} {
  const rand = createRng(0x5a7f3c91);
  const features: TerrainFeature[] = [];
  const bandHeight = 0.52;
  const bandCount = Math.ceil((vMax + 0.5) / bandHeight);

  for (let b = -1; b <= bandCount; b++) {
    const baseV = b * bandHeight;
    for (let j = 0; j < 3; j++) {
      const isValley = j === 2;
      const u = 0.06 + ((j * 0.34 + rand() * 0.26) % 0.9);
      const v = baseV + rand() * bandHeight;
      const angle = rand() * Math.PI;
      const sx = 0.14 + rand() * 0.15;
      const sy = 0.1 + rand() * 0.12;
      const amp = isValley ? -(0.45 + rand() * 0.45) : 0.75 + rand() * 0.65;
      features.push({
        u,
        v,
        amp,
        sx,
        sy,
        cos: Math.cos(angle),
        sin: Math.sin(angle),
        cullV: Math.max(sx, sy) * 3.4
      });
    }
  }
  return { features, valleys: [] };
}

function buildAnchoredField(
  width: number,
  anchors: readonly TopoTerrainAnchor[]
): { features: TerrainFeature[]; valleys: ValleyMask[] } {
  const rand = createRng(0x31b9e47d);
  const features: TerrainFeature[] = [];
  const valleys: ValleyMask[] = [];

  // Derive characteristic normalized vertical step so peaks/valleys scale cleanly
  // across both wide desktop canvases and narrow mobile canvases.
  const dys: number[] = [];
  for (let i = 1; i < anchors.length; i++) {
    dys.push(Math.max(40, anchors[i].y - anchors[i - 1].y));
  }
  dys.sort((a, b) => a - b);
  const medianDy = dys.length > 0 ? dys[Math.floor(dys.length / 2)] : 100;
  const stepV = medianDy / width;

  const pushFeature = (
    u: number,
    v: number,
    amp: number,
    sx: number,
    sy: number,
    angle: number
  ) => {
    features.push({
      u,
      v,
      amp,
      sx,
      sy,
      cos: Math.cos(angle),
      sin: Math.sin(angle),
      cullV: Math.max(sx, sy) * 3.4
    });
  };

  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    const u = a.x / width;
    const v = a.y / width;
    const sideSign = i % 2 === 0 ? 1 : -1;

    if (a.tier === 'ridge') {
      // Primary crisp mountain peak positioned right across the ridge approach
      // so the trail visibly climbs through tightly packed concentric contour rings.
      const offsetU = sideSign * (0.02 + rand() * 0.03);
      const uPeak = clamp(u + offsetU, 0.1, 0.9);
      const vPeak = v - (0.04 + rand() * 0.1) * stepV;
      const angle = (rand() - 0.5) * 1.1;
      const sx = 0.115 + rand() * 0.03;
      const sy = (0.52 + rand() * 0.14) * stepV;
      const amp = 1.65 + 0.75 * a.climbScore;
      pushFeature(uPeak, vPeak, amp, sx, sy, angle);

      // Secondary geological ridge spur elongating the summit contour form.
      const spurDir = uPeak < 0.5 ? 1 : -1;
      const uSpur = clamp(uPeak + spurDir * (0.1 + rand() * 0.06), 0.08, 0.92);
      const vSpur = vPeak + (0.22 + rand() * 0.2) * stepV * (i % 3 === 0 ? -1 : 1);
      pushFeature(
        uSpur,
        vSpur,
        0.65 + 0.3 * a.climbScore,
        0.15 + rand() * 0.04,
        (0.75 + rand() * 0.18) * stepV,
        angle + 0.4
      );
    } else if (a.tier === 'standard') {
      // Moderate rolling foothill scaled gently by climbScore.
      const uHill = clamp(u + sideSign * (0.07 + rand() * 0.05), 0.08, 0.92);
      const vHill = v + (rand() - 0.5) * 0.3 * stepV;
      const sx = 0.2 + rand() * 0.06;
      const sy = (1.1 + rand() * 0.3) * stepV;
      const amp = 0.2 + 0.55 * a.climbScore;
      pushFeature(uHill, vHill, amp, sx, sy, rand() * Math.PI);
    } else {
      // Breather valley: calm local basin that opens wide contour spacing around
      // breather steps without flattening neighboring ridge summits.
      const sx = 0.22 + rand() * 0.05;
      const sy = (0.85 + rand() * 0.18) * stepV;
      pushFeature(u, v, -(0.42 + 0.16 * (1 - a.climbScore)), sx, sy, rand() * Math.PI);
      valleys.push({
        u,
        v,
        sx: 0.2,
        sy: 0.65 * stepV,
        strength: 0.52,
        cullV: Math.max(0.2, 0.65 * stepV) * 3.0
      });
    }

    // Subtle secondary terrain in off-trail corners so the full canvas reads as
    // one continuous topographic sheet without competing with ridge density.
    if (i % 2 === 0) {
      const offU = u < 0.5 ? 0.78 + rand() * 0.16 : 0.06 + rand() * 0.16;
      const offV = v + (rand() - 0.5) * 0.7 * stepV;
      const isOffValley = i % 6 === 4;
      const offAmp = isOffValley ? -(0.34 + rand() * 0.18) : 0.36 + rand() * 0.24;
      pushFeature(
        offU,
        offV,
        offAmp,
        0.2 + rand() * 0.08,
        (1.25 + rand() * 0.45) * stepV,
        rand() * Math.PI
      );
    }
  }

  return { features, valleys };
}

function sampleElevation(
  u: number,
  v: number,
  vMax: number,
  features: readonly TerrainFeature[],
  valleys: readonly ValleyMask[]
): number {
  // Subtle undulating base sheet + very mild regional altitude trend.
  const z =
    0.09 * Math.sin(u * 2.5 + v * 0.85 + 0.4) +
    0.07 * Math.cos(u * 1.85 - v * 1.15 + 1.2) +
    0.16 * (v / Math.max(1, vMax));

  let relief = 0;
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    const dv = v - f.v;
    if (dv > f.cullV || dv < -f.cullV) continue;
    const du = u - f.u;
    const rx = (du * f.cos + dv * f.sin) / f.sx;
    const ry = (-du * f.sin + dv * f.cos) / f.sy;
    const dist2 = rx * rx + ry * ry;
    if (dist2 < 10) {
      relief += f.amp * Math.exp(-0.5 * dist2);
    }
  }

  // Softly flatten positive ridge skirts inside breather valleys so easy steps
  // visibly sit in open saddles with wider contour spacing.
  if (valleys.length > 0) {
    let flatten = 1;
    for (let i = 0; i < valleys.length; i++) {
      const mask = valleys[i];
      const dv = v - mask.v;
      if (dv > mask.cullV || dv < -mask.cullV) continue;
      const du = u - mask.u;
      const rx = du / mask.sx;
      const ry = dv / mask.sy;
      const dist2 = rx * rx + ry * ry;
      if (dist2 < 9) {
        flatten *= 1 - mask.strength * Math.exp(-0.5 * dist2);
      }
    }
    relief *= flatten;
  }

  return z + relief;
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
        headKey = seg.aKey;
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
 * Generates smooth organic topographic contour SVG paths for the given map dimensions,
 * optionally anchored directly to the 39 Koch trail waypoints.
 */
export function generateTopoContours(
  widthPx: number,
  heightPx: number,
  levelCount = 11,
  anchors?: readonly TopoTerrainAnchor[]
): TopoContourPath[] {
  const width = Math.max(240, Math.round(widthPx));
  const height = Math.max(300, Math.round(heightPx));

  const cell = width < 460 ? 16 : 20;
  const cols = Math.max(10, Math.ceil(width / cell));
  const rows = Math.max(14, Math.ceil(height / cell));
  const dx = width / cols;
  const dy = height / rows;

  const vMax = height / width;
  const { features, valleys } =
    anchors && anchors.length > 0
      ? buildAnchoredField(width, anchors)
      : buildFallbackFeatures(vMax);

  const stride = cols + 1;
  const field = new Float32Array((rows + 1) * stride);
  let minE = Infinity;
  let maxE = -Infinity;

  for (let r = 0; r <= rows; r++) {
    const v = (r * dy) / width;
    const rowOff = r * stride;
    for (let c = 0; c <= cols; c++) {
      const u = (c * dx) / width;
      const val = sampleElevation(u, v, vMax, features, valleys);
      field[rowOff + c] = val;
      if (val < minE) minE = val;
      if (val > maxE) maxE = val;
    }
  }

  const span = maxE - minE;
  if (span < 1e-4) return [];

  const paths: TopoContourPath[] = [];

  for (let l = 0; l < levelCount; l++) {
    const t = 0.1 + (l / Math.max(1, levelCount - 1)) * 0.82;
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
            case 0:
              return [`h:${c},${r}`, x0 + interp(tl, tr, level) * dx, y0];
            case 1:
              return [`v:${c + 1},${r}`, x1, y0 + interp(tr, br, level) * dy];
            case 2:
              return [`h:${c},${r + 1}`, x0 + interp(bl, br, level) * dx, y1];
            case 3:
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
