/**
 * Minimal orbit control for the Live Cube view: drag to orbit the viewing camera around the cube,
 * wheel (or pinch) to change the distance. It moves only the camera, never the cube.
 */
import { type PerspectiveCamera, Spherical, Vector3 } from './three';

export class OrbitView {
  private readonly spherical = new Spherical();
  private readonly home: Spherical;
  private drag: { id: number; x: number; y: number } | null = null;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private pinch = 0;
  private readonly el: HTMLElement;
  private readonly camera: PerspectiveCamera;
  private readonly min: number;
  private readonly max: number;

  constructor(camera: PerspectiveCamera, el: HTMLElement, min = 6, max = 25) {
    this.camera = camera;
    this.el = el;
    this.min = min;
    this.max = max;
    this.spherical.setFromVector3(camera.position);
    this.home = this.spherical.clone();
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onUp);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    this.apply();
  }

  private apply() {
    this.spherical.radius = Math.min(this.max, Math.max(this.min, this.spherical.radius));
    this.spherical.phi = Math.min(Math.PI - 0.05, Math.max(0.05, this.spherical.phi));
    this.camera.position.setFromSpherical(this.spherical);
    this.camera.lookAt(new Vector3(0, 0, 0));
  }

  private onDown = (e: PointerEvent) => {
    this.el.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 1) this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    else this.drag = null;
  };

  private onMove = (e: PointerEvent) => {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinch) this.zoom(this.pinch / d);
      this.pinch = d;
      return;
    }
    if (!this.drag || this.drag.id !== e.pointerId) return;
    const h = this.el.clientHeight || 1;
    this.spherical.theta -= ((e.clientX - this.drag.x) / h) * Math.PI;
    this.spherical.phi -= ((e.clientY - this.drag.y) / h) * Math.PI;
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    this.apply();
  };

  private onUp = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    this.pinch = 0;
    if (this.drag?.id === e.pointerId) this.drag = null;
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.zoom(Math.exp(e.deltaY * 0.001));
  };

  private zoom(k: number) {
    this.spherical.radius *= k;
    this.apply();
  }

  /** Back to the straight-on view. */
  reset(): void {
    this.spherical.copy(this.home);
    this.apply();
  }

  dispose(): void {
    this.el.removeEventListener('pointerdown', this.onDown);
    this.el.removeEventListener('pointermove', this.onMove);
    this.el.removeEventListener('pointerup', this.onUp);
    this.el.removeEventListener('pointercancel', this.onUp);
    this.el.removeEventListener('wheel', this.onWheel);
  }
}
