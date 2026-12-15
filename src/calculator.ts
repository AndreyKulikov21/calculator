import {
  BomSummary,
  LIQUID_ACRYLIC_CONSTANTS,
  LetterContourGroup,
  LetterPlacementResult,
  NOVA_1W_SPEC,
  ProfileDepthMm,
  RectBounds,
} from './types';

const STANDARD_12V_PSUS_W = [50, 75, 100, 150, 200, 250];

function selectBestPair(requiredW: number): number[] {
  let bestSum = Infinity;
  let bestDiff = Infinity;
  let bestPair: [number, number] = [250, 250];

  for (let i = 0; i < STANDARD_12V_PSUS_W.length; i++) {
    for (let j = i; j < STANDARD_12V_PSUS_W.length; j++) {
      const a = STANDARD_12V_PSUS_W[i];
      const b = STANDARD_12V_PSUS_W[j];
      const sum = a + b;
      if (sum < requiredW - 1e-6) continue;
      const diff = Math.abs(b - a);
      if (sum < bestSum || (sum === bestSum && diff < bestDiff)) {
        bestSum = sum;
        bestDiff = diff;
        bestPair = [b, a];
      }
    }
  }
  return bestPair;
}

function selectPowerSupplies(requiredW: number): number[] {
  if (requiredW <= 0) return [];
  const single = STANDARD_12V_PSUS_W.find((w) => w >= requiredW - 1e-6);
  if (single !== undefined) return [single];

  if (requiredW <= 500) {
    return selectBestPair(requiredW);
  }

  const units: number[] = [];
  let remaining = requiredW;
  while (remaining > 500) {
    units.push(250);
    remaining -= 250;
  }
  return [...units, ...selectBestPair(remaining)];
}

function formatPsuList(psus: number[]): string {
  if (psus.length === 0) return '—';
  const counts = new Map<number, number>();
  for (const w of psus) {
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([w, c]) => (c > 1 ? `${c}× ${w} Вт` : `${w} Вт`))
    .join(' + ');
}

export interface FrameGeometryPlan {
  rails: { centerX: number; y: number; widthMm: number }[];
  struts: { x: number; centerY: number; heightMm: number }[];
  rawLengthM: number;
  billedLengthM: number;
}

interface RowBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  insetMinX: number;
  insetMaxX: number;
  botY: number;
  topY: number;
  h: number;
}

/**
 * Groups letters/vector contours into horizontal visual rows and builds
 * a stepped metal frame (20x20 mm) that hugs each row without extending into empty space.
 */
export function computeFramePlan(
  letters: LetterContourGroup[],
  totalBounds: RectBounds,
  frameEnabled: boolean
): FrameGeometryPlan {
  if (!frameEnabled || letters.length === 0) {
    return { rails: [], struts: [], rawLengthM: 0, billedLengthM: 0 };
  }

  // 1. Cluster shapes into horizontal rows by vertical overlap
  const sorted = [...letters].sort((a, b) => {
    const cyA = (a.bounds.minY + a.bounds.maxY) * 0.5;
    const cyB = (b.bounds.minY + b.bounds.maxY) * 0.5;
    return cyB - cyA; // top to bottom
  });

  const rows: { items: LetterContourGroup[]; minY: number; maxY: number }[] = [];
  for (const item of sorted) {
    const ih = Math.max(1, item.bounds.maxY - item.bounds.minY);
    let placed = false;
    for (const row of rows) {
      const overlapY = Math.min(row.maxY, item.bounds.maxY) - Math.max(row.minY, item.bounds.minY);
      const rh = Math.max(1, row.maxY - row.minY);
      if (overlapY >= Math.min(ih, rh) * 0.35) {
        row.items.push(item);
        row.minY = Math.min(row.minY, item.bounds.minY);
        row.maxY = Math.max(row.maxY, item.bounds.maxY);
        placed = true;
        break;
      }
    }
    if (!placed) {
      rows.push({
        items: [item],
        minY: item.bounds.minY,
        maxY: item.bounds.maxY,
      });
    }
  }

  const rowBoxes: RowBox[] = [];
  for (const row of rows) {
    let minX = Infinity;
    let maxX = -Infinity;
    for (const it of row.items) {
      if (it.bounds.minX < minX) minX = it.bounds.minX;
      if (it.bounds.maxX > maxX) maxX = it.bounds.maxX;
    }
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, row.maxY - row.minY);
    const sideInset = Math.min(w * 0.18, Math.max(15, h * 0.08));
    const insetMinX = minX + sideInset;
    const insetMaxX = Math.max(insetMinX + 10, maxX - sideInset);
    const cy = (row.minY + row.maxY) * 0.5;
    const spanY = h * 0.65;
    rowBoxes.push({
      minX,
      maxX,
      minY: row.minY,
      maxY: row.maxY,
      insetMinX,
      insetMaxX,
      botY: cy - spanY * 0.5,
      topY: cy + spanY * 0.5,
      h,
    });
  }

  // Sort rows top to bottom
  rowBoxes.sort((a, b) => b.topY - a.topY);

  const rails: { centerX: number; y: number; widthMm: number }[] = [];
  let rawLenMm = 0;

  const pushRail = (x0: number, x1: number, y: number) => {
    const w = x1 - x0;
    if (w < 10) return;
    rails.push({ centerX: (x0 + x1) * 0.5, y, widthMm: w });
    rawLenMm += w;
  };

  // 2. Build horizontal rails per row, merging adjacent close seam rails in X-overlap
  const skipTop = new Array<boolean>(rowBoxes.length).fill(false);
  const skipBot = new Array<boolean>(rowBoxes.length).fill(false);

  for (let r = 0; r < rowBoxes.length - 1; r++) {
    const upper = rowBoxes[r];
    const lower = rowBoxes[r + 1];
    const ovMinX = Math.max(upper.insetMinX, lower.insetMinX);
    const ovMaxX = Math.min(upper.insetMaxX, lower.insetMaxX);
    const gapBetweenRails = upper.botY - lower.topY;

    if (ovMaxX - ovMinX > 40 && gapBetweenRails < Math.min(upper.h, lower.h) * 0.45) {
      const sharedY = (upper.botY + lower.topY) * 0.5;
      // Add single shared seam rail across overlap
      pushRail(ovMinX, ovMaxX, sharedY);
      skipBot[r] = true;
      skipTop[r + 1] = true;

      // Keep any extending wings outside the overlap
      if (upper.insetMinX < ovMinX - 15) pushRail(upper.insetMinX, ovMinX, upper.botY);
      if (upper.insetMaxX > ovMaxX + 15) pushRail(ovMaxX, upper.insetMaxX, upper.botY);
      if (lower.insetMinX < ovMinX - 15) pushRail(lower.insetMinX, ovMinX, lower.topY);
      if (lower.insetMaxX > ovMaxX + 15) pushRail(ovMaxX, lower.insetMaxX, lower.topY);
    }
  }

  for (let r = 0; r < rowBoxes.length; r++) {
    const rb = rowBoxes[r];
    if (!skipTop[r]) pushRail(rb.insetMinX, rb.insetMaxX, rb.topY);
    if (!skipBot[r]) pushRail(rb.insetMinX, rb.insetMaxX, rb.botY);
  }

  if (rails.length === 0) {
    return { rails: [], struts: [], rawLengthM: 0, billedLengthM: 0 };
  }

  // 3. Build vertical struts at row boundaries + ~1000 mm intervals, clipped strictly
  //    to the vertical span of the rows that actually exist at each X coordinate.
  const criticalXs: number[] = [];
  for (const rb of rowBoxes) {
    criticalXs.push(rb.insetMinX, rb.insetMaxX);
  }
  const signW = Math.max(1, totalBounds.maxX - totalBounds.minX);
  const divCount = Math.max(2, Math.ceil(signW / 950) + 1);
  for (let i = 1; i < divCount - 1; i++) {
    const t = i / (divCount - 1);
    criticalXs.push(totalBounds.minX + 20 + t * Math.max(10, signW - 40));
  }

  // Merge X coordinates closer than 140 mm, keeping row-boundary X positions first
  criticalXs.sort((a, b) => a - b);
  const strutXs: number[] = [];
  for (const x of criticalXs) {
    const isBoundary = rowBoxes.some(
      (rb) => Math.abs(rb.insetMinX - x) < 1 || Math.abs(rb.insetMaxX - x) < 1
    );
    const last = strutXs[strutXs.length - 1];
    if (last === undefined || x - last >= (isBoundary ? 60 : 160)) {
      strutXs.push(x);
    }
  }

  const struts: { x: number; centerY: number; heightMm: number }[] = [];
  for (const sx of strutXs) {
    const covering = rowBoxes.filter(
      (rb) => sx >= rb.insetMinX - 8 && sx <= rb.insetMaxX + 8
    );
    if (covering.length === 0) continue;

    // Split into vertically contiguous groups (usually 1 group spanning all covering rows)
    covering.sort((a, b) => b.topY - a.topY);
    let grpTop = covering[0].topY;
    let grpBot = covering[0].botY;

    const emitStrut = (topY: number, botY: number) => {
      const h = Math.max(10, topY - botY);
      struts.push({ x: sx, centerY: (topY + botY) * 0.5, heightMm: h });
      rawLenMm += h;
    };

    for (let k = 1; k < covering.length; k++) {
      const next = covering[k];
      if (grpBot - next.topY <= Math.max(upperGapLimit(covering[k - 1], next), 250)) {
        grpBot = Math.min(grpBot, next.botY);
      } else {
        emitStrut(grpTop, grpBot);
        grpTop = next.topY;
        grpBot = next.botY;
      }
    }
    emitStrut(grpTop, grpBot);
  }

  const rawLengthM = rawLenMm / 1000;
  const billedLengthM = Math.ceil(rawLengthM);

  return {
    rails,
    struts,
    rawLengthM,
    billedLengthM,
  };
}

function upperGapLimit(a: RowBox, b: RowBox): number {
  return Math.max(a.h, b.h) * 1.4;
}

export function calculateBomSummary(
  letters: LetterContourGroup[],
  placements: LetterPlacementResult[],
  totalBounds: RectBounds,
  heightMm: number,
  profileDepthMm: ProfileDepthMm,
  frameEnabled: boolean,
  forceTapeMode = false,
  allowHybridTape = false
): BomSummary {
  let totalLeds = 0;
  let totalTapeMm = 0;
  let totalOuterAreaMm2 = 0;
  let totalInnerAreaMm2 = 0;
  let totalPerimeterMm = 0;
  let longJumpsTotal = 0;
  let globalMinStrokeMm: number | null = null;
  const tooThinLetters: { char: string; minWidthMm: number }[] = [];

  const perLetter = letters.map((letter, idx) => {
    const place = placements[idx];
    const ledsCount = place ? place.leds.length : 0;
    const tapeMm = place ? place.tapeLengthMm : 0;
    const jumps = place ? place.longJumpsCount : 0;
    const tapeM = tapeMm / 1000;
    const letterPowerW =
      ledsCount * NOVA_1W_SPEC.powerW +
      tapeM * LIQUID_ACRYLIC_CONSTANTS.tapePowerWPerM;

    totalLeds += ledsCount;
    totalTapeMm += tapeMm;
    totalOuterAreaMm2 += letter.areaMm2;
    totalInnerAreaMm2 += letter.innerAreaMm2;
    totalPerimeterMm += letter.perimeterMm;
    longJumpsTotal += jumps;

    const tooThin = Boolean(place && place.tooThinRegions.length > 0);
    if (tooThin && place.minStrokeWidthMm !== null) {
      tooThinLetters.push({ char: letter.char, minWidthMm: place.minStrokeWidthMm });
      if (globalMinStrokeMm === null || place.minStrokeWidthMm < globalMinStrokeMm) {
        globalMinStrokeMm = place.minStrokeWidthMm;
      }
    }

    return {
      char: letter.char,
      ledsCount,
      tapeM,
      powerW: letterPowerW,
      tooThin,
    };
  });

  const tapeLengthM = totalTapeMm / 1000;
  const modulesPowerW = totalLeds * NOVA_1W_SPEC.powerW;
  const tapePowerW = tapeLengthM * LIQUID_ACRYLIC_CONSTANTS.tapePowerWPerM;
  const totalPowerW = modulesPowerW + tapePowerW;
  const requiredPowerWithReserveW =
    totalPowerW * LIQUID_ACRYLIC_CONSTANTS.psuSafetyFactor;
  const totalCurrentA = totalPowerW / 12;
  const psuList = selectPowerSupplies(requiredPowerWithReserveW);
  const psuTotalCapacityW = psuList.reduce((acc, w) => acc + w, 0);

  const signWidthMm = Math.max(0, totalBounds.maxX - totalBounds.minX);
  const signHeightMm = Math.max(0, totalBounds.maxY - totalBounds.minY);
  const framePlan = computeFramePlan(letters, totalBounds, frameEnabled);

  const isTapeMode = forceTapeMode || (profileDepthMm === 30 && heightMm <= 150);
  const reqMinMm =
    isTapeMode || allowHybridTape
      ? LIQUID_ACRYLIC_CONSTANTS.minElementWidthMm
      : NOVA_1W_SPEC.widthMm + LIQUID_ACRYLIC_CONSTANTS.profileWallMm * 2;

  const acrylicAreaM2 = totalInnerAreaMm2 / 1_000_000;
  const liquidAcrylicKg = acrylicAreaM2 * LIQUID_ACRYLIC_CONSTANTS.resinKgPerM2;
  const profileRawLengthM = totalPerimeterMm / 1000;
  const profileLengthM = profileRawLengthM > 0 ? Math.ceil(profileRawLengthM) : 0;
  const recommendedMinHeightMm =
    globalMinStrokeMm !== null && globalMinStrokeMm > 0.5
      ? Math.ceil((heightMm * reqMinMm) / globalMinStrokeMm)
      : null;

  return {
    totalLeds,
    tapeLengthM,
    tapePowerW,
    modulesPowerW,
    totalPowerW,
    requiredPowerWithReserveW,
    totalCurrentA,
    psuRecommendation: formatPsuList(psuList),
    psuList,
    psuTotalCapacityW,
    acrylicAreaM2,
    liquidAcrylicKg,
    pvcAreaM2: totalOuterAreaMm2 / 1_000_000,
    profileRawLengthM,
    profileLengthM,
    profileDepthMm,
    frameEnabled,
    frameRawLengthM: framePlan.rawLengthM,
    frameLengthM: framePlan.billedLengthM,
    signWidthMm,
    signHeightMm,
    longJumpsTotal,
    tooThinLetters,
    recommendedMinHeightMm,
    perLetter,
  };
}
