import ClipperLib from 'clipper-lib';
import {
  CLIPPER_SCALE,
  fromClipperPath,
  offsetShapesTree,
  ringPerimeterMm,
  toClipperPath,
} from './fontGeometry';
import {
  LIQUID_ACRYLIC_CONSTANTS,
  LedModuleSpec,
  LetterContourGroup,
  LetterPlacementResult,
  LetterShape2D,
  NOVA_1W_SPEC,
  PlacementSpacing,
  PlacedLed,
  Point2D,
  ProfileDepthMm,
  TapeRun,
  WireSegment,
} from './types';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function recommendProfileDepthMm(heightMm: number): ProfileDepthMm {
  if (heightMm <= 240) return 30;
  if (heightMm <= 420) return 40;
  if (heightMm <= 700) return 50;
  return 60;
}

/**
 * Exact module spacing calibrated to profile depth:
 * - profile = 40 mm -> gap = 27 mm (center pitch 54.5 mm)
 * - profile = 60 mm -> gap = 54 mm (center pitch 81.5 mm)
 */
export function computePlacementSpacing(depthMm: ProfileDepthMm): PlacementSpacing {
  const gapMm = Math.max(10, 27 + (depthMm - 40) * 1.35);
  const chainStepMm = NOVA_1W_SPEC.lengthMm + gapMm;
  const rowStepMm = NOVA_1W_SPEC.widthMm + gapMm;
  const singleRowMaxHalfWidthMm = NOVA_1W_SPEC.widthMm + gapMm * 0.45;

  return {
    gapMm,
    chainStepMm,
    rowStepMm,
    singleRowMaxHalfWidthMm,
  };
}

function pointInRing(pt: Point2D, ring: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;

    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInShape(pt: Point2D, shape: LetterShape2D): boolean {
  if (!pointInRing(pt, shape.outer)) return false;
  for (const hole of shape.holes) {
    if (pointInRing(pt, hole)) return false;
  }
  return true;
}

function isModuleInsideShapes(
  x: number,
  y: number,
  angleRad: number,
  shapes: LetterShape2D[],
  spec: LedModuleSpec,
  wallClearanceMm = 0.25
): boolean {
  const halfL = spec.lengthMm * 0.5 + wallClearanceMm;
  const halfW = spec.widthMm * 0.5 + wallClearanceMm;
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);

  const offsets: [number, number][] = [
    [0, 0],
    [halfL, halfW],
    [-halfL, halfW],
    [-halfL, -halfW],
    [halfL, -halfW],
    [halfL, 0],
    [-halfL, 0],
    [0, halfW],
    [0, -halfW],
    [halfL * 0.5, halfW],
    [-halfL * 0.5, halfW],
    [halfL * 0.5, -halfW],
    [-halfL * 0.5, -halfW],
  ];

  for (const shape of shapes) {
    let allInside = true;
    for (const [lx, ly] of offsets) {
      const wx = x + lx * c - ly * s;
      const wy = y + lx * s + ly * c;
      if (!pointInShape({ x: wx, y: wy }, shape)) {
        allInside = false;
        break;
      }
    }
    if (allInside) return true;
  }
  return false;
}

function obbOverlap(
  a: { x: number; y: number; angleRad: number; halfL: number; halfW: number },
  b: { x: number; y: number; angleRad: number; halfL: number; halfW: number }
): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const maxR = Math.hypot(a.halfL, a.halfW) + Math.hypot(b.halfL, b.halfW);
  if (dx * dx + dy * dy > maxR * maxR) return false;

  const ca = Math.cos(a.angleRad);
  const sa = Math.sin(a.angleRad);
  const cb = Math.cos(b.angleRad);
  const sb = Math.sin(b.angleRad);

  const axes: [number, number][] = [
    [ca, sa],
    [-sa, ca],
    [cb, sb],
    [-sb, cb],
  ];

  for (const [ax, ay] of axes) {
    const dist = Math.abs(dx * ax + dy * ay);
    const projA =
      a.halfL * Math.abs(ca * ax + sa * ay) +
      a.halfW * Math.abs(-sa * ax + ca * ay);
    const projB =
      b.halfL * Math.abs(cb * ax + sb * ay) +
      b.halfW * Math.abs(-sb * ax + cb * ay);
    if (dist >= projA + projB) return false;
  }
  return true;
}

function offsetShapeInward(shape: LetterShape2D, insetMm: number): Point2D[][] {
  const co = new ClipperLib.ClipperOffset(2.0, 0.25 * CLIPPER_SCALE);
  const paths: ClipperLib.Paths = [toClipperPath(shape.outer)];
  for (const hole of shape.holes) {
    paths.push(toClipperPath(hole));
  }
  co.AddPaths(
    paths,
    ClipperLib.JoinType.jtRound,
    ClipperLib.EndType.etClosedPolygon
  );
  const solution: ClipperLib.Paths = [];
  co.Execute(solution, -insetMm * CLIPPER_SCALE);

  const rings: Point2D[][] = [];
  for (const p of solution) {
    if (p.length >= 3) {
      rings.push(fromClipperPath(p));
    }
  }
  return rings;
}

function sampleRing(
  ring: Point2D[],
  stepMm: number
): { x: number; y: number; angleRad: number }[] {
  const perim = ringPerimeterMm(ring);
  if (perim < 1) return [];

  const count = Math.max(1, Math.round(perim / stepMm));
  const actualStep = perim / count;
  const samples: { x: number; y: number; angleRad: number }[] = [];

  let targetDist = actualStep * 0.5;
  let accum = 0;

  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 1e-4) continue;

    const angleRad = Math.atan2(b.y - a.y, b.x - a.x);

    while (accum + segLen >= targetDist && samples.length < count) {
      const t = (targetDist - accum) / segLen;
      samples.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        angleRad,
      });
      targetDist += actualStep;
    }
    accum += segLen;
  }

  return samples;
}

function polylineLengthMm(pts: Point2D[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return len;
}

function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const diff = q - v[k];
    d[q] = diff * diff + f[v[k]];
  }
}

function computeDistanceFieldMm(
  mask: Uint8Array,
  w: number,
  h: number,
  cellMm: number
): Float32Array {
  const INF = 1e12;
  const g = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) {
    g[i] = mask[i] ? INF : 0;
  }

  const maxDim = Math.max(w, h);
  const f = new Float64Array(maxDim);
  const d = new Float64Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float64Array(maxDim + 1);

  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = g[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) g[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) f[x] = g[row + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) g[row + x] = d[x];
  }

  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    out[i] = Math.sqrt(g[i]) * cellMm;
  }
  return out;
}

function zhangSuenThin(src: Uint8Array, w: number, h: number): Uint8Array {
  const img = new Uint8Array(src);
  const toClear = new Uint8Array(w * h);
  let changed = true;
  let iter = 0;

  while (changed && iter < 80) {
    changed = false;
    iter++;
    for (let step = 0; step < 2; step++) {
      toClear.fill(0);
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const idx = row + x;
          if (!img[idx]) continue;

          const p2 = img[(y - 1) * w + x];
          const p3 = img[(y - 1) * w + x + 1];
          const p4 = img[row + x + 1];
          const p5 = img[(y + 1) * w + x + 1];
          const p6 = img[(y + 1) * w + x];
          const p7 = img[(y + 1) * w + x - 1];
          const p8 = img[row + x - 1];
          const p9 = img[(y - 1) * w + x - 1];

          const neighbors = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (neighbors < 2 || neighbors > 6) continue;

          let transitions = 0;
          if (!p2 && p3) transitions++;
          if (!p3 && p4) transitions++;
          if (!p4 && p5) transitions++;
          if (!p5 && p6) transitions++;
          if (!p6 && p7) transitions++;
          if (!p7 && p8) transitions++;
          if (!p8 && p9) transitions++;
          if (!p9 && p2) transitions++;
          if (transitions !== 1) continue;

          if (step === 0) {
            if (p2 * p4 * p6 !== 0) continue;
            if (p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0) continue;
            if (p2 * p6 * p8 !== 0) continue;
          }

          toClear[idx] = 1;
          changed = true;
        }
      }
      for (let i = 0; i < w * h; i++) {
        if (toClear[i]) img[i] = 0;
      }
    }
  }
  return img;
}

function rasterizeShapes(
  shapes: LetterShape2D[],
  minX: number,
  minY: number,
  w: number,
  h: number,
  cellMm: number
): Uint8Array {
  const mask = new Uint8Array(w * h);
  const edges: { x0: number; y0: number; x1: number; y1: number }[] = [];

  const pushRing = (ring: Point2D[]) => {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      edges.push({ x0: a.x, y0: a.y, x1: b.x, y1: b.y });
    }
  };
  for (const s of shapes) {
    pushRing(s.outer);
    for (const hole of s.holes) pushRing(hole);
  }

  const xs: number[] = [];
  for (let py = 0; py < h; py++) {
    const wy = minY + (py + 0.5) * cellMm;
    xs.length = 0;
    for (const e of edges) {
      if ((e.y0 <= wy && e.y1 > wy) || (e.y1 <= wy && e.y0 > wy)) {
        const ix = e.x0 + ((wy - e.y0) * (e.x1 - e.x0)) / (e.y1 - e.y0);
        xs.push(ix);
      }
    }
    xs.sort((a, b) => a - b);
    const row = py * w;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xStart = Math.max(0, Math.ceil((xs[k] - minX) / cellMm - 0.5));
      const xEnd = Math.min(w - 1, Math.floor((xs[k + 1] - minX) / cellMm - 0.5));
      for (let px = xStart; px <= xEnd; px++) {
        mask[row + px] = 1;
      }
    }
  }
  return mask;
}

function smoothPolylinePreserveEnds(pts: Point2D[], passes = 2): Point2D[] {
  if (pts.length <= 2) return pts;
  let cur = pts;
  for (let p = 0; p < passes; p++) {
    const next: Point2D[] = [cur[0]];
    for (let i = 1; i < cur.length - 1; i++) {
      next.push({
        x: 0.25 * cur[i - 1].x + 0.5 * cur[i].x + 0.25 * cur[i + 1].x,
        y: 0.25 * cur[i - 1].y + 0.5 * cur[i].y + 0.25 * cur[i + 1].y,
      });
    }
    next.push(cur[cur.length - 1]);
    cur = next;
  }
  return cur;
}

/**
 * Extracts topological stroke branches from a 1-px skeleton by clustering
 * degree>=3 junction pixels and tracing every branch cleanly between junctions/endpoints.
 * Also traces closed loops (like 'О').
 */
function extractSkeletonBranches(
  skel: Uint8Array,
  distToWallMm: Float32Array,
  innerShapes: LetterShape2D[],
  w: number,
  h: number,
  minX: number,
  minY: number,
  cellMm: number
): Point2D[][] {
  const dirs: [number, number][] = [
    [-1, 0], [1, 0], [0, -1], [0, 1],
    [-1, -1], [1, -1], [-1, 1], [1, 1],
  ];

  const pxToWorld = (idx: number): Point2D => {
    const x = idx % w;
    const y = (idx - x) / w;
    return {
      x: minX + (x + 0.5) * cellMm,
      y: minY + (y + 0.5) * cellMm,
    };
  };

  const neighborsOf = (idx: number): number[] => {
    const x = idx % w;
    const y = (idx - x) / w;
    const res: number[] = [];
    for (const [dx, dy] of dirs) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
        const nIdx = ny * w + nx;
        if (skel[nIdx]) res.push(nIdx);
      }
    }
    return res;
  };

  const degree = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (skel[i]) degree[i] = neighborsOf(i).length;
  }

  // Group connected junction pixels (deg >= 3) into single junction centroids
  const junctionIdOf = new Int32Array(w * h).fill(-1);
  const junctionCentroids: Point2D[] = [];
  const junctionMaxDist: number[] = [];

  for (let i = 0; i < w * h; i++) {
    if (!skel[i] || degree[i] < 3 || junctionIdOf[i] !== -1) continue;
    const jId = junctionCentroids.length;
    const queue = [i];
    junctionIdOf[i] = jId;
    let sumX = 0;
    let sumY = 0;
    let cnt = 0;
    let maxD = 0;

    while (queue.length > 0) {
      const cur = queue.pop()!;
      const pt = pxToWorld(cur);
      sumX += pt.x;
      sumY += pt.y;
      cnt++;
      if (distToWallMm[cur] > maxD) maxD = distToWallMm[cur];

      for (const nb of neighborsOf(cur)) {
        if (degree[nb] >= 3 && junctionIdOf[nb] === -1) {
          junctionIdOf[nb] = jId;
          queue.push(nb);
        }
      }
    }

    junctionCentroids.push({ x: sumX / cnt, y: sumY / cnt });
    junctionMaxDist.push(maxD);
  }

  const visitedChain = new Uint8Array(w * h);
  interface RawBranch {
    pts: Point2D[];
    startJ: number;
    endJ: number;
    junctionDist: number;
  }
  const rawBranches: RawBranch[] = [];

  // Trace branches leaving every junction
  for (let i = 0; i < w * h; i++) {
    const jId = junctionIdOf[i];
    if (jId === -1) continue;

    for (const nb of neighborsOf(i)) {
      if (junctionIdOf[nb] !== -1 || visitedChain[nb]) continue;
      const pts: Point2D[] = [junctionCentroids[jId]];
      let prev = i;
      let cur = nb;
      let endJId = -1;

      while (true) {
        visitedChain[cur] = 1;
        pts.push(pxToWorld(cur));

        const nbs = neighborsOf(cur);
        let hitJ = -1;
        for (const cand of nbs) {
          if (cand !== prev && junctionIdOf[cand] !== -1) {
            hitJ = junctionIdOf[cand];
            break;
          }
        }
        if (hitJ !== -1 && (hitJ !== jId || pts.length > 4)) {
          endJId = hitJ;
          pts.push(junctionCentroids[hitJ]);
          break;
        }

        let next = -1;
        for (const cand of nbs) {
          if (cand !== prev && !visitedChain[cand] && junctionIdOf[cand] === -1) {
            next = cand;
            break;
          }
        }
        if (next === -1) break;
        prev = cur;
        cur = next;
      }

      const len = polylineLengthMm(pts);
      const isSpur = endJId === -1 && len < Math.max(5, cellMm * 2.5);
      if (!isSpur && len >= 5) {
        rawBranches.push({
          pts: smoothPolylinePreserveEnds(pts, 2),
          startJ: jId,
          endJ: endJId,
          junctionDist: junctionMaxDist[jId],
        });
      }
    }
  }

  // Merge collinear branches passing straight through a junction (e.g. vertical bar of 'Ф', legs of 'А')
  const dirLeaving = (pts: Point2D[], fromStart: boolean): Point2D => {
    const idx0 = fromStart ? 0 : pts.length - 1;
    const idx1 = fromStart
      ? Math.min(pts.length - 1, 4)
      : Math.max(0, pts.length - 1 - 4);
    const dx = pts[idx1].x - pts[idx0].x;
    const dy = pts[idx1].y - pts[idx0].y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len };
  };

  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    for (let j = 0; j < junctionCentroids.length; j++) {
      const incident: { bIdx: number; atStart: boolean; dir: Point2D }[] = [];
      for (let bIdx = 0; bIdx < rawBranches.length; bIdx++) {
        const b = rawBranches[bIdx];
        if (b.pts.length < 2) continue;
        if (b.startJ === j) {
          incident.push({ bIdx, atStart: true, dir: dirLeaving(b.pts, true) });
        }
        if (b.endJ === j && b.startJ !== b.endJ) {
          incident.push({ bIdx, atStart: false, dir: dirLeaving(b.pts, false) });
        }
      }
      if (incident.length < 2) continue;

      let bestDot = -0.72; // Must be >= ~136 degrees to merge across junction
      let bestPair: [typeof incident[0], typeof incident[0]] | null = null;
      for (let a = 0; a < incident.length; a++) {
        for (let b = a + 1; b < incident.length; b++) {
          if (incident[a].bIdx === incident[b].bIdx) continue;
          const dot =
            incident[a].dir.x * incident[b].dir.x +
            incident[a].dir.y * incident[b].dir.y;
          if (dot < bestDot) {
            bestDot = dot;
            bestPair = [incident[a], incident[b]];
          }
        }
      }

      if (bestPair) {
        const [incA, incB] = bestPair;
        const brA = rawBranches[incA.bIdx];
        const brB = rawBranches[incB.bIdx];
        // Orient brA to end at j, and brB to start at j
        const ptsA = incA.atStart ? [...brA.pts].reverse() : [...brA.pts];
        const newStartJ = incA.atStart ? brA.endJ : brA.startJ;
        const ptsB = incB.atStart ? [...brB.pts] : [...brB.pts].reverse();
        const newEndJ = incB.atStart ? brB.endJ : brB.startJ;

        const combined = smoothPolylinePreserveEnds(
          [...ptsA, ...ptsB.slice(1)],
          1
        );
        const keepIdx = Math.min(incA.bIdx, incB.bIdx);
        const dropIdx = Math.max(incA.bIdx, incB.bIdx);
        rawBranches[keepIdx] = {
          pts: combined,
          startJ: newStartJ,
          endJ: newEndJ,
          junctionDist: Math.max(brA.junctionDist, brB.junctionDist),
        };
        rawBranches.splice(dropIdx, 1);
        mergedAny = true;
        break;
      }
    }
  }

  // Extend true degree-1 endpoints forward along their tangent until reaching the inner wall
  const extendEnd = (pts: Point2D[], atStart: boolean, shapes: LetterShape2D[]): Point2D[] => {
    if (pts.length < 2) return pts;
    const p0 = atStart ? pts[0] : pts[pts.length - 1];
    const refIdx = atStart
      ? Math.min(pts.length - 1, 5)
      : Math.max(0, pts.length - 1 - 5);
    const pRef = pts[refIdx];
    const dx = p0.x - pRef.x;
    const dy = p0.y - pRef.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) return pts;
    const ux = dx / len;
    const uy = dy / len;

    const extra: Point2D[] = [];
    for (let step = 2.0; step <= 60; step += 2.0) {
      const cand = { x: p0.x + ux * step, y: p0.y + uy * step };
      let inside = false;
      for (const s of shapes) {
        if (pointInShape(cand, s)) {
          inside = true;
          break;
        }
      }
      if (!inside) break;
      extra.push(cand);
    }
    if (extra.length === 0) return pts;
    return atStart ? [...extra.reverse(), ...pts] : [...pts, ...extra];
  };

  const branches: Point2D[][] = [];
  for (const b of rawBranches) {
    let pts = b.pts;
    if (b.startJ === -1) pts = extendEnd(pts, true, innerShapes);
    if (b.endJ === -1) pts = extendEnd(pts, false, innerShapes);
    branches.push(pts);
  }

  // Trace disconnected components (endpoints or pure closed loops like 'О')
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < w * h; i++) {
      if (!skel[i] || junctionIdOf[i] !== -1 || visitedChain[i]) continue;
      if (pass === 0 && degree[i] !== 1) continue;

      const pts: Point2D[] = [];
      let prev = -1;
      let cur = i;
      while (true) {
        visitedChain[cur] = 1;
        pts.push(pxToWorld(cur));
        let next = -1;
        for (const cand of neighborsOf(cur)) {
          if (cand !== prev && !visitedChain[cand] && junctionIdOf[cand] === -1) {
            next = cand;
            break;
          }
        }
        if (next === -1) break;
        prev = cur;
        cur = next;
      }

      if (pass === 1 && pts.length >= 6) {
        const first = pts[0];
        const last = pts[pts.length - 1];
        if (Math.hypot(first.x - last.x, first.y - last.y) <= cellMm * 2.2) {
          pts.push({ ...first });
        }
      }

      if (polylineLengthMm(pts) >= 8) {
        branches.push(smoothPolylinePreserveEnds(pts, 2));
      }
    }
  }

  return branches;
}

interface PolySample {
  x: number;
  y: number;
  angleRad: number;
  s: number;
}

function densifyPolyline(pts: Point2D[], stepMm = 2.0): PolySample[] {
  const out: PolySample[] = [];
  if (pts.length < 2) return out;
  let accumS = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 1e-4) continue;

    // Average local angle slightly for smooth tangent
    const angleRad = Math.atan2(b.y - a.y, b.x - a.x);
    const steps = Math.max(1, Math.ceil(segLen / stepMm));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      out.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        angleRad,
        s: accumS + segLen * t,
      });
    }
    accumS += segLen;
  }
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  out.push({
    x: last.x,
    y: last.y,
    angleRad: Math.atan2(last.y - prev.y, last.x - prev.x),
    s: accumS,
  });
  return out;
}

function processSingleLetter(
  letter: LetterContourGroup,
  spacing: PlacementSpacing,
  depthMm: ProfileDepthMm,
  heightMm: number,
  forceTapeMode = false,
  allowHybridTape = false
): {
  leds: PlacedLed[];
  tapeRuns: TapeRun[];
  tapeLengthMm: number;
  tooThinRegions: LetterShape2D[];
  minStrokeWidthMm: number | null;
} {
  const shapes = letter.innerShapes;
  if (shapes.length === 0) {
    return {
      leds: [],
      tapeRuns: [],
      tapeLengthMm: 0,
      tooThinRegions: [...letter.shapes],
      minStrokeWidthMm: Math.max(2, letter.bounds.maxX - letter.bounds.minX),
    };
  }

  const pad = 4;
  const spanX = letter.bounds.maxX - letter.bounds.minX + pad * 2;
  const spanY = letter.bounds.maxY - letter.bounds.minY + pad * 2;
  const cellMm = clamp(Math.max(spanX, spanY) / 180, 1.5, 2.2);

  const minX = letter.bounds.minX - pad;
  const minY = letter.bounds.minY - pad;
  const w = Math.max(8, Math.ceil(spanX / cellMm));
  const h = Math.max(8, Math.ceil(spanY / cellMm));

  const inside = rasterizeShapes(shapes, minX, minY, w, h, cellMm);
  const distToWallMm = computeDistanceFieldMm(inside, w, h, cellMm);
  const fullSkel = zhangSuenThin(inside, w, h);

  // --- Check strokes narrower than required width ---
  // LED tape is used when profile == 30 mm AND (height <= 150 mm OR forceTapeMode).
  // In vector mode (allowHybridTape), narrow strokes (13.2..17.4 mm) automatically fall back to 12 mm tape,
  // so minimum allowed stroke width is always 13.2 mm.
  const isTapeOnlyProfile = forceTapeMode || (depthMm === 30 && heightMm <= 150);
  const reqOuterMinMm =
    isTapeOnlyProfile || allowHybridTape
      ? LIQUID_ACRYLIC_CONSTANTS.minElementWidthMm
      : NOVA_1W_SPEC.widthMm + LIQUID_ACRYLIC_CONSTANTS.profileWallMm * 2;
  const reqInnerHalfMm = reqOuterMinMm * 0.5 - LIQUID_ACRYLIC_CONSTANTS.profileWallMm - 0.1;

  const core = offsetShapesTree(shapes, -reqInnerHalfMm, ClipperLib.JoinType.jtRound);
  const covered = offsetShapesTree(core, reqInnerHalfMm + 0.35, ClipperLib.JoinType.jtRound);

  const clipper = new ClipperLib.Clipper();
  for (const s of shapes) {
    clipper.AddPath(toClipperPath(s.outer), ClipperLib.PolyType.ptSubject, true);
    for (const hole of s.holes) {
      clipper.AddPath(toClipperPath(hole), ClipperLib.PolyType.ptSubject, true);
    }
  }
  for (const s of covered) {
    clipper.AddPath(toClipperPath(s.outer), ClipperLib.PolyType.ptClip, true);
    for (const hole of s.holes) {
      clipper.AddPath(toClipperPath(hole), ClipperLib.PolyType.ptClip, true);
    }
  }

  const diffPaths: ClipperLib.Paths = [];
  clipper.Execute(
    ClipperLib.ClipType.ctDifference,
    diffPaths,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );

  const tooThinRegions: LetterShape2D[] = [];
  let minStrokeWidthMm: number | null = null;

  for (const path of diffPaths) {
    if (path.length < 3) continue;
    const ring = fromClipperPath(path);
    let rMinX = Infinity;
    let rMinY = Infinity;
    let rMaxX = -Infinity;
    let rMaxY = -Infinity;
    for (const p of ring) {
      if (p.x < rMinX) rMinX = p.x;
      if (p.y < rMinY) rMinY = p.y;
      if (p.x > rMaxX) rMaxX = p.x;
      if (p.y > rMaxY) rMaxY = p.y;
    }
    const diag = Math.hypot(rMaxX - rMinX, rMaxY - rMinY);
    if (diag < 13) continue;

    let localSkelCount = 0;
    let localMinWidth = Infinity;
    for (let py = 1; py < h - 1; py++) {
      const wy = minY + (py + 0.5) * cellMm;
      if (wy < rMinY || wy > rMaxY) continue;
      for (let px = 1; px < w - 1; px++) {
        const idx = py * w + px;
        if (!fullSkel[idx]) continue;
        const wx = minX + (px + 0.5) * cellMm;
        if (wx < rMinX || wx > rMaxX) continue;
        if (pointInRing({ x: wx, y: wy }, ring)) {
          localSkelCount++;
          const fullW = distToWallMm[idx] * 2 + LIQUID_ACRYLIC_CONSTANTS.profileWallMm * 2;
          if (fullW < localMinWidth) localMinWidth = fullW;
        }
      }
    }

    if (localSkelCount >= 3 && localMinWidth < reqOuterMinMm - 0.15) {
      tooThinRegions.push({ outer: ring, holes: [] });
      if (minStrokeWidthMm === null || localMinWidth < minStrokeWidthMm) {
        minStrokeWidthMm = localMinWidth;
      }
    }
  }

  // --- CASE 1: 30 mm Profile -> ONLY 12 mm LED Tape centered on every stroke branch ---
  if (isTapeOnlyProfile) {
    const tapeSkelMask = new Uint8Array(w * h);
    let skelPixels = 0;
    for (let i = 0; i < w * h; i++) {
      if (fullSkel[i] && distToWallMm[i] >= 5.6) {
        tapeSkelMask[i] = 1;
        skelPixels++;
      }
    }

    const tapeRuns: TapeRun[] = [];
    let tapeLengthMm = 0;
    if (skelPixels >= 3) {
      const branches = extractSkeletonBranches(
        tapeSkelMask,
        distToWallMm,
        shapes,
        w,
        h,
        minX,
        minY,
        cellMm
      );
      for (const pts of branches) {
        // Trim ~5.5 mm from extended wall tips so 12 mm tape keeps safe clearance at flat ends
        const dense = densifyPolyline(pts, 2.0);
        if (dense.length >= 2) {
          const totalLen = dense[dense.length - 1].s;
          const trimmed = dense
            .filter((p) => p.s >= 5.0 && p.s <= totalLen - 5.0)
            .map((p) => ({ x: p.x, y: p.y }));
          const usePts = trimmed.length >= 2 ? trimmed : pts;
          const len = polylineLengthMm(usePts);
          if (len >= 6) {
            tapeRuns.push({ points: usePts, lengthMm: len, letterIndex: letter.index });
            tapeLengthMm += len;
          }
        }
      }
    }

    return {
      leds: [],
      tapeRuns,
      tapeLengthMm,
      tooThinRegions,
      minStrokeWidthMm,
    };
  }

  // --- CASE 2: 40 / 50 / 60 mm Profile -> ONLY Nova 1W Modules (NO LED Tape) ---
  interface BoxEntry {
    x: number;
    y: number;
    angleRad: number;
    halfL: number;
    halfW: number;
    led: PlacedLed;
  }

  const entries: BoxEntry[] = [];
  // Conditional diameter D = NOVA_1W length (27.5 mm) + gap (13.5 / 27 / 40.5 / 54 mm)
  const diameterD = spacing.chainStepMm;
  // Minimum distance allowed at junctions / cross-branch dark spots so stubs & waists stay lit
  const crossMinDist = Math.max(NOVA_1W_SPEC.lengthMm + 5, diameterD * 0.65);
  const physHalfL = NOVA_1W_SPEC.lengthMm * 0.5 + 1.0;
  const physHalfW = NOVA_1W_SPEC.widthMm * 0.5 + 1.0;

  const tryPlace = (
    x: number,
    y: number,
    baseAngle: number,
    strictTangentOnly = false,
    minDistOverride?: number
  ): boolean => {
    const reqDist = minDistOverride ?? crossMinDist;
    for (const ex of entries) {
      if (Math.hypot(ex.x - x, ex.y - y) < reqDist) {
        return false;
      }
    }

    const candidates = strictTangentOnly
      ? [baseAngle, baseAngle + Math.PI * 0.5]
      : [
          baseAngle,
          baseAngle + Math.PI * 0.5,
          baseAngle + Math.PI * 0.25,
          baseAngle - Math.PI * 0.25,
        ];

    for (const ang of candidates) {
      if (!isModuleInsideShapes(x, y, ang, shapes, NOVA_1W_SPEC, 0.25)) continue;
      const cand = { x, y, angleRad: ang, halfL: physHalfL, halfW: physHalfW };
      let hits = false;
      for (const ex of entries) {
        if (obbOverlap(cand, ex)) {
          hits = true;
          break;
        }
      }
      if (!hits) {
        entries.push({
          ...cand,
          led: { x, y, angleRad: ang, letterIndex: letter.index },
        });
        return true;
      }
    }
    return false;
  };

  // Wall inset & averaged multi-row spacing: divide sustained stroke width W evenly
  // into (N + 1) equal intervals d = W / (N + 1) so walls and all rows look balanced.
  const targetRowPitch = clamp(
    NOVA_1W_SPEC.widthMm + spacing.gapMm * 0.65,
    25,
    48
  );
  const minSafeRowStep = NOVA_1W_SPEC.widthMm + 7; // >= 23 mm center-to-center across rows
  // Require sustained stroke width >= ~74 mm (and scaled to profile) before splitting into 2+ rows
  const minTwoRowHalfWidth = Math.max(36, targetRowPitch * 0.88);

  const wideCoreRaw = offsetShapesTree(shapes, -minTwoRowHalfWidth, ClipperLib.JoinType.jtRound);
  const wideCore = wideCoreRaw.filter((s) => {
    let minX2 = Infinity;
    let minY2 = Infinity;
    let maxX2 = -Infinity;
    let maxY2 = -Infinity;
    for (const p of s.outer) {
      if (p.x < minX2) minX2 = p.x;
      if (p.y < minY2) minY2 = p.y;
      if (p.x > maxX2) maxX2 = p.x;
      if (p.y > maxY2) maxY2 = p.y;
    }
    return Math.hypot(maxX2 - minX2, maxY2 - minY2) >= 75;
  });
  let wideShapes =
    wideCore.length > 0
      ? offsetShapesTree(wideCore, minTwoRowHalfWidth, ClipperLib.JoinType.jtRound)
      : [];

  // Measure typical stroke width inside wideShapes using skeleton distance field
  let avgRowSpacingD = targetRowPitch;
  let numRowsN = 2;
  if (wideShapes.length > 0) {
    const wideMask = rasterizeShapes(wideShapes, minX, minY, w, h, cellMm);
    const halfWidths: number[] = [];
    for (let i = 0; i < w * h; i++) {
      if (fullSkel[i] && wideMask[i] && distToWallMm[i] >= minTwoRowHalfWidth * 0.9) {
        halfWidths.push(distToWallMm[i]);
      }
    }
    if (halfWidths.length > 0) {
      halfWidths.sort((a, b) => a - b);
      const repHalfW = halfWidths[Math.floor(halfWidths.length * 0.45)];
      const strokeWidthW = repHalfW * 2;
      if (strokeWidthW < Math.max(minSafeRowStep * 3, minTwoRowHalfWidth * 2)) {
        wideShapes = [];
      } else {
        let n = Math.max(2, Math.round(strokeWidthW / targetRowPitch) - 1);
        while (n > 2 && strokeWidthW / (n + 1) < minSafeRowStep) {
          n--;
        }
        numRowsN = n;
        avgRowSpacingD = strokeWidthW / (numRowsN + 1);
      }
    } else {
      wideShapes = [];
    }
  }

  // Cross-row lateral clearance allows parallel rows at distance avgRowSpacingD without fighting each other
  const parallelRowMinDist = Math.min(avgRowSpacingD * 0.82, diameterD * 0.68);
  const ringPairs = Math.floor(numRowsN / 2);

  for (const wShape of wideShapes) {
    for (let k = 1; k <= ringPairs; k++) {
      const inset = k * avgRowSpacingD;
      const rings = offsetShapeInward(wShape, inset);
      if (rings.length === 0) break;
      for (const ring of rings) {
        for (const pt of sampleRing(ring, diameterD)) {
          tryPlace(pt.x, pt.y, pt.angleRad, true, parallelRowMinDist);
        }
      }
    }
  }

  // B2: Single-row strokes, crossbars, and odd-N centerlines along merged skeleton branches
  const skelBranches = extractSkeletonBranches(
    fullSkel,
    distToWallMm,
    shapes,
    w,
    h,
    minX,
    minY,
    cellMm
  ).sort((a, b) => polylineLengthMm(b) - polylineLengthMm(a));

  const allCenterlineSamples: PolySample[] = [];
  const wideMaskForCenter =
    wideShapes.length > 0
      ? rasterizeShapes(wideShapes, minX, minY, w, h, cellMm)
      : null;
  const radiusR = diameterD * 0.5;
  const branchMinDist = Math.max(crossMinDist, diameterD * 0.72);

  const localBranchMinDist = (x: number, y: number): number => {
    if (wideMaskForCenter) {
      const gx = Math.floor((x - minX) / cellMm);
      const gy = Math.floor((y - minY) / cellMm);
      if (gx >= 0 && gx < w && gy >= 0 && gy < h && wideMaskForCenter[gy * w + gx]) {
        return numRowsN % 2 === 1
          ? parallelRowMinDist
          : Math.max(parallelRowMinDist, avgRowSpacingD * 0.95);
      }
    }
    return branchMinDist;
  };

  for (const branch of skelBranches) {
    const samples = densifyPolyline(branch, 1.5);
    if (samples.length === 0) continue;
    allCenterlineSamples.push(...samples);

    const validRuns: PolySample[][] = [];
    let currentRun: PolySample[] = [];

    for (const sp of samples) {
      const reqDist = localBranchMinDist(sp.x, sp.y);
      let tooClose = false;
      for (const ex of entries) {
        if (Math.hypot(ex.x - sp.x, ex.y - sp.y) < reqDist) {
          tooClose = true;
          break;
        }
      }
      const fitsInside =
        !tooClose &&
        isModuleInsideShapes(sp.x, sp.y, sp.angleRad, shapes, NOVA_1W_SPEC, 0.25);

      if (fitsInside) {
        currentRun.push(sp);
      } else if (currentRun.length > 0) {
        validRuns.push(currentRun);
        currentRun = [];
      }
    }
    if (currentRun.length > 0) validRuns.push(currentRun);

    for (const run of validRuns) {
      const sStart = run[0].s;
      const sEnd = run[run.length - 1].s;
      const span = sEnd - sStart;
      const midSample = run[Math.floor(run.length / 2)];
      const reqDist = localBranchMinDist(midSample.x, midSample.y);

      if (span < diameterD * 0.72) {
        let nearest = Infinity;
        for (const ex of entries) {
          const d = Math.hypot(ex.x - midSample.x, ex.y - midSample.y);
          if (d < nearest) nearest = d;
        }
        // If uncovered span/distance exceeds 50% of radius R, add 1 centered module
        if (nearest >= reqDist && (span >= radiusR * 0.5 || nearest >= radiusR * 1.45)) {
          tryPlace(midSample.x, midSample.y, midSample.angleRad, true, reqDist);
        }
        continue;
      }

      // 50%-of-radius rule:
      // If leftover remainder > 0.5 * R, add 1 extra LED and redistribute all evenly;
      // if <= 0.5 * R, redistribute without adding an extra LED.
      const baseIntervals = Math.floor(span / diameterD);
      const remainder = span - baseIntervals * diameterD;
      const intervals =
        remainder > radiusR * 0.5
          ? baseIntervals + 1
          : Math.max(1, baseIntervals);
      const count = intervals + 1;

      for (let i = 0; i < count; i++) {
        const targetS = sStart + (i / (count - 1)) * span;
        let bestSample = run[0];
        let bestDiff = Infinity;
        for (const sp of run) {
          const diff = Math.abs(sp.s - targetS);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestSample = sp;
          }
        }
        const ptReq = localBranchMinDist(bestSample.x, bestSample.y);
        tryPlace(bestSample.x, bestSample.y, bestSample.angleRad, true, ptReq);
      }
    }
  }

  // B2.5: Dark-spot recovery (triggers wherever distance exceeds R + 50%*R = 1.5 * R)
  // Evaluates both centerline samples AND centered interior pockets (e.g. 'А' top apex, 'К' top, 'Ф' stubs)
  const pocketCandidates: { x: number; y: number; angleRad: number; wallDist: number }[] =
    allCenterlineSamples.map((sp) => ({
      x: sp.x,
      y: sp.y,
      angleRad: sp.angleRad,
      wallDist: 100,
    }));

  if (wideShapes.length === 0) {
    const stepPocket = Math.max(4, cellMm * 2);
    for (let py = 0; py < h; py++) {
      const wy = minY + (py + 0.5) * cellMm;
      if (Math.abs((wy - letter.bounds.minY) % stepPocket) > cellMm) continue;
      for (let px = 0; px < w; px++) {
        const idx = py * w + px;
        if (!inside[idx] || distToWallMm[idx] < 8.2) continue;
        const wx = minX + (px + 0.5) * cellMm;
        if (Math.abs((wx - letter.bounds.minX) % stepPocket) > cellMm) continue;
        pocketCandidates.push({
          x: wx,
          y: wy,
          angleRad: 0,
          wallDist: distToWallMm[idx],
        });
      }
    }
  }

  const darkTriggerDist =
    wideShapes.length > 0
      ? Math.max(parallelRowMinDist, Math.min(radiusR * 1.48, avgRowSpacingD * 1.15))
      : Math.max(crossMinDist, radiusR * 1.48);

  for (let iter = 0; iter < 50; iter++) {
    let bestCand: typeof pocketCandidates[0] | null = null;
    let bestScore = -Infinity;

    for (const sp of pocketCandidates) {
      let nearest = Infinity;
      for (const ex of entries) {
        const d = Math.hypot(ex.x - sp.x, ex.y - sp.y);
        if (d < nearest) nearest = d;
      }
      if (nearest > darkTriggerDist) {
        const fitTan = isModuleInsideShapes(sp.x, sp.y, sp.angleRad, shapes, NOVA_1W_SPEC, 0.25);
        const fitPerp = isModuleInsideShapes(sp.x, sp.y, sp.angleRad + Math.PI * 0.5, shapes, NOVA_1W_SPEC, 0.25);
        if (fitTan || fitPerp) {
          const ang = fitTan ? sp.angleRad : sp.angleRad + Math.PI * 0.5;
          const cand = { x: sp.x, y: sp.y, angleRad: ang, halfL: physHalfL, halfW: physHalfW };
          let hits = false;
          for (const ex of entries) {
            if (obbOverlap(cand, ex)) {
              hits = true;
              break;
            }
          }
          if (!hits) {
            // Prefer farthest unlit spots that are well-centered away from walls
            const score = nearest + Math.min(sp.wallDist, 25) * 0.35;
            if (score > bestScore) {
              bestScore = score;
              bestCand = sp;
            }
          }
        }
      }
    }

    if (!bestCand) break;
    const req = localBranchMinDist(bestCand.x, bestCand.y);
    if (!tryPlace(bestCand.x, bestCand.y, bestCand.angleRad, true, req)) {
      break;
    }
  }

  // B3: Wide interior pocket fill ONLY inside wideShapes (respecting averaged row spacing)
  if (wideShapes.length > 0) {
    const gridStep = Math.max(12, Math.min(20, avgRowSpacingD * 0.5));
    const darkThreshold = Math.max(parallelRowMinDist, avgRowSpacingD * 1.18, diameterD * 0.78);
    for (let py = 0; py < h; py++) {
      const wy = minY + (py + 0.5) * cellMm;
      if (Math.abs((wy - letter.bounds.minY) % gridStep) > cellMm) continue;
      for (let px = 0; px < w; px++) {
        const idx = py * w + px;
        if (!inside[idx] || distToWallMm[idx] < avgRowSpacingD * 0.85) continue;
        const wx = minX + (px + 0.5) * cellMm;
        if (Math.abs((wx - letter.bounds.minX) % gridStep) > cellMm) continue;

        let nearest = Infinity;
        for (const ex of entries) {
          const d = Math.hypot(ex.x - wx, ex.y - wy);
          if (d < nearest) nearest = d;
        }
        if (nearest >= darkThreshold) {
          tryPlace(wx, wy, 0, false, parallelRowMinDist);
        }
      }
    }
  }

  // --- B4 (Vector hybrid mode): Auto-place 12 mm LED tape in narrow elements/strokes (13.2..17.4 mm)
  //     where 16 mm Nova 1W modules could not fit ---
  const tapeRuns: TapeRun[] = [];
  let tapeLengthMm = 0;

  if (allowHybridTape) {
    const moduleZone = offsetShapesTree(shapes, -8.5, ClipperLib.JoinType.jtRound);
    const moduleCovered = offsetShapesTree(moduleZone, 9.2, ClipperLib.JoinType.jtRound);
    const inModuleZone =
      moduleCovered.length > 0
        ? rasterizeShapes(moduleCovered, minX, minY, w, h, cellMm)
        : new Uint8Array(w * h);

    const tapeMask = new Uint8Array(w * h);
    let tapePixelCount = 0;
    const ledClearRadiusMm = 18;

    for (let py = 0; py < h; py++) {
      const wy = minY + (py + 0.5) * cellMm;
      for (let px = 0; px < w; px++) {
        const idx = py * w + px;
        if (!inside[idx] || !fullSkel[idx]) continue;
        if (inModuleZone[idx] || distToWallMm[idx] < 5.6) continue;

        const wx = minX + (px + 0.5) * cellMm;
        let nearModule = false;
        for (const ex of entries) {
          if (Math.hypot(ex.led.x - wx, ex.led.y - wy) < ledClearRadiusMm) {
            nearModule = true;
            break;
          }
        }
        if (!nearModule) {
          tapeMask[idx] = 1;
          tapePixelCount++;
        }
      }
    }

    if (tapePixelCount >= 3) {
      const branches = extractSkeletonBranches(
        tapeMask,
        distToWallMm,
        shapes,
        w,
        h,
        minX,
        minY,
        cellMm
      );
      for (const pts of branches) {
        const dense = densifyPolyline(pts, 2.0);
        if (dense.length >= 2) {
          const totalLen = dense[dense.length - 1].s;
          const trimmed = dense
            .filter((p) => {
              if (p.s < 5.0 || p.s > totalLen - 5.0) return false;
              for (const ex of entries) {
                if (Math.hypot(ex.led.x - p.x, ex.led.y - p.y) < 16) return false;
              }
              return true;
            })
            .map((p) => ({ x: p.x, y: p.y }));
          const usePts = trimmed.length >= 2 ? trimmed : pts;
          const len = polylineLengthMm(usePts);
          if (len >= 8) {
            tapeRuns.push({ points: usePts, lengthMm: len, letterIndex: letter.index });
            tapeLengthMm += len;
          }
        }
      }
    }
  }

  return {
    leds: entries.map((e) => e.led),
    tapeRuns,
    tapeLengthMm,
    tooThinRegions,
    minStrokeWidthMm,
  };
}

function isSegmentInsideAnyShape(
  a: Point2D,
  b: Point2D,
  shapes: LetterShape2D[]
): boolean {
  const checks = [0.15, 0.3, 0.45, 0.5, 0.55, 0.7, 0.85];
  for (const t of checks) {
    const pt = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    let insideOne = false;
    for (const s of shapes) {
      if (pointInShape(pt, s)) {
        insideOne = true;
        break;
      }
    }
    if (!insideOne) return false;
  }
  return true;
}

function buildWiringTree(
  leds: PlacedLed[],
  shapes: LetterShape2D[]
): {
  wires: WireSegment[];
  longJumpsCount: number;
} {
  if (leds.length <= 1) return { wires: [], longJumpsCount: 0 };

  const n = leds.length;
  const inTree = new Uint8Array(n);
  const bestCost = new Float64Array(n).fill(Infinity);
  const bestDist = new Float64Array(n).fill(Infinity);
  const bestFrom = new Int32Array(n).fill(-1);

  const relaxFrom = (srcIdx: number) => {
    const src = leds[srcIdx];
    for (let j = 0; j < n; j++) {
      if (inTree[j]) continue;
      const d = Math.hypot(leds[j].x - src.x, leds[j].y - src.y);
      if (d >= bestCost[j]) continue;
      const inside = isSegmentInsideAnyShape(src, leds[j], shapes);
      const cost = inside ? d : d + 5000;
      if (cost < bestCost[j]) {
        bestCost[j] = cost;
        bestDist[j] = d;
        bestFrom[j] = srcIdx;
      }
    }
  };

  inTree[0] = 1;
  relaxFrom(0);

  const wires: WireSegment[] = [];
  let longJumpsCount = 0;

  for (let step = 1; step < n; step++) {
    let nextTo = -1;
    let minCost = Infinity;
    for (let j = 0; j < n; j++) {
      if (!inTree[j] && bestCost[j] < minCost) {
        minCost = bestCost[j];
        nextTo = j;
      }
    }

    if (nextTo === -1 || bestFrom[nextTo] === -1) break;
    inTree[nextTo] = 1;

    const d = bestDist[nextTo];
    const exceeds = d > NOVA_1W_SPEC.maxWireMm;
    if (exceeds) longJumpsCount++;

    wires.push({
      from: { x: leds[bestFrom[nextTo]].x, y: leds[bestFrom[nextTo]].y },
      to: { x: leds[nextTo].x, y: leds[nextTo].y },
      distMm: d,
      exceedsWireLimit: exceeds,
    });

    relaxFrom(nextTo);
  }

  return { wires, longJumpsCount };
}

export function placeLedsForSign(
  letters: LetterContourGroup[],
  depthMm: ProfileDepthMm,
  heightMm: number,
  forceTapeMode = false,
  allowHybridTape = false
): {
  spacing: PlacementSpacing;
  perLetter: LetterPlacementResult[];
} {
  const spacing = computePlacementSpacing(depthMm);
  const perLetter: LetterPlacementResult[] = [];

  for (const letter of letters) {
    const res = processSingleLetter(
      letter,
      spacing,
      depthMm,
      heightMm,
      forceTapeMode,
      allowHybridTape
    );
    const { wires, longJumpsCount } = buildWiringTree(res.leds, letter.innerShapes);

    perLetter.push({
      char: letter.char,
      letterIndex: letter.index,
      leds: res.leds,
      tapeRuns: res.tapeRuns,
      tapeLengthMm: res.tapeLengthMm,
      tooThinRegions: res.tooThinRegions,
      minStrokeWidthMm: res.minStrokeWidthMm,
      wires,
      longJumpsCount,
    });
  }

  return { spacing, perLetter };
}
