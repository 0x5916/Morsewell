/**
 * Deterministic, zero-dependency, SSR-safe Marching Squares topographic contour
 * generator for the Learn trail map.
 *
 * Synthesizes a continuous, domain-warped multi-scale elevation field spanning
 * edge-to-edge across the entire map sheet, anchored directly to the 39 Koch
 * lesson waypoints and their curriculum difficulty scores:
 * - Broad, elongated geological ridge flanks create dense sweeping contour bands
 *   through `'ridge'` climbs without isolated bullseye rings on single nodes.
 * - Wide valley saddles soften contour gradients across `'breather'` lessons.
 * - Edge-bleeding mountain shoulders ensure contours flow seamlessly into and
 *   out of all four canvas edges like a clipped cartographic map sheet.
 */

import type { KochTerrainTier } from './koch-terrain';
import type { SplineTerrainFeature } from './trail-geometry';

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
  const bandHeight = 0.55;
  const bandCount = Math.ceil((vMax + 0.6) / bandHeight);

  for (let b = -1; b <= bandCount; b++) {
    const baseV = b * bandHeight;
    for (let j = 0; j < 3; j++) {
      const isValley = j === 2;
      const u = -0.05 + ((j * 0.38 + rand() * 0.28) % 1.1);
      const v = baseV + rand() * bandHeight;
      const angle = rand() * Math.PI;
      const sx = 0.16 + rand() * 0.14;
      const sy = 0.11 + rand() * 0.11;
      const amp = isValley ? -(0.5 + rand() * 0.45) : 0.8 + rand() * 0.65;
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
  anchors: readonly TopoTerrainAnchor[],
  splineFeatures?: readonly SplineTerrainFeature[],
  routeSeed = 0
): { features: TerrainFeature[]; valleys: ValleyMask[] } {
  const rand = createRng((0x4d8c2a19 ^ Math.imul((routeSeed >>> 0) + 1, 0x9e3779b1)) >>> 0);
  const features: TerrainFeature[] = [];
  const valleys: ValleyMask[] = [];

  const ys = anchors.map((a) => a.y).sort((a, b) => a - b);
  const totalSpanY = ys.length >= 2 ? Math.max(400, ys[ys.length - 1] - ys[0]) : 3600;
  const medianDy = Math.max(70, totalSpanY / Math.max(1, anchors.length - 1));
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
    const flankDir = u < 0.5 ? -1 : 1;

    if (a.tier === 'ridge') {
      // Broad, tilted geological massif offset onto the uphill flank so the trail
      // climbs across sweeping parallel contour bands rather than sitting inside
      // a small isolated bullseye target.
      const uCrest = clamp(u + flankDir * (0.09 + rand() * 0.09), -0.06, 1.06);
      const vCrest = v + (rand() - 0.55) * 0.4 * stepV;
      const angle = (rand() - 0.5) * 1.2 + (flankDir > 0 ? 0.35 : -0.35);
      const sx = 0.21 + rand() * 0.07;
      const sy = (0.95 + rand() * 0.32) * stepV;
      const amp = 1.35 + 0.65 * a.climbScore;
      pushFeature(uCrest, vCrest, amp, sx, sy, angle);

      // Elongated ridge shoulder blending into adjacent terrain and edges.
      const uShoulder = clamp(uCrest + flankDir * (0.18 + rand() * 0.1), -0.15, 1.15);
      const vShoulder = vCrest + (i % 2 === 0 ? 0.45 : -0.45) * stepV;
      pushFeature(
        uShoulder,
        vShoulder,
        0.72 + 0.28 * a.climbScore,
        0.3 + rand() * 0.08,
        (1.3 + rand() * 0.35) * stepV,
        angle + 0.35
      );
    } else if (a.tier === 'standard') {
      // Broad gentle hillside slope scaled softly by climbScore, with slightly richer
      // cohesive foothill relief across Stages 1–2 (before the first ridge climb at L12)
      // so the first viewport above the fold carries balanced topographic texture.
      const isEarlyStage = i < 11;
      const uHill = clamp(u + (i % 2 === 0 ? -0.15 : 0.15), -0.1, 1.1);
      const vHill = v + (rand() - 0.5) * 0.45 * stepV;
      const sx = (isEarlyStage ? 0.24 : 0.27) + rand() * 0.09;
      const sy = ((isEarlyStage ? 1.15 : 1.3) + rand() * 0.36) * stepV;
      const amp = (isEarlyStage ? 0.66 : 0.38) + 0.45 * a.climbScore;
      pushFeature(uHill, vHill, amp, sx, sy, rand() * Math.PI);

      // Broad off-trail edge-bleeding foothills across Stages 1–2 so upper bands match
      // late-course cartographic depth while keeping breather valleys open.
      if (isEarlyStage && i % 2 === 1) {
        const edgeU = u < 0.5 ? 0.92 + rand() * 0.14 : -0.06 + rand() * 0.14;
        pushFeature(
          edgeU,
          v + (rand() - 0.5) * 0.6 * stepV,
          0.78 + rand() * 0.24,
          0.25 + rand() * 0.08,
          (1.25 + rand() * 0.35) * stepV,
          rand() * Math.PI
        );
      }
    } else {
      // Breather valley: wide open saddle that spreads contour bands apart gently.
      const sx = 0.28 + rand() * 0.07;
      const sy = (1.05 + rand() * 0.25) * stepV;
      pushFeature(u, v, -(0.52 + 0.2 * (1 - a.climbScore)), sx, sy, rand() * Math.PI);
      valleys.push({
        u,
        v,
        sx: 0.3,
        sy: 1.05 * stepV,
        strength: 0.74,
        cullV: Math.max(0.3, 1.05 * stepV) * 3.0
      });
    }

    // Continuous off-trail & edge-bleeding mountain flanks so contour bands flow
    // uninterrupted across both the left viewport edge and the right divider.
    if (i % 2 === 0) {
      const farU = u < 0.5 ? 0.86 + rand() * 0.22 : -0.08 + rand() * 0.22;
      const farV = v + (rand() - 0.5) * 0.8 * stepV;
      const isSaddle = i % 6 === 4;
      const earlyLift = i < 11 ? 0.24 : 0;
      const farAmp = isSaddle ? -(0.46 + rand() * 0.2) : 0.66 + earlyLift + rand() * 0.34;
      pushFeature(
        farU,
        farV,
        farAmp,
        0.25 + rand() * 0.11,
        (1.35 + rand() * 0.5) * stepV,
        rand() * Math.PI
      );
    }
  }

  // Align contours directly with unoccupied hill crests, valley dips, and outer
  // switchback spurs extracted from the free-flowing route spline so the trail
  // visibly wraps around real topographic hills and glides through open valleys.
  if (splineFeatures) {
    const breatherAnchors = anchors.filter((a) => a.tier === 'breather');
    for (let i = 0; i < splineFeatures.length; i++) {
      const sf = splineFeatures[i];
      const u = sf.x / width;
      const v = sf.y / width;
      const nearBreather = breatherAnchors.some(
        (b) => Math.hypot(b.x - sf.x, b.y - sf.y) < Math.max(130, width * 0.2)
      );
      if (sf.kind === 'crest' && !nearBreather) {
        pushFeature(
          clamp(u, 0.04, 0.96),
          v,
          0.74 * sf.strength,
          0.22 + rand() * 0.07,
          (0.95 + rand() * 0.3) * stepV,
          (rand() - 0.5) * 0.9
        );
      } else if (sf.kind === 'switchback' && !nearBreather) {
        pushFeature(
          clamp(u, 0.02, 0.98),
          v,
          0.64 * sf.strength,
          0.24 + rand() * 0.08,
          (1.0 + rand() * 0.3) * stepV,
          (rand() - 0.5) * 1.1
        );
      } else if (sf.kind === 'valley') {
        // Valley floor: gentle wide basin opening contours before an ascent
        pushFeature(
          clamp(u, 0.05, 0.95),
          v,
          -0.46 * sf.strength,
          0.26 + rand() * 0.06,
          (0.95 + rand() * 0.25) * stepV,
          rand() * Math.PI
        );
      }
    }
  }

  return { features, valleys };
}

function sampleElevation(
  u: number,
  v: number,
  features: readonly TerrainFeature[],
  valleys: readonly ValleyMask[],
  phaseOffset = 0
): number {
  // Smooth organic domain warping turns regular hills into flowing geological folds.
  const uw =
    u +
    0.075 * Math.sin(v * 2.3 + 0.6 + phaseOffset) +
    0.045 * Math.cos(u * 3.2 - v * 1.5 - phaseOffset * 0.7);
  const vw =
    v +
    0.055 * Math.cos(u * 2.8 + 0.9 - phaseOffset * 0.6) +
    0.036 * Math.sin(v * 2.6 + u * 1.9 + phaseOffset * 0.8);

  // Continuous multi-scale terrain bed spanning edge to edge with balanced elevation
  // range from Stage 1 through Stage 7 (no vertical tilt starving upper stages).
  const base =
    0.54 * Math.sin(uw * 3.4 + vw * 1.45 + 0.5 + phaseOffset) +
    0.42 * Math.cos(uw * 2.4 - vw * 1.75 + 1.1 - phaseOffset * 0.5) +
    0.24 * Math.sin(uw * 5.6 + vw * 2.5 - 0.7 + phaseOffset * 0.9) +
    0.16 * Math.cos(uw * 4.1 + vw * 3.1 + 2.0 - phaseOffset * 0.4);

  let relief = 0;
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    const dv = vw - f.v;
    if (dv > f.cullV || dv < -f.cullV) continue;
    const du = uw - f.u;
    const rx = (du * f.cos + dv * f.sin) / f.sx;
    const ry = (-du * f.sin + dv * f.cos) / f.sy;
    const dist2 = rx * rx + ry * ry;
    if (dist2 < 10) {
      relief += f.amp * Math.exp(-0.5 * dist2);
    }
  }

  // Gently soften local relief inside breather valleys so spacing opens up naturally.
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

  return base + relief;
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
 * Generates smooth edge-to-edge topographic contour SVG paths for the given map
 * dimensions, optionally anchored directly to the 39 Koch trail waypoints.
 */
export function generateTopoContours(
  widthPx: number,
  heightPx: number,
  levelCount = 22,
  anchors?: readonly TopoTerrainAnchor[],
  splineFeatures?: readonly SplineTerrainFeature[],
  routeSeed = 0
): TopoContourPath[] {
  const width = Math.max(240, Math.round(widthPx));
  const height = Math.max(300, Math.round(heightPx));

  const cell = width < 460 ? 16 : 22;
  const cols = Math.max(10, Math.ceil(width / cell));
  const rows = Math.max(14, Math.ceil(height / cell));
  const dx = width / cols;
  const dy = height / rows;

  const vMax = height / width;
  const normalizedSeed = routeSeed >>> 0;
  const phaseOffset =
    normalizedSeed === 0 ? 0 : ((normalizedSeed * 1.6180339887) % 1) * Math.PI * 2;
  const { features, valleys } =
    anchors && anchors.length > 0
      ? buildAnchoredField(width, anchors, splineFeatures, normalizedSeed)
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
      const val = sampleElevation(u, v, features, valleys, phaseOffset);
      field[rowOff + c] = val;
      if (val < minE) minE = val;
      if (val > maxE) maxE = val;
    }
  }

  const span = maxE - minE;
  if (span < 1e-4) return [];

  const paths: TopoContourPath[] = [];

  for (let l = 0; l < levelCount; l++) {
    const t = 0.08 + (l / Math.max(1, levelCount - 1)) * 0.85;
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
    const isIndex = l % 4 === 1;
    for (const chain of chains) {
      const d = smoothPolyline(chain.pts, chain.closed);
      if (d) paths.push({ d, level: l, isIndex });
    }
  }

  return paths;
}
