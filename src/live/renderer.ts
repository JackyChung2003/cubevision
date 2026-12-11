/**
 * The Live Cube's 3D cube (Three.js). The cubing.js viewer used elsewhere plays algorithms from a
 * solved or set-up cube; it has no input for an arbitrary 54-sticker state or a continuous
 * orientation, so the Live Cube has its own renderer:
 *
 *   - 26 separate cubies (a group each) on the integer lattice of the cube frame, so layer turns
 *     can later rotate a layer's cubies about a pivot;
 *   - every sticker's colour comes from the authoritative state (upstream CubeState), placed with
 *     upstream's facelet geometry (STICKERS): no second cube model;
 *   - the whole cube's orientation is one quaternion on the cube group (display frame, see
 *     geometry.ts), eased towards the latest target each frame;
 *   - mouse orbit / zoom move only the viewing camera (OrbitView); they never change the
 *     orientation or the state.
 */
import * as THREE from './three';
import { OrbitView } from './orbit';
import { type Color, type CubeState, FACES, STICKERS } from '../../upstream/rubik_solver/src/core/cube';
import type { Quat } from './math';

export const STICKER_HEX: Record<Color | 'unknown', number> = {
  W: 0xffffff,
  Y: 0xffd500,
  G: 0x009b48,
  B: 0x0046ad,
  R: 0xb71234,
  O: 0xff5800,
  unknown: 0x5a5a60,
};

const CUBIE = 0.94;
const STICKER = 0.8;

export interface StickerInfo {
  facelet: number;
  color: Color | 'unknown';
  /** World-space centre and outward normal (includes the cube's orientation). */
  position: [number, number, number];
  normal: [number, number, number];
}

/** The scene graph of the cube, without a WebGL renderer (usable in Node tests). */
export class CubeModel {
  readonly group = new THREE.Group();
  readonly cubies = new Map<string, THREE.Group>();
  private readonly stickers: THREE.Mesh[] = [];
  private readonly materials: Record<Color | 'unknown', THREE.MeshStandardMaterial>;
  private readonly bodyMaterial = new THREE.MeshStandardMaterial({ color: 0x141416, roughness: 0.6 });
  private readonly bodyGeometry = new THREE.BoxGeometry(CUBIE, CUBIE, CUBIE);
  private readonly stickerGeometry = new THREE.PlaneGeometry(STICKER, STICKER);

  constructor() {
    this.materials = Object.fromEntries(
      Object.entries(STICKER_HEX).map(([k, hex]) => [k, new THREE.MeshStandardMaterial({ color: hex, roughness: 0.45, side: THREE.FrontSide })]),
    ) as Record<Color | 'unknown', THREE.MeshStandardMaterial>;
    for (let x = -1; x <= 1; x++) {
      for (let y = -1; y <= 1; y++) {
        for (let z = -1; z <= 1; z++) {
          if (!x && !y && !z) continue;
          const cubie = new THREE.Group();
          cubie.position.set(x, y, z);
          cubie.add(new THREE.Mesh(this.bodyGeometry, this.bodyMaterial));
          cubie.userData.home = [x, y, z];
          this.cubies.set(`${x},${y},${z}`, cubie);
          this.group.add(cubie);
        }
      }
    }
    STICKERS.forEach((s, i) => {
      const cubie = this.cubies.get(s.pos.join(','))!;
      const mesh = new THREE.Mesh(this.stickerGeometry, this.materials.unknown);
      const n = new THREE.Vector3(...s.normal);
      mesh.position.copy(n.clone().multiplyScalar(CUBIE / 2 + 0.002));
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      mesh.userData.facelet = i;
      mesh.userData.color = 'unknown';
      cubie.add(mesh);
      this.stickers[i] = mesh;
    });
  }

  /** Colour all 54 stickers from `state`; null shows every sticker as unknown (grey). */
  setState(state: CubeState | null): void {
    this.stickers.forEach((mesh, i) => {
      const color: Color | 'unknown' = state ? state[FACES[Math.floor(i / 9)]][i % 9] : 'unknown';
      mesh.material = this.materials[color];
      mesh.userData.color = color;
    });
  }

  setOrientation(q: Quat): void {
    this.group.quaternion.set(q[0], q[1], q[2], q[3]);
  }

  /** Every sticker's facelet, colour and world-space placement (for checks and tests). */
  stickerInfo(): StickerInfo[] {
    this.group.updateMatrixWorld(true);
    return this.stickers.map((mesh) => {
      const p = new THREE.Vector3();
      mesh.getWorldPosition(p);
      const n = new THREE.Vector3(0, 0, 1).applyQuaternion(mesh.getWorldQuaternion(new THREE.Quaternion()));
      return { facelet: mesh.userData.facelet as number, color: mesh.userData.color as Color | 'unknown', position: [p.x, p.y, p.z], normal: [n.x, n.y, n.z] };
    });
  }

  dispose(): void {
    this.bodyGeometry.dispose();
    this.stickerGeometry.dispose();
    this.bodyMaterial.dispose();
    Object.values(this.materials).forEach((m) => m.dispose());
  }
}

/** The cube's default display: white top, green front, turned so three faces show. */
export const PRESENTATION: Quat = (() => {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.45, -0.6, 0, 'XYZ'));
  return [q.x, q.y, q.z, q.w];
})();

export class CubeRenderer {
  readonly model = new CubeModel();
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  private readonly controls: OrbitView;
  private readonly resize: ResizeObserver;
  private frame = 0;
  private target = new THREE.Quaternion();
  private lastT = 0;
  private frames: number[] = [];
  /** Easing time constant for the displayed orientation (ms); 0 = jump. */
  smoothingMs = 60;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(-3, 5, 8);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.5);
    fill.position.set(4, -2, 3);
    this.scene.add(fill);
    this.scene.add(this.model.group);
    this.camera.position.set(0, 0, 11);
    this.controls = new OrbitView(this.camera, canvas, 6, 25);
    this.setTarget(PRESENTATION, true);
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(canvas.parentElement ?? canvas);
    this.fit();
    const loop = (t: number) => {
      this.frame = requestAnimationFrame(loop);
      this.draw(t);
    };
    this.frame = requestAnimationFrame(loop);
  }

  private fit() {
    const el = this.canvas.parentElement ?? this.canvas;
    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private draw(t: number) {
    const dt = this.lastT ? t - this.lastT : 16;
    this.lastT = t;
    this.frames.push(t);
    while (this.frames.length && t - this.frames[0] > 1000) this.frames.shift();
    const q = this.model.group.quaternion;
    if (this.smoothingMs <= 0) q.copy(this.target);
    else q.slerp(this.target, 1 - Math.exp(-dt / this.smoothingMs));
    this.renderer.render(this.scene, this.camera);
  }

  /** Orientation to show (display frame). `jump` skips easing. */
  setTarget(q: Quat, jump = false): void {
    this.target.set(q[0], q[1], q[2], q[3]);
    if (jump) this.model.group.quaternion.copy(this.target);
  }

  /** Back to the straight-on view: the webcam's point of view. */
  resetView(): void {
    this.controls.reset();
  }

  /** Measured rendering rate over the last second. */
  fps(): number {
    return this.frames.length > 1 ? ((this.frames.length - 1) * 1000) / (this.frames[this.frames.length - 1] - this.frames[0]) : 0;
  }

  /** Stop drawing (the tab is hidden). */
  pause(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  resume(): void {
    if (this.frame) return;
    this.lastT = 0;
    const loop = (t: number) => {
      this.frame = requestAnimationFrame(loop);
      this.draw(t);
    };
    this.frame = requestAnimationFrame(loop);
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.controls.dispose();
    this.model.dispose();
    this.renderer.dispose();
  }
}
