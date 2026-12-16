import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import ClipperLib from 'clipper-lib';
import { computeFramePlan } from './calculator';
import {
  CLIPPER_SCALE,
  fromClipperPath,
  toClipperPath,
} from './fontGeometry';
import {
  LIQUID_ACRYLIC_CONSTANTS,
  LetterContourGroup,
  LetterPlacementResult,
  LetterShape2D,
  Point2D,
  RectBounds,
  SignConfig,
  TapeRun,
} from './types';

const MM_TO_M = 0.001;
const BACK_THICKNESS_MM = LIQUID_ACRYLIC_CONSTANTS.backThicknessMm;
const ACRYLIC_THICKNESS_MM = LIQUID_ACRYLIC_CONSTANTS.acrylicLayerMm;

interface LoadedLedGeometries {
  body: THREE.BufferGeometry;
  lens: THREE.BufferGeometry;
}

function buildSlabGeometry(
  shapes: LetterShape2D[],
  zStartMm: number,
  zEndMm: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const z0 = zStartMm * MM_TO_M;
  const z1 = zEndMm * MM_TO_M;

  for (const shape of shapes) {
    const contourV2 = shape.outer.map((p) => new THREE.Vector2(p.x * MM_TO_M, p.y * MM_TO_M));
    const holesV2 = shape.holes.map((h) =>
      h.map((p) => new THREE.Vector2(p.x * MM_TO_M, p.y * MM_TO_M))
    );

    const allPts: THREE.Vector2[] = [...contourV2];
    for (const h of holesV2) allPts.push(...h);

    const tris = THREE.ShapeUtils.triangulateShape(contourV2, holesV2);

    for (const [ia, ib, ic] of tris) {
      const a = allPts[ia];
      const b = allPts[ib];
      const c = allPts[ic];
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      const p0 = a;
      const p1 = cross >= 0 ? b : c;
      const p2 = cross >= 0 ? c : b;

      positions.push(p0.x, p0.y, z1, p1.x, p1.y, z1, p2.x, p2.y, z1);
      normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1);

      positions.push(p0.x, p0.y, z0, p2.x, p2.y, z0, p1.x, p1.y, z0);
      normals.push(0, 0, -1, 0, 0, -1, 0, 0, -1);
    }

    const addRingWalls = (ring: Point2D[]) => {
      for (let i = 0; i < ring.length; i++) {
        const pA = ring[i];
        const pB = ring[(i + 1) % ring.length];
        const ax = pA.x * MM_TO_M;
        const ay = pA.y * MM_TO_M;
        const bx = pB.x * MM_TO_M;
        const by = pB.y * MM_TO_M;
        const dx = bx - ax;
        const dy = by - ay;
        const len = Math.hypot(dx, dy);
        if (len < 1e-7) continue;

        const nx = dy / len;
        const ny = -dx / len;

        positions.push(
          ax, ay, z0,
          bx, by, z0,
          bx, by, z1,
          ax, ay, z0,
          bx, by, z1,
          ax, ay, z1
        );
        for (let k = 0; k < 6; k++) {
          normals.push(nx, ny, 0);
        }
      }
    };

    addRingWalls(shape.outer);
    for (const h of shape.holes) addRingWalls(h);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

function buildSideWallGeometry(
  shapes: LetterShape2D[],
  zStartMm: number,
  zEndMm: number
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const z0 = zStartMm * MM_TO_M;
  const z1 = zEndMm * MM_TO_M;

  const addRing = (ring: Point2D[]) => {
    for (let i = 0; i < ring.length; i++) {
      const pA = ring[i];
      const pB = ring[(i + 1) % ring.length];
      const ax = pA.x * MM_TO_M;
      const ay = pA.y * MM_TO_M;
      const bx = pB.x * MM_TO_M;
      const by = pB.y * MM_TO_M;
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (len < 1e-7) continue;

      const nx = dy / len;
      const ny = -dx / len;

      positions.push(
        ax, ay, z0,
        bx, by, z0,
        bx, by, z1,
        ax, ay, z0,
        bx, by, z1,
        ax, ay, z1
      );
      for (let k = 0; k < 6; k++) {
        normals.push(nx, ny, 0);
      }
    }
  };

  for (const s of shapes) {
    addRing(s.outer);
    for (const h of s.holes) addRing(h);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

/**
 * Builds the 0.6 mm front aluminum rim cap around the liquid acrylic pour.
 */
function buildAluminumRimShapes(
  outerShapes: LetterShape2D[],
  innerShapes: LetterShape2D[]
): LetterShape2D[] {
  const clipper = new ClipperLib.Clipper();
  for (const s of outerShapes) {
    clipper.AddPath(toClipperPath(s.outer), ClipperLib.PolyType.ptSubject, true);
    for (const h of s.holes) {
      clipper.AddPath(toClipperPath(h), ClipperLib.PolyType.ptSubject, true);
    }
  }
  for (const s of innerShapes) {
    clipper.AddPath(toClipperPath(s.outer), ClipperLib.PolyType.ptClip, true);
    for (const h of s.holes) {
      clipper.AddPath(toClipperPath(h), ClipperLib.PolyType.ptClip, true);
    }
  }

  const polyTree = new ClipperLib.PolyTree();
  clipper.Execute(
    ClipperLib.ClipType.ctDifference,
    polyTree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );

  const out: LetterShape2D[] = [];
  const collect = (node: ClipperLib.PolyNode) => {
    for (const child of node.Childs()) {
      if (!child.IsHole()) {
        const outer = fromClipperPath(child.Contour());
        const holes: Point2D[][] = [];
        for (const sub of child.Childs()) {
          if (sub.IsHole()) {
            holes.push(fromClipperPath(sub.Contour()));
            collect(sub);
          }
        }
        if (outer.length >= 3) out.push({ outer, holes });
      }
    }
  };
  collect(polyTree);
  void CLIPPER_SCALE;
  return out;
}

function buildTapeRibbonAndChips(runs: TapeRun[], zBaseMm: number): {
  baseGeo: THREE.BufferGeometry;
  chipTransforms: { x: number; y: number; angleRad: number }[];
} {
  const basePos: number[] = [];
  const baseNorm: number[] = [];
  const chipTransforms: { x: number; y: number; angleRad: number }[] = [];

  const halfW = (LIQUID_ACRYLIC_CONSTANTS.tapeWidthMm * 0.5) * MM_TO_M;
  const z0 = zBaseMm * MM_TO_M;
  const pcbHeightMm = 1.2;
  const zTop = (zBaseMm + pcbHeightMm) * MM_TO_M;
  const pitchMm = LIQUID_ACRYLIC_CONSTANTS.tapeLedPitchMm; // 8 mm between diodes

  for (const run of runs) {
    const pts = run.points;
    if (pts.length < 2) continue;

    // 1. Place SMD chips every 8 mm along run (dedup close junction overlaps)
    let distToNextChip = pitchMm * 0.5;
    let accum = 0;

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const segLenMm = Math.hypot(b.x - a.x, b.y - a.y);
      if (segLenMm < 1e-3) continue;

      const angleRad = Math.atan2(b.y - a.y, b.x - a.x);
      while (accum + segLenMm >= distToNextChip) {
        const t = (distToNextChip - accum) / segLenMm;
        const cx = a.x + (b.x - a.x) * t;
        const cy = a.y + (b.y - a.y) * t;

        let tooClose = false;
        for (const existing of chipTransforms) {
          if (Math.hypot(existing.x - cx, existing.y - cy) < pitchMm * 0.72) {
            tooClose = true;
            break;
          }
        }
        if (!tooClose) {
          chipTransforms.push({ x: cx, y: cy, angleRad });
        }
        distToNextChip += pitchMm;
      }
      accum += segLenMm;
    }

    // 2. Smooth miter-joined ribbon vertices (eliminates sawtooth corner artifacts)
    const segNormals: { nx: number; ny: number }[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const dx = pts[i + 1].x - pts[i].x;
      const dy = pts[i + 1].y - pts[i].y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) {
        segNormals.push({ nx: 0, ny: 1 });
      } else {
        segNormals.push({ nx: -dy / len, ny: dx / len });
      }
    }

    const leftPts: { x: number; y: number }[] = [];
    const rightPts: { x: number; y: number }[] = [];

    for (let i = 0; i < pts.length; i++) {
      let nx = 0;
      let ny = 0;
      let scale = 1;

      if (i === 0) {
        nx = segNormals[0].nx;
        ny = segNormals[0].ny;
      } else if (i === pts.length - 1) {
        nx = segNormals[segNormals.length - 1].nx;
        ny = segNormals[segNormals.length - 1].ny;
      } else {
        const n0 = segNormals[i - 1];
        const n1 = segNormals[i];
        const mx = n0.nx + n1.nx;
        const my = n0.ny + n1.ny;
        const mLen = Math.hypot(mx, my);
        if (mLen < 1e-4) {
          nx = n1.nx;
          ny = n1.ny;
        } else {
          nx = mx / mLen;
          ny = my / mLen;
          const dot = nx * n1.nx + ny * n1.ny;
          scale = Math.min(1.4, 1 / Math.max(0.5, dot));
        }
      }

      const px = pts[i].x * MM_TO_M;
      const py = pts[i].y * MM_TO_M;
      const off = halfW * scale;
      leftPts.push({ x: px + nx * off, y: py + ny * off });
      rightPts.push({ x: px - nx * off, y: py - ny * off });
    }

    for (let i = 0; i < pts.length - 1; i++) {
      const aL = leftPts[i];
      const aR = rightPts[i];
      const bL = leftPts[i + 1];
      const bR = rightPts[i + 1];

      basePos.push(
        aR.x, aR.y, zTop, bR.x, bR.y, zTop, bL.x, bL.y, zTop,
        aR.x, aR.y, zTop, bL.x, bL.y, zTop, aL.x, aL.y, zTop
      );
      for (let k = 0; k < 6; k++) baseNorm.push(0, 0, 1);

      const n = segNormals[i];
      basePos.push(
        aL.x, aL.y, z0, bL.x, bL.y, z0, bL.x, bL.y, zTop,
        aL.x, aL.y, z0, bL.x, bL.y, zTop, aL.x, aL.y, zTop
      );
      for (let k = 0; k < 6; k++) baseNorm.push(n.nx, n.ny, 0);

      basePos.push(
        bR.x, bR.y, z0, aR.x, aR.y, z0, aR.x, aR.y, zTop,
        bR.x, bR.y, z0, aR.x, aR.y, zTop, bR.x, bR.y, zTop
      );
      for (let k = 0; k < 6; k++) baseNorm.push(-n.nx, -n.ny, 0);
    }
  }

  const baseGeo = new THREE.BufferGeometry();
  baseGeo.setAttribute('position', new THREE.Float32BufferAttribute(basePos, 3));
  baseGeo.setAttribute('normal', new THREE.Float32BufferAttribute(baseNorm, 3));

  return { baseGeo, chipTransforms };
}

export class SignViewport3D {
  private container: HTMLElement;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private controls: OrbitControls;

  private frameGroup = new THREE.Group();
  private backGroup = new THREE.Group();
  private sideGroup = new THREE.Group();
  private faceGroup = new THREE.Group();
  private ledsGroup = new THREE.Group();
  private tapeGroup = new THREE.Group();
  private thinWarnGroup = new THREE.Group();
  private wiresGroup = new THREE.Group();
  private explodeGuidesGroup = new THREE.Group();

  private explodeTarget = 0;
  private explodeCurrent = 0;
  private explodeStepM = 0.14;
  private lastDepthM = 0.04;

  private nova1WGeos: LoadedLedGeometries | null = null;

  private backMat = new THREE.MeshStandardMaterial({
    color: 0x6b7280,
    roughness: 0.85,
    metalness: 0.05,
  });

  private sideMat = new THREE.MeshStandardMaterial({
    color: 0x231f20,
    roughness: 0.35,
    metalness: 0.35,
    side: THREE.DoubleSide,
  });

  private faceMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.16,
    metalness: 0.0,
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  private ledBodyMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.35,
    metalness: 0.05,
  });

  private ledLensMat = new THREE.MeshStandardMaterial({
    color: 0xdbeafe,
    emissive: new THREE.Color(0xf0f7ff),
    emissiveIntensity: 3.4,
    roughness: 0.12,
    metalness: 0.05,
  });

  private tapeBodyMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.45,
    metalness: 0.1,
  });

  private tapeEmitMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: new THREE.Color(0xfef08a),
    emissiveIntensity: 3.0,
    roughness: 0.2,
  });

  private thinWarnMat = new THREE.MeshBasicMaterial({
    color: 0xef4444,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  private frameMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.45,
    metalness: 0.75,
  });

  private ambientLight: THREE.AmbientLight;
  private keyLight: THREE.DirectionalLight;
  private rimLight: THREE.DirectionalLight;
  private gridHelper: THREE.GridHelper;
  private rafId = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x181b21);

    const w = container.clientWidth || 800;
    const h = container.clientHeight || 600;
    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.01, 50);
    this.camera.position.set(0.35, 0.32, 1.35);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    container.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.target.set(0, 0.17, 0.04);

    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.45);
    this.scene.add(this.ambientLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 1.4);
    this.keyLight.position.set(1.5, 2.5, 2.5);
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0xe5e7eb, 0.55);
    this.rimLight.position.set(-2.0, 1.0, -1.5);
    this.scene.add(this.rimLight);

    this.gridHelper = new THREE.GridHelper(6, 30, 0x3a3f4a, 0x262a33);
    this.gridHelper.position.y = -0.02;
    this.scene.add(this.gridHelper);

    this.scene.add(this.frameGroup);
    this.scene.add(this.backGroup);
    this.scene.add(this.sideGroup);
    this.scene.add(this.ledsGroup);
    this.scene.add(this.tapeGroup);
    this.scene.add(this.thinWarnGroup);
    this.scene.add(this.wiresGroup);
    this.scene.add(this.faceGroup);
    this.scene.add(this.explodeGuidesGroup);

    window.addEventListener('resize', this.onResize);
    this.animate();
  }

  private async loadSingleGlb(
    loader: GLTFLoader,
    url: string,
    fallbackLenM: number
  ): Promise<LoadedLedGeometries> {
    const gltf = await loader.loadAsync(url);
    gltf.scene.updateMatrixWorld(true);

    const bodyParts: THREE.BufferGeometry[] = [];
    const lensParts: THREE.BufferGeometry[] = [];

    gltf.scene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        const geo = mesh.geometry.clone();
        geo.applyMatrix4(mesh.matrixWorld);
        const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
        const name = (mesh.name || '').toLowerCase();
        const parentName = (mesh.parent?.name || '').toLowerCase();
        const matName =
          !Array.isArray(mesh.material) && mesh.material?.name
            ? mesh.material.name.toLowerCase()
            : '';

        if (
          name.includes('light') ||
          parentName.includes('light') ||
          matName.includes('light')
        ) {
          lensParts.push(nonIndexed);
        } else {
          bodyParts.push(nonIndexed);
        }
      }
    });

    const body =
      bodyParts.length > 0
        ? (mergeGeometries(bodyParts, false) ?? bodyParts[0])
        : new THREE.BoxGeometry(fallbackLenM, 0.006, 0.016).translate(0, 0.003, 0);

    const lens =
      lensParts.length > 0
        ? (mergeGeometries(lensParts, false) ?? lensParts[0])
        : new THREE.SphereGeometry(0.006, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.5).translate(
            0,
            0.006,
            0
          );

    return { body, lens };
  }

  async loadLedModels(): Promise<void> {
    const loader = new GLTFLoader();
    this.nova1WGeos = await this.loadSingleGlb(loader, './assets/nova1W.glb', 0.0275);
  }

  private clearGroup(group: THREE.Group) {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      if ((child as THREE.Mesh).geometry && !(child instanceof THREE.InstancedMesh)) {
        (child as THREE.Mesh).geometry.dispose();
      }
      if (child instanceof THREE.InstancedMesh) {
        child.dispose();
      }
    }
  }

  rebuildSign(
    letters: LetterContourGroup[],
    placements: LetterPlacementResult[],
    totalBounds: RectBounds,
    config: SignConfig
  ) {
    this.clearGroup(this.frameGroup);
    this.clearGroup(this.backGroup);
    this.clearGroup(this.sideGroup);
    this.clearGroup(this.faceGroup);
    this.clearGroup(this.ledsGroup);
    this.clearGroup(this.tapeGroup);
    this.clearGroup(this.thinWarnGroup);
    this.clearGroup(this.wiresGroup);
    this.clearGroup(this.explodeGuidesGroup);

    const signH = Math.max(0.1, (totalBounds.maxY - totalBounds.minY) * MM_TO_M);
    this.lastDepthM = config.depthMm * MM_TO_M;
    this.explodeStepM = Math.max(0.085, this.lastDepthM * 2.2, Math.min(0.26, signH * 0.35));

    this.applyVisualSettings(config);

    // 1. Build Liquid Acrylic 3D letters separated into back, side/rim, and front acrylic layers
    for (const letter of letters) {
      const backShapes = letter.innerShapes.length > 0 ? letter.innerShapes : letter.shapes;
      const backGeo = buildSlabGeometry(backShapes, 0.1, BACK_THICKNESS_MM);
      this.backGroup.add(new THREE.Mesh(backGeo, this.backMat));

      const wallTopMm = Math.max(BACK_THICKNESS_MM, config.depthMm - ACRYLIC_THICKNESS_MM);
      const sideGeo = buildSideWallGeometry(letter.shapes, 0, wallTopMm);
      this.sideGroup.add(new THREE.Mesh(sideGeo, this.sideMat));

      const rimShapes = buildAluminumRimShapes(letter.shapes, letter.innerShapes);
      if (rimShapes.length > 0) {
        const rimGeo = buildSlabGeometry(rimShapes, wallTopMm, config.depthMm);
        this.sideGroup.add(new THREE.Mesh(rimGeo, this.sideMat));
      } else {
        const topSideGeo = buildSideWallGeometry(letter.shapes, wallTopMm, config.depthMm);
        this.sideGroup.add(new THREE.Mesh(topSideGeo, this.sideMat));
      }

      if (letter.innerShapes.length > 0) {
        const faceGeo = buildSlabGeometry(
          letter.innerShapes,
          wallTopMm,
          config.depthMm - 0.15
        );
        const faceMesh = new THREE.Mesh(faceGeo, this.faceMat);
        faceMesh.renderOrder = 2;
        this.faceGroup.add(faceMesh);
      }
    }

    // 2. Build InstancedMeshes for single-LED Nova 1W
    const allLeds = placements.flatMap((p) => p.leds);
    if (allLeds.length > 0 && this.nova1WGeos) {
      const bodyInst = new THREE.InstancedMesh(
        this.nova1WGeos.body,
        this.ledBodyMat,
        allLeds.length
      );
      const lensInst = new THREE.InstancedMesh(
        this.nova1WGeos.lens,
        this.ledLensMat,
        allLeds.length
      );

      const dummy = new THREE.Object3D();
      const rotX90 = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(1, 0, 0),
        Math.PI * 0.5
      );
      const rotZ = new THREE.Quaternion();
      const zMount = BACK_THICKNESS_MM * MM_TO_M;

      for (let i = 0; i < allLeds.length; i++) {
        const led = allLeds[i];
        rotZ.setFromAxisAngle(new THREE.Vector3(0, 0, 1), led.angleRad);
        dummy.position.set(led.x * MM_TO_M, led.y * MM_TO_M, zMount);
        dummy.quaternion.copy(rotZ).multiply(rotX90);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        bodyInst.setMatrixAt(i, dummy.matrix);
        lensInst.setMatrixAt(i, dummy.matrix);
      }
      bodyInst.instanceMatrix.needsUpdate = true;
      lensInst.instanceMatrix.needsUpdate = true;
      this.ledsGroup.add(bodyInst, lensInst);
    }

    // 3. Build 12 mm LED Tape runs with SMD diodes spaced every 8 mm
    const allRuns = placements.flatMap((p) => p.tapeRuns);
    if (allRuns.length > 0) {
      const { baseGeo, chipTransforms } = buildTapeRibbonAndChips(allRuns, BACK_THICKNESS_MM);
      this.tapeGroup.add(new THREE.Mesh(baseGeo, this.tapeBodyMat));

      if (chipTransforms.length > 0) {
        const chipGeo = new THREE.BoxGeometry(0.0032, 0.0052, 0.0011);
        const chipInst = new THREE.InstancedMesh(
          chipGeo,
          this.tapeEmitMat,
          chipTransforms.length
        );
        const dummy = new THREE.Object3D();
        const rotZ = new THREE.Quaternion();
        const zChip = (BACK_THICKNESS_MM + 1.75) * MM_TO_M;

        for (let i = 0; i < chipTransforms.length; i++) {
          const ch = chipTransforms[i];
          rotZ.setFromAxisAngle(new THREE.Vector3(0, 0, 1), ch.angleRad);
          dummy.position.set(ch.x * MM_TO_M, ch.y * MM_TO_M, zChip);
          dummy.quaternion.copy(rotZ);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          chipInst.setMatrixAt(i, dummy.matrix);
        }
        chipInst.instanceMatrix.needsUpdate = true;
        this.tapeGroup.add(chipInst);
      }
    }

    // 4. Highlight regions narrower than 13.2 mm in red
    const thinShapes = placements.flatMap((p) => p.tooThinRegions);
    if (thinShapes.length > 0) {
      const warnGeo = buildSlabGeometry(
        thinShapes,
        BACK_THICKNESS_MM + 0.5,
        config.depthMm - 0.5
      );
      const warnMesh = new THREE.Mesh(warnGeo, this.thinWarnMat);
      warnMesh.renderOrder = 3;
      this.thinWarnGroup.add(warnMesh);
    }

    // 5. Build Wire segments between modules
    const normalWirePts: number[] = [];
    const longWirePts: number[] = [];
    const wireZ = (BACK_THICKNESS_MM + 1.5) * MM_TO_M;

    for (const pl of placements) {
      for (const w of pl.wires) {
        const arr = w.exceedsWireLimit ? longWirePts : normalWirePts;
        arr.push(
          w.from.x * MM_TO_M, w.from.y * MM_TO_M, wireZ,
          w.to.x * MM_TO_M, w.to.y * MM_TO_M, wireZ
        );
      }
    }

    if (normalWirePts.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(normalWirePts, 3));
      this.wiresGroup.add(
        new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x38bdf8 }))
      );
    }
    if (longWirePts.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(longWirePts, 3));
      this.wiresGroup.add(
        new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xf97316 }))
      );
    }

    // 6. Build procedural multi-line/vector-fitted metal frame behind letters (20x20 mm profile)
    const framePlan = computeFramePlan(letters, totalBounds, true);
    if (framePlan.rails.length > 0) {
      const profileM = 0.02;
      const frameZ = -profileM * 0.5;

      for (const rail of framePlan.rails) {
        const railGeo = new THREE.BoxGeometry(rail.widthMm * MM_TO_M, profileM, profileM);
        const mesh = new THREE.Mesh(railGeo, this.frameMat);
        mesh.position.set(rail.centerX * MM_TO_M, rail.y * MM_TO_M, frameZ);
        this.frameGroup.add(mesh);
      }

      for (const strut of framePlan.struts) {
        const strutGeo = new THREE.BoxGeometry(profileM, strut.heightMm * MM_TO_M, profileM);
        const mesh = new THREE.Mesh(strutGeo, this.frameMat);
        mesh.position.set(strut.x * MM_TO_M, strut.centerY * MM_TO_M, frameZ);
        this.frameGroup.add(mesh);
      }
    }

    // 7. Build corner dashed guide lines for exploded view
    const gx0 = totalBounds.minX * MM_TO_M;
    const gx1 = totalBounds.maxX * MM_TO_M;
    const gy0 = totalBounds.minY * MM_TO_M;
    const gy1 = totalBounds.maxY * MM_TO_M;
    if (gx1 > gx0 && gy1 > gy0) {
      const zBack = -2.65 * this.explodeStepM - 0.015;
      const zFront = 1.15 * this.explodeStepM + this.lastDepthM;
      const guidePts = [
        gx0, gy0, zBack, gx0, gy0, zFront,
        gx1, gy0, zBack, gx1, gy0, zFront,
        gx1, gy1, zBack, gx1, gy1, zFront,
        gx0, gy1, zBack, gx0, gy1, zFront,
      ];
      const guideGeo = new THREE.BufferGeometry();
      guideGeo.setAttribute('position', new THREE.Float32BufferAttribute(guidePts, 3));
      const guideMat = new THREE.LineDashedMaterial({
        color: 0xcc0000,
        dashSize: 0.014,
        gapSize: 0.01,
        transparent: true,
        opacity: 0.45,
      });
      const guideLines = new THREE.LineSegments(guideGeo, guideMat);
      guideLines.computeLineDistances();
      this.explodeGuidesGroup.add(guideLines);
    }

    this.applyExplodePositions();
  }

  applyVisualSettings(config: SignConfig) {
    this.sideMat.color.set(config.sideColor);
    this.faceMat.color.set(config.faceColor);
    this.frameMat.color.set(config.frameColor);

    const alpha = Math.max(0.0, Math.min(1.0, 1 - config.xrayOpacity / 100));
    this.faceMat.opacity = alpha;
    this.faceMat.visible = alpha > 0.02;

    if (config.ledsOn) {
      this.scene.background = new THREE.Color(0x181b21);
      this.ambientLight.intensity = 0.35;
      this.keyLight.intensity = 1.0;
      this.ledLensMat.emissive.set(config.faceColor).lerp(new THREE.Color(0xffffff), 0.65);
      this.ledLensMat.emissiveIntensity = 3.5;
      this.tapeEmitMat.emissiveIntensity = 3.0;
      this.faceMat.emissive.set(config.faceColor);
      this.faceMat.emissiveIntensity = 0.55;
    } else {
      this.scene.background = new THREE.Color(0xecedf0);
      this.ambientLight.intensity = 0.75;
      this.keyLight.intensity = 1.65;
      this.ledLensMat.emissiveIntensity = 0;
      this.tapeEmitMat.emissiveIntensity = 0;
      this.faceMat.emissiveIntensity = 0;
    }

    this.ledsGroup.visible = config.showLedsAndTape;
    this.tapeGroup.visible = config.showLedsAndTape;
    this.wiresGroup.visible = config.showWires && config.showLedsAndTape;
    this.frameGroup.visible = config.showFrame;
    this.explodeTarget = Math.max(0, Math.min(1, config.explodePct / 100));
  }

  private applyExplodePositions() {
    const t = this.explodeCurrent;
    const s = this.explodeStepM;
    this.faceGroup.position.z = 1.15 * s * t;
    this.sideGroup.position.z = 0;
    this.thinWarnGroup.position.z = 0;
    this.ledsGroup.position.z = -0.85 * s * t;
    this.tapeGroup.position.z = -0.85 * s * t;
    this.wiresGroup.position.z = -0.85 * s * t;
    this.backGroup.position.z = -1.75 * s * t;
    this.frameGroup.position.z = -2.65 * s * t;

    this.explodeGuidesGroup.visible = t > 0.02;
    this.explodeGuidesGroup.scale.z = Math.max(0.001, t);
  }

  fitCamera(
    totalBounds: { minX: number; minY: number; maxX: number; maxY: number },
    depthMm: number,
    frontOnly = false,
    exploded = false
  ) {
    const w = Math.max(0.2, (totalBounds.maxX - totalBounds.minX) * MM_TO_M);
    const h = Math.max(0.15, (totalBounds.maxY - totalBounds.minY) * MM_TO_M);
    const cx = ((totalBounds.minX + totalBounds.maxX) * 0.5) * MM_TO_M;
    const cy = ((totalBounds.minY + totalBounds.maxY) * 0.5) * MM_TO_M;
    const cz = exploded ? -0.45 * this.explodeStepM : (depthMm * 0.5) * MM_TO_M;

    const tanHalfFov = Math.tan((this.camera.fov * Math.PI) / 360);
    const distV = (h * 0.72) / tanHalfFov;
    const distH = (w * 0.62) / (tanHalfFov * Math.max(0.5, this.camera.aspect));
    const dist = Math.max(0.6, distV, distH) * (exploded ? 1.25 : 1.0);

    this.controls.target.set(cx, cy, cz);
    if (frontOnly && !exploded) {
      this.camera.position.set(cx, cy, cz + dist);
    } else if (exploded) {
      this.camera.position.set(cx + dist * 0.62, cy + dist * 0.24, cz + dist * 0.76);
    } else {
      this.camera.position.set(cx + dist * 0.24, cy + dist * 0.2, cz + dist * 0.94);
    }
    this.controls.update();
  }

  private onResize = () => {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private animate = () => {
    this.rafId = requestAnimationFrame(this.animate);
    const diff = this.explodeTarget - this.explodeCurrent;
    if (Math.abs(diff) > 0.001) {
      this.explodeCurrent += diff * 0.16;
      if (Math.abs(this.explodeTarget - this.explodeCurrent) <= 0.002) {
        this.explodeCurrent = this.explodeTarget;
      }
      this.applyExplodePositions();
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  dispose() {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    this.renderer.dispose();
  }
}
