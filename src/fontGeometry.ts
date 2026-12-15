import opentype, { Font, PathCommand } from 'opentype.js';
import ClipperLib from 'clipper-lib';
import {
  LIQUID_ACRYLIC_CONSTANTS,
  LetterContourGroup,
  LetterShape2D,
  Point2D,
  RectBounds,
} from './types';

// Scale factor for integer Clipper coordinates (1000 = 0.001 mm precision)
export const CLIPPER_SCALE = 1000;

export async function loadFontFromUrl(url: string): Promise<Font> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Не удалось загрузить шрифт (${res.status})`);
  }
  const buffer = await res.arrayBuffer();
  return opentype.parse(buffer);
}

export async function loadFontFromFile(file: File): Promise<Font> {
  const buffer = await file.arrayBuffer();
  return opentype.parse(buffer);
}

/**
 * Computes exact scale so uppercase reference glyph ('H' or 'Н' or 'A')
 * matches targetHeightMm in millimeters.
 */
function computeFontSizeForHeight(font: Font, targetHeightMm: number): number {
  const probeSize = 1000;
  const probes = ['Н', 'H', 'А', 'A', 'M', 'О'];
  for (const ch of probes) {
    const glyph = font.charToGlyph(ch);
    if (glyph && glyph.index !== 0) {
      const box = glyph.getPath(0, 0, probeSize).getBoundingBox();
      const h = box.y2 - box.y1;
      if (h > 10) {
        return (targetHeightMm / h) * probeSize;
      }
    }
  }
  const os2 = (font.tables as Record<string, Record<string, number> | undefined>).os2;
  const capHeight = os2?.sCapHeight;
  if (capHeight && capHeight > 0) {
    return (targetHeightMm / capHeight) * font.unitsPerEm;
  }
  return targetHeightMm * 1.38;
}

function flattenCommandsToRings(commands: PathCommand[], curveStepMm = 1.5): Point2D[][] {
  const rings: Point2D[][] = [];
  let current: Point2D[] = [];
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;

  const pushPoint = (x: number, y: number) => {
    const last = current[current.length - 1];
    if (!last || Math.hypot(x - last.x, y - last.y) > 0.05) {
      current.push({ x, y });
    }
  };

  for (const cmd of commands) {
    if (cmd.type === 'M') {
      if (current.length >= 3) rings.push(current);
      current = [];
      curX = cmd.x;
      curY = -cmd.y; // Flip Y so +Y is upward in 3D space
      startX = curX;
      startY = curY;
      pushPoint(curX, curY);
    } else if (cmd.type === 'L') {
      curX = cmd.x;
      curY = -cmd.y;
      pushPoint(curX, curY);
    } else if (cmd.type === 'Q') {
      const x1 = cmd.x1;
      const y1 = -cmd.y1;
      const x2 = cmd.x;
      const y2 = -cmd.y;
      const approxLen = Math.hypot(x1 - curX, y1 - curY) + Math.hypot(x2 - x1, y2 - y1);
      const steps = Math.max(4, Math.min(36, Math.ceil(approxLen / curveStepMm)));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mt = 1 - t;
        const px = mt * mt * curX + 2 * mt * t * x1 + t * t * x2;
        const py = mt * mt * curY + 2 * mt * t * y1 + t * t * y2;
        pushPoint(px, py);
      }
      curX = x2;
      curY = y2;
    } else if (cmd.type === 'C') {
      const x1 = cmd.x1;
      const y1 = -cmd.y1;
      const x2 = cmd.x2;
      const y2 = -cmd.y2;
      const x3 = cmd.x;
      const y3 = -cmd.y;
      const approxLen =
        Math.hypot(x1 - curX, y1 - curY) +
        Math.hypot(x2 - x1, y2 - y1) +
        Math.hypot(x3 - x2, y3 - y2);
      const steps = Math.max(6, Math.min(48, Math.ceil(approxLen / curveStepMm)));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mt = 1 - t;
        const px =
          mt * mt * mt * curX +
          3 * mt * mt * t * x1 +
          3 * mt * t * t * x2 +
          t * t * t * x3;
        const py =
          mt * mt * mt * curY +
          3 * mt * mt * t * y1 +
          3 * mt * t * t * y2 +
          t * t * t * y3;
        pushPoint(px, py);
      }
      curX = x3;
      curY = y3;
    } else if (cmd.type === 'Z') {
      if (current.length >= 3) {
        const first = current[0];
        const last = current[current.length - 1];
        if (Math.hypot(first.x - last.x, first.y - last.y) < 0.05) {
          current.pop();
        }
        if (current.length >= 3) rings.push(current);
      }
      current = [];
      curX = startX;
      curY = startY;
    }
  }

  if (current.length >= 3) {
    rings.push(current);
  }
  return rings;
}

export function toClipperPath(ring: Point2D[]): ClipperLib.IntPoint[] {
  return ring.map((p) => ({
    X: Math.round(p.x * CLIPPER_SCALE),
    Y: Math.round(p.y * CLIPPER_SCALE),
  }));
}

export function fromClipperPath(path: ClipperLib.IntPoint[]): Point2D[] {
  return path.map((p) => ({
    x: p.X / CLIPPER_SCALE,
    y: p.Y / CLIPPER_SCALE,
  }));
}

export function polygonAreaMm2(ring: Point2D[]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    area += ring[i].x * ring[j].y - ring[j].x * ring[i].y;
  }
  return Math.abs(area) * 0.5;
}

export function ringPerimeterMm(ring: Point2D[]): number {
  let len = 0;
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    len += Math.hypot(ring[j].x - ring[i].x, ring[j].y - ring[i].y);
  }
  return len;
}

function collectShapesFromPolyTree(node: ClipperLib.PolyNode, out: LetterShape2D[]) {
  const childs = node.Childs();
  for (const outerNode of childs) {
    if (outerNode.IsHole()) continue;
    const outer = fromClipperPath(outerNode.Contour());
    const holes: Point2D[][] = [];
    for (const child of outerNode.Childs()) {
      if (child.IsHole()) {
        holes.push(fromClipperPath(child.Contour()));
        // Nested islands inside holes (rare in fonts, e.g. double-ring symbols)
        collectShapesFromPolyTree(child, out);
      }
    }
    if (outer.length >= 3) {
      out.push({ outer, holes });
    }
  }
}

/**
 * Cleans arbitrary font rings via ClipperLib NonZero union into clean
 * outer + holes hierarchy so self-intersections never break extrusion or offsetting.
 */
function normalizeRingsToShapes(rawRings: Point2D[][]): LetterShape2D[] {
  if (rawRings.length === 0) return [];
  const clipper = new ClipperLib.Clipper();
  const paths = rawRings.map(toClipperPath);
  const simplified = ClipperLib.Clipper.SimplifyPolygons(
    paths,
    ClipperLib.PolyFillType.pftNonZero
  );
  clipper.AddPaths(simplified, ClipperLib.PolyType.ptSubject, true);
  const polyTree = new ClipperLib.PolyTree();
  clipper.Execute(
    ClipperLib.ClipType.ctUnion,
    polyTree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );

  const shapes: LetterShape2D[] = [];
  collectShapesFromPolyTree(polyTree, shapes);
  return shapes;
}

export function offsetShapesTree(
  shapes: LetterShape2D[],
  deltaMm: number,
  joinType: ClipperLib.JoinType = ClipperLib.JoinType.jtMiter
): LetterShape2D[] {
  if (shapes.length === 0) return [];
  const co = new ClipperLib.ClipperOffset(3.0, 0.25 * CLIPPER_SCALE);
  for (const s of shapes) {
    co.AddPath(toClipperPath(s.outer), joinType, ClipperLib.EndType.etClosedPolygon);
    for (const h of s.holes) {
      co.AddPath(toClipperPath(h), joinType, ClipperLib.EndType.etClosedPolygon);
    }
  }
  const polyTree = new ClipperLib.PolyTree();
  co.Execute(polyTree, deltaMm * CLIPPER_SCALE);
  const out: LetterShape2D[] = [];
  collectShapesFromPolyTree(polyTree, out);
  return out;
}

export function computeShapesAreaMm2(shapes: LetterShape2D[]): number {
  let area = 0;
  for (const s of shapes) {
    area += polygonAreaMm2(s.outer);
    for (const h of s.holes) {
      area -= polygonAreaMm2(h);
    }
  }
  return Math.max(0, area);
}

export function buildTextContours(
  font: Font,
  text: string,
  heightMm: number
): {
  letters: LetterContourGroup[];
  lineBoundsList: RectBounds[];
  totalBounds: RectBounds;
} {
  if (!text) {
    return {
      letters: [],
      lineBoundsList: [],
      totalBounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
  }

  const fontSize = computeFontSizeForHeight(font, heightMm);
  const scale = fontSize / font.unitsPerEm;
  const rawLines = text.split(/\r?\n/);
  const linePitchMm = heightMm * 1.35;

  const letters: LetterContourGroup[] = [];
  const lineBoundsList: RectBounds[] = [];
  let globalIndex = 0;

  let totalMinX = Infinity;
  let totalMinY = Infinity;
  let totalMaxX = -Infinity;
  let totalMaxY = -Infinity;

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    const lineText = rawLines[lineIdx];
    const glyphs = font.stringToGlyphs(lineText);
    const baselineY = (rawLines.length - 1 - lineIdx) * linePitchMm;

    const lineLetters: LetterContourGroup[] = [];
    let cursorX = 0;
    let lineMinX = Infinity;
    let lineMinY = Infinity;
    let lineMaxX = -Infinity;
    let lineMaxY = -Infinity;

    for (let i = 0; i < glyphs.length; i++) {
      const glyph = glyphs[i];
      const ch = lineText[i] ?? '';
      const kerning =
        i > 0 ? font.getKerningValue(glyphs[i - 1], glyph) * scale : 0;
      cursorX += kerning;

      if (ch.trim().length > 0) {
        // Flip baselineY for font coordinates (Y down in getPath -> negated in flattenCommandsToRings)
        const path = glyph.getPath(cursorX, -baselineY, fontSize);
        const rawRings = flattenCommandsToRings(
          path.commands,
          Math.max(0.8, heightMm * 0.004)
        );
        const shapes = normalizeRingsToShapes(rawRings);

        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let areaMm2 = 0;
        let perimeterMm = 0;

        for (const s of shapes) {
          areaMm2 += polygonAreaMm2(s.outer);
          perimeterMm += ringPerimeterMm(s.outer);
          for (const p of s.outer) {
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
          }
          for (const h of s.holes) {
            areaMm2 -= polygonAreaMm2(h);
            perimeterMm += ringPerimeterMm(h);
          }
        }

        if (shapes.length > 0 && isFinite(minX)) {
          lineMinX = Math.min(lineMinX, minX);
          lineMinY = Math.min(lineMinY, minY);
          lineMaxX = Math.max(lineMaxX, maxX);
          lineMaxY = Math.max(lineMaxY, maxY);

          const innerShapes = offsetShapesTree(
            shapes,
            -LIQUID_ACRYLIC_CONSTANTS.profileWallMm
          );
          const innerAreaMm2 = computeShapesAreaMm2(innerShapes);

          lineLetters.push({
            char: ch,
            index: globalIndex++,
            lineIndex: lineIdx,
            shapes,
            innerShapes,
            areaMm2: Math.max(0, areaMm2),
            innerAreaMm2,
            perimeterMm,
            bounds: { minX, minY, maxX, maxY },
          });
        }
      }

      const advance = (glyph.advanceWidth ?? font.unitsPerEm * 0.5) * scale;
      cursorX += advance;
    }

    if (lineLetters.length > 0 && isFinite(lineMinX)) {
      // Center each line horizontally around X = 0
      const lineCenterX = (lineMinX + lineMaxX) * 0.5;
      const shiftRingX = (ring: Point2D[]) => {
        for (const p of ring) p.x -= lineCenterX;
      };
      for (const letter of lineLetters) {
        letter.bounds.minX -= lineCenterX;
        letter.bounds.maxX -= lineCenterX;
        for (const s of letter.shapes) {
          shiftRingX(s.outer);
          for (const h of s.holes) shiftRingX(h);
        }
        for (const s of letter.innerShapes) {
          shiftRingX(s.outer);
          for (const h of s.holes) shiftRingX(h);
        }
        letters.push(letter);
      }

      const lBounds: RectBounds = {
        minX: lineMinX - lineCenterX,
        minY: lineMinY,
        maxX: lineMaxX - lineCenterX,
        maxY: lineMaxY,
      };
      lineBoundsList.push(lBounds);

      totalMinX = Math.min(totalMinX, lBounds.minX);
      totalMinY = Math.min(totalMinY, lBounds.minY);
      totalMaxX = Math.max(totalMaxX, lBounds.maxX);
      totalMaxY = Math.max(totalMaxY, lBounds.maxY);
    }
  }

  if (!isFinite(totalMinX)) {
    return {
      letters: [],
      lineBoundsList: [],
      totalBounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
  }

  // Shift vertically so bottom of lowest line rests at Y = 0
  const shiftY = -totalMinY;
  const shiftRingY = (ring: Point2D[]) => {
    for (const p of ring) p.y += shiftY;
  };
  for (const letter of letters) {
    letter.bounds.minY += shiftY;
    letter.bounds.maxY += shiftY;
    for (const s of letter.shapes) {
      shiftRingY(s.outer);
      for (const h of s.holes) shiftRingY(h);
    }
    for (const s of letter.innerShapes) {
      shiftRingY(s.outer);
      for (const h of s.holes) shiftRingY(h);
    }
  }
  for (const lb of lineBoundsList) {
    lb.minY += shiftY;
    lb.maxY += shiftY;
  }

  return {
    letters,
    lineBoundsList,
    totalBounds: {
      minX: totalMinX,
      minY: 0,
      maxX: totalMaxX,
      maxY: totalMaxY + shiftY,
    },
  };
}
