/**
 * Camera-independent scanning session: turns frames into timestamped face observations, combining
 * the stateless detector (or the guided fallback) with temporal stability. Runs in a Web Worker in
 * the app and directly in tests.
 */
import { type DetectorOptions, detectFace } from './detector';
import { centredGuide } from './guide';
import { sampleGuidedFace } from './guided';
import type { RgbaImage } from './image';
import { DEFAULT_STABILITY, FaceStabilizer, type StabilityOptions } from './stability';
import type { FaceObservation, ScanMode } from './types';

export interface ScanFrame {
  frameId: number;
  timestampMs: number;
  image: RgbaImage;
  mode: ScanMode;
  /** Guide size as a share of the shorter frame side (guided mode). */
  guideShare?: number;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class FaceScanner {
  private readonly stabilizer: FaceStabilizer;
  private readonly detectorOptions: Partial<DetectorOptions>;
  private lastMode: ScanMode | null = null;

  constructor(detectorOptions: Partial<DetectorOptions> = {}, stability: StabilityOptions = DEFAULT_STABILITY) {
    this.detectorOptions = detectorOptions;
    this.stabilizer = new FaceStabilizer(stability);
  }

  reset(): void {
    this.stabilizer.reset();
  }

  process(frame: ScanFrame): FaceObservation {
    const t0 = now();
    if (frame.mode !== this.lastMode) {
      this.stabilizer.reset();
      this.lastMode = frame.mode;
    }
    const { image } = frame;
    let status: FaceObservation['status'];
    let face: FaceObservation['face'];
    let reasons: string[];
    let stats: FaceObservation['stats'] = null;
    if (frame.mode === 'guided') {
      const guided = sampleGuidedFace(image, centredGuide(image.width, image.height, frame.guideShare), this.detectorOptions);
      face = guided.face;
      status = guided.face ? 'guided' : 'invalid-input';
      reasons = guided.error ? [guided.error] : [];
    } else {
      const r = detectFace(image, this.detectorOptions);
      status = r.status;
      face = r.face;
      reasons = r.reasons;
      stats = r.stats;
    }
    const counted = face && (status === 'detected' || status === 'guided');
    const stability = this.stabilizer.update({
      colors: counted ? face!.colors : null,
      corners: counted ? face!.geometry.corners : null,
      pitch: counted ? face!.geometry.pitch : 0,
      timestampMs: frame.timestampMs,
    });
    return {
      frameId: frame.frameId,
      timestampMs: frame.timestampMs,
      width: image.width,
      height: image.height,
      mode: frame.mode,
      status,
      face,
      reasons,
      stats,
      stability,
      processingMs: now() - t0,
    };
  }
}
