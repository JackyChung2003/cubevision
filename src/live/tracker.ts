/**
 * Live Cube tracking over time (worker side, pure TypeScript).
 *
 *   LiveTracker  per frame: follow the cube from the current pose (trackPose) when there is one,
 *                otherwise (and every few frames, to check) find a face with upstream's detector
 *                (FaceFollower) and estimate the pose from it (estimatePose).
 *   PoseFilter   turns per-frame measurements into the displayed pose: needs two agreeing
 *                constrained measurements to start, rejects sudden jumps unless they are confirmed,
 *                smooths with quaternion slerp, and keeps the last reliable pose (marked stale)
 *                when the cube is lost. It never touches the logical cube state.
 */
import { type CubeState, FACES } from '../../upstream/rubik_solver/src/core/cube';
import type { FaceReading, RGBAImage } from '../../upstream/rubik_solver/src/vision/detect';
import { FaceFollower } from '../../upstream/rubik_solver/src/vision/follow';
import { type PoseEstimate, type PoseQuality, estimatePose, trackPose } from './estimate';
import { HALF, displayRotation } from './geometry';
import { type Mat3, type Quat, type Vec3, matToQuat, quatAngleDeg, quatSlerp, quatToMat, rotationAngleDeg } from './math';
import { type Intrinsics, type Point, type Pose, project } from './pose';

export type TrackStatus = 'no-cube' | 'searching' | 'tracking' | 'stale' | 'ambiguous';

export type TrackingEventKind = 'acquired' | 'lost' | 'reacquired' | 'ambiguous' | 'jump-rejected' | 'jump-accepted' | 'state-mismatch' | 'corrected' | 'state-loaded' | 'reset';

export interface TrackingEvent {
  kind: TrackingEventKind;
  /** Frame timestamp (ms, the page's performance.now() at capture). */
  t: number;
  detail: string;
}

export interface FilterOutput {
  status: TrackStatus;
  /** Filtered pose (camera frame) and the displayed orientation (Three.js frame), or null. */
  pose: Pose | null;
  displayQuat: Quat | null;
  /** When the displayed pose was last updated by a measurement. */
  lastValidAt: number | null;
  events: TrackingEvent[];
}

const LOST_AFTER_MS = 400;

export class PoseFilter {
  private q: Quat | null = null;
  private pose: Pose | null = null;
  private lastValidAt: number | null = null;
  private status: TrackStatus = 'searching';
  private pending: { q: Quat; t: number }[] = [];
  private ambiguousSince: number | null = null;

  reset(): void {
    this.q = null;
    this.pose = null;
    this.lastValidAt = null;
    this.status = 'searching';
    this.pending = [];
    this.ambiguousSince = null;
  }

  current(): Pose | null {
    return this.pose;
  }

  lastValid(): number | null {
    return this.lastValidAt;
  }

  /** Feed one frame's measurement (null: no cube found this frame). */
  update(est: PoseEstimate | null, t: number): FilterOutput {
    const events: TrackingEvent[] = [];
    const emit = (kind: TrackingEventKind, detail: string) => events.push({ kind, t, detail });
    const usable = est?.pose && (est.quality === 'constrained' || est.quality === 'estimated') ? est : null;
    if (usable) {
      this.ambiguousSince = null;
      const qm = matToQuat(displayRotation(usable.pose!.R));
      if (!this.q) {
        // start only from two agreeing constrained measurements
        if (usable.quality === 'constrained') {
          this.pending = this.pending.filter((p) => t - p.t < 500);
          if (this.pending.some((p) => quatAngleDeg(p.q, qm) < 15)) {
            this.accept(usable.pose!, qm, t, 1);
            this.pending = [];
            emit('acquired', `pose found (${usable.evidence.join('; ')})`);
          } else this.pending.push({ q: qm, t });
        }
      } else {
        const dt = Math.max(1, t - (this.lastValidAt ?? t));
        const jump = quatAngleDeg(this.q, qm);
        // a hand turns a cube at a few hundred degrees per second at most
        const allowed = 35 + 0.6 * dt;
        if (jump > allowed) {
          this.pending = this.pending.filter((p) => t - p.t < 600 && quatAngleDeg(p.q, qm) < 15);
          this.pending.push({ q: qm, t });
          if (usable.quality === 'constrained' && this.pending.length >= 3) {
            this.accept(usable.pose!, qm, t, 1);
            this.pending = [];
            emit('jump-accepted', `orientation changed by ${jump.toFixed(0)}°, confirmed by 3 frames`);
          } else if (this.pending.length === 1) emit('jump-rejected', `ignored a ${jump.toFixed(0)}° jump in ${dt.toFixed(0)} ms until it is confirmed`);
        } else {
          this.pending = [];
          const wasStale = this.status === 'stale' || this.status === 'ambiguous';
          const tau = usable.quality === 'constrained' ? 45 : 90;
          this.accept(usable.pose!, qm, t, 1 - Math.exp(-dt / tau));
          if (wasStale) emit('reacquired', `pose found again after ${(dt / 1000).toFixed(1)} s`);
        }
      }
    } else if (est?.pose && est.quality === 'ambiguous') {
      this.ambiguousSince ??= t;
      if (this.q && t - this.ambiguousSince > 300 && this.status === 'tracking') {
        this.status = 'ambiguous';
        emit('ambiguous', est.evidence.join('; '));
      }
    }
    if (this.q && this.lastValidAt !== null && t - this.lastValidAt > LOST_AFTER_MS && this.status === 'tracking') {
      this.status = 'stale';
      emit('lost', `no reliable pose for ${LOST_AFTER_MS} ms: showing the last one`);
    }
    if (!this.q) this.status = 'searching';
    return { status: this.status, pose: this.pose, displayQuat: this.q, lastValidAt: this.lastValidAt, events };
  }

  private accept(pose: Pose, qm: Quat, t: number, alpha: number) {
    this.q = this.q ? quatSlerp(this.q, qm, Math.min(1, Math.max(0, alpha))) : qm;
    // the filtered camera-frame rotation follows the displayed one (D·R ⇒ R = D·W)
    const W = quatToMat(this.q);
    const R: Mat3 = [W[0], W[1], W[2], -W[3], -W[4], -W[5], -W[6], -W[7], -W[8]];
    const a = this.pose ? Math.min(1, Math.max(0, alpha)) : 1;
    const tt: Vec3 = this.pose ? [this.pose.t[0] + (pose.t[0] - this.pose.t[0]) * a, this.pose.t[1] + (pose.t[1] - this.pose.t[1]) * a, this.pose.t[2] + (pose.t[2] - this.pose.t[2]) * a] : [...pose.t];
    this.pose = { R, t: tt };
    this.lastValidAt = t;
    this.status = 'tracking';
  }
}

export interface FrameOverlay {
  /** Face found by upstream's detector (square fit). */
  detected: Point[] | null;
  /** Refined outline of that face (perspective). */
  outline: Point[] | null;
  /** Sticker centroids used in the fit. */
  points: Point[];
  /** The cube's 12 edges projected with the frame's pose. */
  edges: [Point, Point][];
}

export interface FrameResult extends FilterOutput {
  /** This frame's measurement. */
  measurement: {
    method: 'detector' | 'follow' | 'none';
    quality: PoseQuality | null;
    rms: number | null;
    faceId: string | null;
    facesUsed: string[];
    correspondences: number;
    evidence: string[];
    stateMismatch: boolean;
  };
  overlay: FrameOverlay;
  timing: { detectMs: number; poseMs: number };
  /** The face upstream's detector reported, if it ran (for the colours shown). */
  colors: string[] | null;
}

const CORNERS: Vec3[] = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => [x * HALF, y * HALF, z * HALF] as Vec3)));
const EDGES: [number, number][] = [];
for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (CORNERS[i].filter((v, k) => v !== CORNERS[j][k]).length === 1) EDGES.push([i, j]);

export function cubeEdges(K: Intrinsics, pose: Pose): [Point, Point][] {
  const out: [Point, Point][] = [];
  for (const [a, b] of EDGES) {
    const pa = project(K, pose, CORNERS[a]);
    const pb = project(K, pose, CORNERS[b]);
    if (pa && pb) out.push([pa, pb]);
  }
  return out;
}

export class LiveTracker {
  private readonly follower = new FaceFollower();
  private readonly filter = new PoseFilter();
  private state: CubeState | null = null;
  private K: Intrinsics | null = null;
  private fovDeg = 60;
  private frameNo = 0;
  private mismatchFrames = 0;
  private mismatchReported = false;

  setState(state: CubeState | null): void {
    this.state = state && Object.fromEntries(FACES.map((f) => [f, [...state[f]]])) as CubeState;
    this.reset();
  }

  setFov(deg: number): void {
    this.fovDeg = deg;
    this.K = null;
  }

  reset(): void {
    this.filter.reset();
    this.follower.reset();
    this.mismatchFrames = 0;
    this.mismatchReported = false;
  }

  process(img: RGBAImage, t: number): FrameResult {
    if (!this.K || this.K.width !== img.width || this.K.height !== img.height) this.K = intrinsics(img, this.fovDeg);
    const K = this.K;
    this.frameNo++;
    const overlay: FrameOverlay = { detected: null, outline: null, points: [], edges: [] };
    let detectMs = 0;
    let poseMs = 0;
    let reading: FaceReading | null = null;
    let est: PoseEstimate | null = null;
    let method: FrameResult['measurement']['method'] = 'none';
    const events: TrackingEvent[] = [];
    const current = this.filter.current();
    const recent = current && this.filterRecent(t);
    if (this.state && current && recent) {
      const t0 = performance.now();
      est = trackPose(img, this.state, K, current);
      poseMs += performance.now() - t0;
      if (est) method = 'follow';
    }
    // the detector: when not following, and every 6th frame to check the followed pose
    if (!est || this.frameNo % 6 === 0) {
      const t0 = performance.now();
      reading = this.follower.detect(img, t);
      detectMs = performance.now() - t0;
      if (reading && this.state) {
        const t1 = performance.now();
        const fromFace = estimatePose(img, reading, this.state, K, { previous: current?.R ?? null });
        poseMs += performance.now() - t1;
        if (!est) {
          est = fromFace;
          method = 'detector';
        } else if (fromFace.quality === 'constrained' && fromFace.pose && rotationAngleDeg(fromFace.pose.R, est.pose!.R) > 20) {
          events.push({ kind: 'corrected', t, detail: `the detector disagreed with the followed pose by ${rotationAngleDeg(fromFace.pose.R, est.pose!.R).toFixed(0)}°: using the detector` });
          est = fromFace;
          method = 'detector';
        }
        // a face whose centre names it but whose pattern fits no rotation: the cube changed
        if (fromFace.stateMismatch && reading.found >= 8) this.mismatchFrames++;
        else if (!fromFace.stateMismatch) this.mismatchFrames = 0;
      }
      if (reading) overlay.detected = reading.corners;
    }
    if (est?.outline) overlay.outline = est.outline;
    if (est) overlay.points = est.centroids.filter((p): p is Point => !!p);
    if (this.mismatchFrames >= 5 && !this.mismatchReported) {
      this.mismatchReported = true;
      events.push({ kind: 'state-mismatch', t, detail: 'the face in view does not match the loaded cube: a layer was probably turned. Scan the cube again or correct it.' });
    }
    const out = this.filter.update(this.state ? est : null, t);
    if (est?.pose) overlay.edges = cubeEdges(K, est.pose);
    return {
      ...out,
      status: this.state ? out.status : 'no-cube',
      events: [...events, ...out.events],
      measurement: {
        method,
        quality: est?.quality ?? null,
        rms: est && Number.isFinite(est.rms) ? est.rms : null,
        faceId: est?.identity ? `${est.identity.face}${est.identity.k ? ` turned ${est.identity.k * 90}°` : ''}` : null,
        facesUsed: est?.facesUsed ?? [],
        correspondences: est?.correspondences ?? 0,
        evidence: est?.evidence ?? [],
        stateMismatch: this.mismatchReported,
      },
      overlay,
      timing: { detectMs, poseMs },
      colors: reading?.colors ?? null,
    };
  }

  private filterRecent(t: number): boolean {
    const last = this.filter.lastValid();
    return last !== null && t - last < 300;
  }
}

export function intrinsics(img: { width: number; height: number }, fovDeg: number): Intrinsics {
  const f = img.width / 2 / Math.tan((fovDeg * Math.PI) / 360);
  return { fx: f, fy: f, cx: img.width / 2, cy: img.height / 2, fovDeg, width: img.width, height: img.height };
}
