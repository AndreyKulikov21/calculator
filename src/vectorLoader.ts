import * as THREE from 'three';
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';
import ClipperLib from 'clipper-lib';
import {
  CLIPPER_SCALE,
  computeShapesAreaMm2,
  fromClipperPath,
  offsetShapesTree,
  polygonAreaMm2,
  ringPerimeterMm,
  toClipperPath,
} from './fontGeometry';
import {
  LIQUID_ACRYLIC_CONSTANTS,
  LetterContourGroup,
  LetterShape2D,
  NOVA_1W_SPEC,
  Point2D,
  RectBounds,
} from './types';

export interface ParsedVectorData {
  fileName: string;
  format: 'svg' | 'dxf';
  rawShapes: LetterShape2D[];
  rawBounds: RectBounds;
  nativeUnitsLabel: string;
  nativeWidthMm: number;
  nativeHeightMm: number;
  minHeightForTapeMm: number;
  minHeightForModuleMm: number;
}

function collectShapesFromPolyTree(node: ClipperLib.PolyNode, out: LetterShape2D[]) {
  for (const outerNode of node.Childs()) {
    if (outerNode.IsHole()) continue;
    const outer = fromClipperPath(outerNode.Contour());
    const holes: Point2D[][] = [];
    for (const child of outerNode.Childs()) {
      if (child.IsHole()) {
        holes.push(fromClipperPath(child.Contour()));
        collectShapesFromPolyTree(child, out);
      }
    }
    if (outer.length >= 3 && polygonAreaMm2(outer) > 1e-4) {
      out.push({ outer, holes });
    }
  }
}

function unionRingsToShapes(
  rings: Point2D[][],
  fillType: ClipperLib.PolyFillType = ClipperLib.PolyFillType.pftEvenOdd
): LetterShape2D[] {
  if (rings.length === 0) return [];
  const clipper = new ClipperLib.Clipper();
  const paths = rings.map(toClipperPath);
  const simplified = ClipperLib.Clipper.SimplifyPolygons(paths, fillType);
  clipper.AddPaths(simplified, ClipperLib.PolyType.ptSubject, true);
  const polyTree = new ClipperLib.PolyTree();
  clipper.Execute(
    ClipperLib.ClipType.ctUnion,
    polyTree,
    fillType,
    fillType
  );
  const shapes: LetterShape2D[] = [];
  collectShapesFromPolyTree(polyTree, shapes);
  return shapes;
}

function computeBounds(shapes: LetterShape2D[]): RectBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of shapes) {
    for (const p of s.outer) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX, minY, maxX, maxY };
}

function dedupRing(pts: Point2D[], eps = 1e-3): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > eps) {
      out.push(p);
    }
  }
  if (out.length >= 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= eps) {
      out.pop();
    }
  }
  return out;
}

function parseSvgCssLengthMm(attr: string | null): number | null {
  if (!attr) return null;
  const m = attr.trim().match(/^([+-]?[\d.]+)\s*(mm|cm|m|in|pt|pc|px)?$/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (!isFinite(val) || val <= 0) return null;
  const unit = (m[2] || 'px').toLowerCase();
  switch (unit) {
    case 'mm': return val;
    case 'cm': return val * 10;
    case 'm': return val * 1000;
    case 'in': return val * 25.4;
    case 'pt': return (val * 25.4) / 72;
    case 'pc': return (val * 25.4) / 6;
    case 'px': return (val * 25.4) / 96;
    default: return null;
  }
}

/**
 * Parses an SVG string into normalized LetterShape2D[] (Y-up, centered at origin).
 */
export function parseSvgShapes(svgText: string): {
  shapes: LetterShape2D[];
  bounds: RectBounds;
  nativeScaleToMm: number;
} {
  const loader = new SVGLoader();
  const data = loader.parse(svgText);

  let nativeScaleToMm = (25.4 / 96); // standard CSS px -> mm
  const parsedDoc =
    typeof DOMParser !== 'undefined'
      ? new DOMParser().parseFromString(svgText, 'image/svg+xml')
      : null;
  const svgEl =
    parsedDoc?.documentElement ??
    ((data.xml as unknown as Document)?.documentElement ??
      (data.xml as unknown as Element | undefined));
  if (svgEl) {
    const hMm = parseSvgCssLengthMm(svgEl.getAttribute('height'));
    const wMm = parseSvgCssLengthMm(svgEl.getAttribute('width'));
    const vbAttr = svgEl.getAttribute('viewBox');
    if (vbAttr) {
      const nums = vbAttr.trim().split(/[\s,]+/).map(Number);
      if (nums.length === 4 && nums[2] > 0 && nums[3] > 0) {
        if (hMm) nativeScaleToMm = hMm / nums[3];
        else if (wMm) nativeScaleToMm = wMm / nums[2];
      }
    }
  }

  const evenOddRings: Point2D[][] = [];
  const nonZeroRings: Point2D[][] = [];
  const strokePolys: Point2D[][] = [];

  for (const path of data.paths) {
    const style = (path.userData?.style ?? {}) as Record<string, unknown>;
    if (style.display === 'none' || style.visibility === 'hidden') continue;

    const fill = String(style.fill ?? '#000');
    const fillOpacity = Number(style.fillOpacity ?? 1);
    const stroke = String(style.stroke ?? 'none');
    const strokeWidth = Number(style.strokeWidth ?? 0);
    const fillRule = String(style.fillRule ?? 'nonzero');

    const hasFill = fill !== 'none' && fillOpacity > 0;
    const hasStroke = stroke !== 'none' && strokeWidth > 0;

    for (const subPath of path.subPaths) {
      const rawPts = subPath.getPoints(24);
      const pts = rawPts.map((v: THREE.Vector2) => ({ x: v.x, y: -v.y }));
      if (pts.length < 2) continue;

      if (hasFill) {
        const clean = dedupRing(pts, 1e-4);
        if (clean.length >= 3) {
          if (fillRule === 'evenodd') evenOddRings.push(clean);
          else nonZeroRings.push(clean);
        }
      } else if (hasStroke) {
        const co = new ClipperLib.ClipperOffset(2.0, 0.1 * CLIPPER_SCALE);
        const closed =
          pts.length >= 3 &&
          Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-2;
        co.AddPath(
          toClipperPath(pts),
          ClipperLib.JoinType.jtRound,
          closed ? ClipperLib.EndType.etClosedLine : ClipperLib.EndType.etOpenRound
        );
        const sol: ClipperLib.Paths = [];
        co.Execute(sol, (strokeWidth * 0.5) * CLIPPER_SCALE);
        for (const p of sol) {
          if (p.length >= 3) strokePolys.push(fromClipperPath(p));
        }
      }
    }
  }

  const shapes: LetterShape2D[] = [];
  if (nonZeroRings.length > 0) {
    shapes.push(...unionRingsToShapes(nonZeroRings, ClipperLib.PolyFillType.pftNonZero));
  }
  if (evenOddRings.length > 0) {
    shapes.push(...unionRingsToShapes(evenOddRings, ClipperLib.PolyFillType.pftEvenOdd));
  }
  if (strokePolys.length > 0) {
    shapes.push(...unionRingsToShapes(strokePolys, ClipperLib.PolyFillType.pftNonZero));
  }

  // Merge overlapping elements cleanly via union
  const combinedRings: Point2D[][] = [];
  for (const s of shapes) {
    combinedRings.push(s.outer, ...s.holes);
  }
  const merged = unionRingsToShapes(combinedRings, ClipperLib.PolyFillType.pftEvenOdd);
  return { shapes: merged, bounds: computeBounds(merged), nativeScaleToMm };
}

// --- DXF Parser (LINE, LWPOLYLINE with bulge, POLYLINE/VERTEX, CIRCLE, ARC, ELLIPSE, SPLINE) ---

interface DxfPair {
  code: number;
  value: string;
}

function readDxfPairs(text: string): DxfPair[] {
  const lines = text.split(/\r?\n/);
  const pairs: DxfPair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) continue;
    pairs.push({ code, value: lines[i + 1].trim() });
  }
  return pairs;
}

function appendBulgeArc(
  out: Point2D[],
  p0: Point2D,
  p1: Point2D,
  bulge: number
) {
  if (Math.abs(bulge) < 1e-6) {
    out.push(p1);
    return;
  }
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-6) {
    out.push(p1);
    return;
  }

  const theta = 4 * Math.atan(bulge);
  const sinHalf = Math.sin(Math.abs(theta) * 0.5);
  if (sinHalf < 1e-6) {
    out.push(p1);
    return;
  }
  const radius = chord / (2 * sinHalf);
  const sagitta = Math.abs(bulge) * chord * 0.5;
  const distToCenter = radius - sagitta;
  const midX = (p0.x + p1.x) * 0.5;
  const midY = (p0.y + p1.y) * 0.5;
  const nx = -dy / chord;
  const ny = dx / chord;
  const sign = bulge >= 0 ? 1 : -1;
  const dirFactor = Math.abs(theta) <= Math.PI ? sign : -sign;
  const cx = midX + nx * distToCenter * dirFactor;
  const cy = midY + ny * distToCenter * dirFactor;

  const startAng = Math.atan2(p0.y - cy, p0.x - cx);
  const steps = Math.max(4, Math.min(36, Math.ceil((Math.abs(theta) * radius) / 2)));
  for (let i = 1; i <= steps; i++) {
    const a = startAng + (theta * i) / steps;
    out.push({ x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) });
  }
}

function evaluateSpline(
  degree: number,
  knots: number[],
  ctrlPts: { x: number; y: number; w: number }[],
  closed: boolean
): Point2D[] {
  if (ctrlPts.length < 2) return [];
  const p = Math.max(1, Math.min(degree, ctrlPts.length - 1));
  const pts = closed ? [...ctrlPts, ...ctrlPts.slice(0, p)] : ctrlPts;
  const n = pts.length - 1;

  let kVec = knots;
  const expectedKnots = n + p + 2;
  if (kVec.length !== expectedKnots) {
    kVec = [];
    for (let i = 0; i < expectedKnots; i++) {
      if (i <= p) kVec.push(0);
      else if (i >= expectedKnots - p - 1) kVec.push(1);
      else kVec.push((i - p) / (expectedKnots - 2 * p - 1));
    }
  }

  const tMin = kVec[p];
  const tMax = kVec[n + 1];
  if (tMax <= tMin) return pts.map((c) => ({ x: c.x, y: c.y }));

  const sampleCount = Math.max(24, Math.min(240, ctrlPts.length * 10));
  const out: Point2D[] = [];

  for (let s = 0; s <= sampleCount; s++) {
    const u = s === sampleCount ? tMax - 1e-9 : tMin + ((tMax - tMin) * s) / sampleCount;

    // Cox-de Boor basis evaluation
    const N = new Array<number>(n + 1).fill(0);
    for (let i = 0; i <= n; i++) {
      if (u >= kVec[i] && u < kVec[i + 1]) N[i] = 1;
    }
    for (let d = 1; d <= p; d++) {
      for (let i = 0; i <= n; i++) {
        const denom1 = kVec[i + d] - kVec[i];
        const denom2 = kVec[i + d + 1] - kVec[i + 1];
        const t1 = denom1 > 1e-12 ? ((u - kVec[i]) / denom1) * N[i] : 0;
        const t2 = denom2 > 1e-12 && i + 1 <= n ? ((kVec[i + d + 1] - u) / denom2) * N[i + 1] : 0;
        N[i] = t1 + t2;
      }
    }

    let x = 0;
    let y = 0;
    let wSum = 0;
    for (let i = 0; i <= n; i++) {
      const weight = N[i] * pts[i].w;
      x += pts[i].x * weight;
      y += pts[i].y * weight;
      wSum += weight;
    }
    if (wSum > 1e-9) {
      out.push({ x: x / wSum, y: y / wSum });
    }
  }
  return out;
}

function stitchOpenPolylines(openSegments: Point2D[][], tol: number): Point2D[][] {
  const closed: Point2D[][] = [];
  const pool = openSegments.filter((s) => s.length >= 2);
  const used = new Array<boolean>(pool.length).fill(false);

  for (let i = 0; i < pool.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const chain = [...pool[i]];

    let extended = true;
    while (extended) {
      extended = false;
      const head = chain[0];
      const tail = chain[chain.length - 1];
      if (chain.length >= 3 && Math.hypot(head.x - tail.x, head.y - tail.y) <= tol) {
        break;
      }

      let bestIdx = -1;
      let bestMode: 'tail-start' | 'tail-end' | 'head-end' | 'head-start' = 'tail-start';
      let bestDist = tol;

      for (let j = 0; j < pool.length; j++) {
        if (used[j]) continue;
        const seg = pool[j];
        const s0 = seg[0];
        const s1 = seg[seg.length - 1];

        const dTS = Math.hypot(tail.x - s0.x, tail.y - s0.y);
        if (dTS < bestDist) { bestDist = dTS; bestIdx = j; bestMode = 'tail-start'; }

        const dTE = Math.hypot(tail.x - s1.x, tail.y - s1.y);
        if (dTE < bestDist) { bestDist = dTE; bestIdx = j; bestMode = 'tail-end'; }

        const dHE = Math.hypot(head.x - s1.x, head.y - s1.y);
        if (dHE < bestDist) { bestDist = dHE; bestIdx = j; bestMode = 'head-end'; }

        const dHS = Math.hypot(head.x - s0.x, head.y - s0.y);
        if (dHS < bestDist) { bestDist = dHS; bestIdx = j; bestMode = 'head-start'; }
      }

      if (bestIdx !== -1) {
        used[bestIdx] = true;
        const seg = pool[bestIdx];
        if (bestMode === 'tail-start') {
          chain.push(...seg.slice(1));
        } else if (bestMode === 'tail-end') {
          chain.push(...[...seg].reverse().slice(1));
        } else if (bestMode === 'head-end') {
          chain.unshift(...seg.slice(0, -1));
        } else {
          chain.unshift(...[...seg].reverse().slice(0, -1));
        }
        extended = true;
      }
    }

    const clean = dedupRing(chain, 1e-4);
    if (clean.length >= 3) {
      closed.push(clean);
    }
  }
  return closed;
}

export function parseDxfShapes(dxfText: string): {
  shapes: LetterShape2D[];
  bounds: RectBounds;
  nativeUnitsLabel: string;
  nativeScaleToMm: number;
} {
  const pairs = readDxfPairs(dxfText);

  let insunits = 4; // default mm
  let inHeader = false;
  let lastHeaderVar = '';
  let inEntities = false;

  const closedRings: Point2D[][] = [];
  const openSegments: Point2D[][] = [];

  let i = 0;
  while (i < pairs.length) {
    const p = pairs[i];
    if (p.code === 0 && p.value === 'SECTION') {
      const next = pairs[i + 1];
      if (next?.code === 2) {
        inHeader = next.value === 'HEADER';
        inEntities = next.value === 'ENTITIES';
        i += 2;
        continue;
      }
    }
    if (p.code === 0 && p.value === 'ENDSEC') {
      inHeader = false;
      inEntities = false;
      i++;
      continue;
    }

    if (inHeader) {
      if (p.code === 9) lastHeaderVar = p.value;
      else if (lastHeaderVar === '$INSUNITS' && p.code === 70) {
        insunits = parseInt(p.value, 10) || 4;
      }
      i++;
      continue;
    }

    if (!inEntities) {
      i++;
      continue;
    }

    if (p.code === 0) {
      const entityType = p.value;
      i++;
      const props: DxfPair[] = [];
      while (i < pairs.length && pairs[i].code !== 0) {
        props.push(pairs[i]);
        i++;
      }

      if (entityType === 'LINE') {
        let x1 = 0, y1 = 0, x2 = 0, y2 = 0;
        for (const pr of props) {
          if (pr.code === 10) x1 = parseFloat(pr.value);
          else if (pr.code === 20) y1 = parseFloat(pr.value);
          else if (pr.code === 11) x2 = parseFloat(pr.value);
          else if (pr.code === 21) y2 = parseFloat(pr.value);
        }
        openSegments.push([{ x: x1, y: y1 }, { x: x2, y: y2 }]);
      } else if (entityType === 'CIRCLE') {
        let cx = 0, cy = 0, r = 0;
        for (const pr of props) {
          if (pr.code === 10) cx = parseFloat(pr.value);
          else if (pr.code === 20) cy = parseFloat(pr.value);
          else if (pr.code === 40) r = parseFloat(pr.value);
        }
        if (r > 1e-6) {
          const segs = 64;
          const ring: Point2D[] = [];
          for (let k = 0; k < segs; k++) {
            const a = (k / segs) * Math.PI * 2;
            ring.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
          }
          closedRings.push(ring);
        }
      } else if (entityType === 'ARC') {
        let cx = 0, cy = 0, r = 0, a0 = 0, a1 = 360;
        for (const pr of props) {
          if (pr.code === 10) cx = parseFloat(pr.value);
          else if (pr.code === 20) cy = parseFloat(pr.value);
          else if (pr.code === 40) r = parseFloat(pr.value);
          else if (pr.code === 50) a0 = parseFloat(pr.value);
          else if (pr.code === 51) a1 = parseFloat(pr.value);
        }
        if (r > 1e-6) {
          let sweep = a1 - a0;
          if (sweep <= 0) sweep += 360;
          const steps = Math.max(8, Math.ceil((sweep / 360) * 64));
          const pts: Point2D[] = [];
          for (let k = 0; k <= steps; k++) {
            const ang = ((a0 + (sweep * k) / steps) * Math.PI) / 180;
            pts.push({ x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) });
          }
          openSegments.push(pts);
        }
      } else if (entityType === 'ELLIPSE') {
        let cx = 0, cy = 0, mx = 1, my = 0, ratio = 1, p0 = 0, p1 = Math.PI * 2;
        for (const pr of props) {
          if (pr.code === 10) cx = parseFloat(pr.value);
          else if (pr.code === 20) cy = parseFloat(pr.value);
          else if (pr.code === 11) mx = parseFloat(pr.value);
          else if (pr.code === 21) my = parseFloat(pr.value);
          else if (pr.code === 40) ratio = parseFloat(pr.value);
          else if (pr.code === 41) p0 = parseFloat(pr.value);
          else if (pr.code === 42) p1 = parseFloat(pr.value);
        }
        let sweep = p1 - p0;
        if (sweep <= 0) sweep += Math.PI * 2;
        const isClosed = Math.abs(sweep - Math.PI * 2) < 1e-3;
        const majorLen = Math.hypot(mx, my);
        const rot = Math.atan2(my, mx);
        const minorLen = majorLen * ratio;
        const steps = Math.max(16, Math.ceil((sweep / (Math.PI * 2)) * 64));
        const pts: Point2D[] = [];
        const cR = Math.cos(rot);
        const sR = Math.sin(rot);
        const limit = isClosed ? steps - 1 : steps;
        for (let k = 0; k <= limit; k++) {
          const t = p0 + (sweep * k) / steps;
          const lx = majorLen * Math.cos(t);
          const ly = minorLen * Math.sin(t);
          pts.push({ x: cx + lx * cR - ly * sR, y: cy + lx * sR + ly * cR });
        }
        if (isClosed) closedRings.push(pts);
        else openSegments.push(pts);
      } else if (entityType === 'LWPOLYLINE') {
        let flags = 0;
        const verts: { x: number; y: number; bulge: number }[] = [];
        let cur: { x: number; y: number; bulge: number } | null = null;
        for (const pr of props) {
          if (pr.code === 70) flags = parseInt(pr.value, 10) || 0;
          else if (pr.code === 10) {
            if (cur) verts.push(cur);
            cur = { x: parseFloat(pr.value), y: 0, bulge: 0 };
          } else if (pr.code === 20 && cur) {
            cur.y = parseFloat(pr.value);
          } else if (pr.code === 42 && cur) {
            cur.bulge = parseFloat(pr.value);
          }
        }
        if (cur) verts.push(cur);

        if (verts.length >= 2) {
          const isClosed = (flags & 1) !== 0;
          const pts: Point2D[] = [{ x: verts[0].x, y: verts[0].y }];
          for (let k = 0; k < verts.length - 1; k++) {
            appendBulgeArc(pts, verts[k], verts[k + 1], verts[k].bulge);
          }
          if (isClosed) {
            appendBulgeArc(pts, verts[verts.length - 1], verts[0], verts[verts.length - 1].bulge);
            const clean = dedupRing(pts, 1e-4);
            if (clean.length >= 3) closedRings.push(clean);
          } else {
            openSegments.push(pts);
          }
        }
      } else if (entityType === 'POLYLINE') {
        let flags = 0;
        for (const pr of props) {
          if (pr.code === 70) flags = parseInt(pr.value, 10) || 0;
        }
        const verts: { x: number; y: number; bulge: number }[] = [];
        while (i < pairs.length) {
          if (pairs[i].code === 0 && pairs[i].value === 'SEQEND') {
            i++;
            while (i < pairs.length && pairs[i].code !== 0) i++;
            break;
          }
          if (pairs[i].code === 0 && pairs[i].value === 'VERTEX') {
            i++;
            let vx = 0, vy = 0, vb = 0;
            while (i < pairs.length && pairs[i].code !== 0) {
              if (pairs[i].code === 10) vx = parseFloat(pairs[i].value);
              else if (pairs[i].code === 20) vy = parseFloat(pairs[i].value);
              else if (pairs[i].code === 42) vb = parseFloat(pairs[i].value);
              i++;
            }
            verts.push({ x: vx, y: vy, bulge: vb });
          } else {
            i++;
          }
        }
        if (verts.length >= 2) {
          const isClosed = (flags & 1) !== 0;
          const pts: Point2D[] = [{ x: verts[0].x, y: verts[0].y }];
          for (let k = 0; k < verts.length - 1; k++) {
            appendBulgeArc(pts, verts[k], verts[k + 1], verts[k].bulge);
          }
          if (isClosed) {
            appendBulgeArc(pts, verts[verts.length - 1], verts[0], verts[verts.length - 1].bulge);
            const clean = dedupRing(pts, 1e-4);
            if (clean.length >= 3) closedRings.push(clean);
          } else {
            openSegments.push(pts);
          }
        }
      } else if (entityType === 'SPLINE') {
        let flags = 0;
        let degree = 3;
        const knots: number[] = [];
        const ctrlPts: { x: number; y: number; w: number }[] = [];
        let curCtrl: { x: number; y: number; w: number } | null = null;
        let curW = 1;

        for (const pr of props) {
          if (pr.code === 70) flags = parseInt(pr.value, 10) || 0;
          else if (pr.code === 71) degree = parseInt(pr.value, 10) || 3;
          else if (pr.code === 40) knots.push(parseFloat(pr.value));
          else if (pr.code === 10) {
            if (curCtrl) ctrlPts.push(curCtrl);
            curCtrl = { x: parseFloat(pr.value), y: 0, w: curW };
            curW = 1;
          } else if (pr.code === 20 && curCtrl) {
            curCtrl.y = parseFloat(pr.value);
          } else if (pr.code === 41) {
            if (curCtrl) curCtrl.w = parseFloat(pr.value) || 1;
            else curW = parseFloat(pr.value) || 1;
          }
        }
        if (curCtrl) ctrlPts.push(curCtrl);

        const isClosed = (flags & 1) !== 0;
        const pts = evaluateSpline(degree, knots, ctrlPts, isClosed);
        if (pts.length >= 2) {
          if (isClosed) {
            const clean = dedupRing(pts, 1e-4);
            if (clean.length >= 3) closedRings.push(clean);
          } else {
            const first = pts[0];
            const last = pts[pts.length - 1];
            if (pts.length >= 4 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-2) {
              const clean = dedupRing(pts, 1e-4);
              if (clean.length >= 3) closedRings.push(clean);
            } else {
              openSegments.push(pts);
            }
          }
        }
      }
    } else {
      i++;
    }
  }

  // Estimate bounding box to pick stitch tolerance
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const checkPts = (pts: Point2D[]) => {
    for (const pt of pts) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  };
  closedRings.forEach(checkPts);
  openSegments.forEach(checkPts);

  const diag = isFinite(minX) ? Math.hypot(maxX - minX, maxY - minY) : 100;
  const stitchTol = Math.max(0.05, diag * 0.0015);
  const stitched = stitchOpenPolylines(openSegments, stitchTol);

  const allRings = [...closedRings, ...stitched];
  const shapes = unionRingsToShapes(allRings, ClipperLib.PolyFillType.pftEvenOdd);

  const unitNames: Record<number, string> = {
    0: 'без ед.',
    1: 'дюймы',
    4: 'мм',
    5: 'см',
    6: 'м',
  };

  const unitScale: Record<number, number> = {
    0: 1,
    1: 25.4,
    4: 1,
    5: 10,
    6: 1000,
  };

  return {
    shapes,
    bounds: computeBounds(shapes),
    nativeUnitsLabel: unitNames[insunits] ?? 'мм',
    nativeScaleToMm: unitScale[insunits] ?? 1,
  };
}

/**
 * Estimates minimum allowed overall artwork height (mm) so that the thinnest
 * stroke is >= 13.2 mm (12 mm tape + 2*0.6 mm profile) or >= 17.2 mm (Nova 1W).
 */
function estimateMinHeightsForVector(
  rawShapes: LetterShape2D[],
  rawBounds: RectBounds
): { minHeightForTapeMm: number; minHeightForModuleMm: number } {
  const rawH = Math.max(1e-3, rawBounds.maxY - rawBounds.minY);
  const rawW = Math.max(1e-3, rawBounds.maxX - rawBounds.minX);
  const probeHeight = 250;
  const scale = probeHeight / rawH;
  const probeW = rawW * scale;

  const cellMm = 1.0;
  const pad = 4;
  const minX = rawBounds.minX * scale - pad;
  const minY = rawBounds.minY * scale - pad;
  const gridW = Math.min(480, Math.max(16, Math.ceil((probeW + pad * 2) / cellMm)));
  const gridH = Math.min(480, Math.max(16, Math.ceil((probeHeight + pad * 2) / cellMm)));
  const actualCell = Math.max(
    (probeW + pad * 2) / gridW,
    (probeHeight + pad * 2) / gridH
  );

  // Rasterize scaled shapes
  const mask = new Uint8Array(gridW * gridH);
  const edges: { x0: number; y0: number; x1: number; y1: number }[] = [];
  const pushRing = (ring: Point2D[]) => {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      edges.push({
        x0: a.x * scale,
        y0: a.y * scale,
        x1: b.x * scale,
        y1: b.y * scale,
      });
    }
  };
  for (const s of rawShapes) {
    pushRing(s.outer);
    for (const h of s.holes) pushRing(h);
  }

  const xs: number[] = [];
  for (let py = 0; py < gridH; py++) {
    const wy = minY + (py + 0.5) * actualCell;
    xs.length = 0;
    for (const e of edges) {
      if ((e.y0 <= wy && e.y1 > wy) || (e.y1 <= wy && e.y0 > wy)) {
        xs.push(e.x0 + ((wy - e.y0) * (e.x1 - e.x0)) / (e.y1 - e.y0));
      }
    }
    xs.sort((a, b) => a - b);
    const row = py * gridW;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil((xs[k] - minX) / actualCell - 0.5));
      const x1 = Math.min(gridW - 1, Math.floor((xs[k + 1] - minX) / actualCell - 0.5));
      for (let px = x0; px <= x1; px++) mask[row + px] = 1;
    }
  }

  // Exact chamfer / 2-pass distance field approximation is very fast; use 2-pass Manhattan+diag EDT
  const dist = new Float32Array(gridW * gridH);
  const INF = 1e6;
  for (let i = 0; i < gridW * gridH; i++) dist[i] = mask[i] ? INF : 0;
  for (let y = 1; y < gridH - 1; y++) {
    for (let x = 1; x < gridW - 1; x++) {
      const idx = y * gridW + x;
      if (dist[idx] === 0) continue;
      const d = Math.min(
        dist[idx],
        dist[idx - 1] + 1,
        dist[idx - gridW] + 1,
        dist[idx - gridW - 1] + 1.414,
        dist[idx - gridW + 1] + 1.414
      );
      dist[idx] = d;
    }
  }
  for (let y = gridH - 2; y >= 1; y--) {
    for (let x = gridW - 2; x >= 1; x--) {
      const idx = y * gridW + x;
      if (dist[idx] === 0) continue;
      const d = Math.min(
        dist[idx],
        dist[idx + 1] + 1,
        dist[idx + gridW] + 1,
        dist[idx + gridW + 1] + 1.414,
        dist[idx + gridW - 1] + 1.414
      );
      dist[idx] = d;
    }
  }

  // Collect local ridge maxima (points that are maximal in either X or Y cross-section)
  // excluding boundary corner artifacts
  const widths: number[] = [];
  for (let y = 2; y < gridH - 2; y++) {
    for (let x = 2; x < gridW - 2; x++) {
      const idx = y * gridW + x;
      const d = dist[idx];
      if (d <= 1.2) continue;
      const isRidgeH = d >= dist[idx - 1] && d >= dist[idx + 1];
      const isRidgeV = d >= dist[idx - gridW] && d >= dist[idx + gridW];
      if (isRidgeH && isRidgeV) {
        widths.push(d * 2 * actualCell);
      }
    }
  }

  let minProbeWidth = probeHeight * 0.14;
  if (widths.length > 0) {
    widths.sort((a, b) => a - b);
    // 5th percentile avoids single-pixel corner tips while capturing true thinnest stroke
    const idx5 = Math.min(widths.length - 1, Math.floor(widths.length * 0.05));
    minProbeWidth = Math.max(2.0, widths[idx5]);
  }

  const reqTape = LIQUID_ACRYLIC_CONSTANTS.minElementWidthMm; // 13.2 mm
  const reqMod = NOVA_1W_SPEC.widthMm + LIQUID_ACRYLIC_CONSTANTS.profileWallMm * 2; // 17.2 mm

  const rawMinTape = (probeHeight * reqTape) / minProbeWidth;
  const rawMinMod = (probeHeight * reqMod) / minProbeWidth;

  return {
    minHeightForTapeMm: Math.max(50, Math.ceil(rawMinTape / 5) * 5),
    minHeightForModuleMm: Math.max(50, Math.ceil(rawMinMod / 5) * 5),
  };
}

export async function loadVectorFile(file: File): Promise<ParsedVectorData> {
  const text = await file.text();
  const isSvg = /\.svg$/i.test(file.name) || /<svg[\s>]/i.test(text);

  let rawShapes: LetterShape2D[] = [];
  let rawBounds: RectBounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let nativeUnitsLabel = 'px';
  let nativeScaleToMm = 1;
  let format: 'svg' | 'dxf' = 'svg';

  if (isSvg) {
    format = 'svg';
    const parsed = parseSvgShapes(text);
    rawShapes = parsed.shapes;
    rawBounds = parsed.bounds;
    nativeScaleToMm = parsed.nativeScaleToMm;
    nativeUnitsLabel = 'SVG';
  } else {
    format = 'dxf';
    const parsed = parseDxfShapes(text);
    rawShapes = parsed.shapes;
    rawBounds = parsed.bounds;
    nativeScaleToMm = parsed.nativeScaleToMm;
    nativeUnitsLabel = parsed.nativeUnitsLabel;
  }

  if (rawShapes.length === 0) {
    throw new Error('В файле не найдено замкнутых векторных контуров. Переведите линии в кривые.');
  }

  const nativeWidthMm = Math.max(1, (rawBounds.maxX - rawBounds.minX) * nativeScaleToMm);
  const nativeHeightMm = Math.max(1, (rawBounds.maxY - rawBounds.minY) * nativeScaleToMm);

  const { minHeightForTapeMm, minHeightForModuleMm } = estimateMinHeightsForVector(
    rawShapes,
    rawBounds
  );

  return {
    fileName: file.name,
    format,
    rawShapes,
    rawBounds,
    nativeUnitsLabel,
    nativeWidthMm,
    nativeHeightMm,
    minHeightForTapeMm,
    minHeightForModuleMm,
  };
}

export function buildVectorContours(
  vectorData: ParsedVectorData,
  targetHeightMm: number
): {
  letters: LetterContourGroup[];
  lineBoundsList: RectBounds[];
  totalBounds: RectBounds;
} {
  const rawH = Math.max(1e-3, vectorData.rawBounds.maxY - vectorData.rawBounds.minY);
  const rawW = Math.max(1e-3, vectorData.rawBounds.maxX - vectorData.rawBounds.minX);
  const scale = targetHeightMm / rawH;
  const centerX = (vectorData.rawBounds.minX + vectorData.rawBounds.maxX) * 0.5;
  const minY = vectorData.rawBounds.minY;

  const transformRing = (ring: Point2D[]): Point2D[] =>
    ring.map((p) => ({
      x: (p.x - centerX) * scale,
      y: (p.y - minY) * scale,
    }));

  const letters: LetterContourGroup[] = [];
  for (let idx = 0; idx < vectorData.rawShapes.length; idx++) {
    const raw = vectorData.rawShapes[idx];
    const outer = transformRing(raw.outer);
    const holes = raw.holes.map(transformRing);
    const shapes: LetterShape2D[] = [{ outer, holes }];
    const innerShapes = offsetShapesTree(shapes, -LIQUID_ACRYLIC_CONSTANTS.profileWallMm);

    let areaMm2 = polygonAreaMm2(outer);
    let perimeterMm = ringPerimeterMm(outer);
    let bMinX = Infinity, bMinY = Infinity, bMaxX = -Infinity, bMaxY = -Infinity;
    for (const p of outer) {
      if (p.x < bMinX) bMinX = p.x;
      if (p.y < bMinY) bMinY = p.y;
      if (p.x > bMaxX) bMaxX = p.x;
      if (p.y > bMaxY) bMaxY = p.y;
    }
    for (const h of holes) {
      areaMm2 -= polygonAreaMm2(h);
      perimeterMm += ringPerimeterMm(h);
    }

    letters.push({
      char: `#${idx + 1}`,
      index: idx,
      lineIndex: 0,
      shapes,
      innerShapes,
      areaMm2: Math.max(0, areaMm2),
      innerAreaMm2: computeShapesAreaMm2(innerShapes),
      perimeterMm,
      bounds: { minX: bMinX, minY: bMinY, maxX: bMaxX, maxY: bMaxY },
    });
  }

  const totalBounds: RectBounds = {
    minX: -rawW * 0.5 * scale,
    minY: 0,
    maxX: rawW * 0.5 * scale,
    maxY: targetHeightMm,
  };

  return {
    letters,
    lineBoundsList: [totalBounds],
    totalBounds,
  };
}
