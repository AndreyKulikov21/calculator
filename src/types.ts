export interface Point2D {
  x: number;
  y: number;
}

export interface RectBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface LetterShape2D {
  outer: Point2D[];
  holes: Point2D[][];
}

export interface LetterContourGroup {
  char: string;
  index: number;
  lineIndex: number;
  shapes: LetterShape2D[];
  innerShapes: LetterShape2D[]; // Inset by profileWallMm (0.6 mm) for liquid acrylic fill & cavity
  areaMm2: number;
  innerAreaMm2: number;
  perimeterMm: number;
  bounds: RectBounds;
}

export type ProfileDepthMm = 30 | 40 | 50 | 60;

export interface LedModuleSpec {
  name: string;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  powerW: number;
  voltageV: number;
  beamAngleDeg: number;
  maxWireMm: number;
}

export const LIQUID_ACRYLIC_CONSTANTS = {
  profileWallMm: 0.6,
  minElementWidthMm: 13.2, // 12.0 mm tape + 2 * 0.6 mm profile
  tapeWidthMm: 12.0,
  tapeHeightMm: 2.2,
  tapeLedPitchMm: 8.0,
  tapePowerWPerM: 14.4,
  backThicknessMm: 5.0,
  acrylicLayerMm: 2.5,
  resinKgPerM2: 2.9,
  psuSafetyFactor: 1.3,
  standardProfilesMm: [30, 40, 50, 60] as ProfileDepthMm[],
};

export const NOVA_1W_SPEC: LedModuleSpec = {
  name: 'Nova 1W (16×27.5×11)',
  lengthMm: 27.5,
  widthMm: 16.0,
  heightMm: 11.0,
  powerW: 1.0,
  voltageV: 12,
  beamAngleDeg: 175,
  maxWireMm: 100,
};

export interface PlacedLed {
  x: number;
  y: number;
  angleRad: number;
  letterIndex: number;
}

export interface TapeRun {
  points: Point2D[];
  lengthMm: number;
  letterIndex: number;
}

export interface WireSegment {
  from: Point2D;
  to: Point2D;
  distMm: number;
  exceedsWireLimit: boolean;
}

export interface LetterPlacementResult {
  char: string;
  letterIndex: number;
  leds: PlacedLed[];
  tapeRuns: TapeRun[];
  tapeLengthMm: number;
  tooThinRegions: LetterShape2D[];
  minStrokeWidthMm: number | null;
  wires: WireSegment[];
  longJumpsCount: number;
}

export interface PlacementSpacing {
  gapMm: number;
  chainStepMm: number;
  rowStepMm: number;
  singleRowMaxHalfWidthMm: number;
}

export interface SignConfig {
  text: string;
  heightMm: number;
  autoProfile: boolean;
  depthMm: ProfileDepthMm;
  faceColor: string;
  sideColor: string;
  frameColor: string;
  xrayOpacity: number;
  explodePct: number;
  ledsOn: boolean;
  showLedsAndTape: boolean;
  showWires: boolean;
  showFrame: boolean;
}

export interface BomSummary {
  totalLeds: number;
  tapeLengthM: number;
  tapePowerW: number;
  modulesPowerW: number;
  totalPowerW: number;
  requiredPowerWithReserveW: number;
  totalCurrentA: number;
  psuRecommendation: string;
  psuList: number[];
  psuTotalCapacityW: number;
  acrylicAreaM2: number;
  liquidAcrylicKg: number;
  pvcAreaM2: number;
  profileRawLengthM: number;
  profileLengthM: number;
  profileDepthMm: ProfileDepthMm;
  frameEnabled: boolean;
  frameRawLengthM: number;
  frameLengthM: number;
  signWidthMm: number;
  signHeightMm: number;
  longJumpsTotal: number;
  tooThinLetters: { char: string; minWidthMm: number }[];
  recommendedMinHeightMm: number | null;
  perLetter: {
    char: string;
    ledsCount: number;
    tapeM: number;
    powerW: number;
    tooThin: boolean;
  }[];
}
