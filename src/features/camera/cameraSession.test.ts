import { describe, expect, it, vi } from 'vitest';
import { CameraSession, type MediaDevicesLike, type VideoLike } from './cameraSession';
import { type CameraSettings, DEFAULT_CAMERA_SETTINGS, buildAttempts } from './cameraSettings';
import { cameraKey, forgetKnownConfig, loadKnownConfig, saveKnownConfig } from './knownCameraConfigs';

class FakeTrack {
  readyState: MediaStreamTrackState = 'live';
  stopped = false;
  readonly id: string;
  private ended: (() => void)[] = [];
  constructor(id: string) {
    this.id = id;
  }
  stop() {
    this.stopped = true;
    this.readyState = 'ended';
  }
  getSettings() {
    return { width: 640, height: 480, frameRate: 30, deviceId: this.id };
  }
  get label() {
    return `cam-${this.id}`;
  }
  addEventListener(type: string, cb: () => void) {
    if (type === 'ended') this.ended.push(cb);
  }
  fireEnded() {
    this.readyState = 'ended';
    this.ended.forEach((cb) => cb());
  }
}

function fakeStream(id: string, frames = true) {
  const track = new FakeTrack(id);
  const stream = { id, frames, track, getTracks: () => [track], getVideoTracks: () => [track] };
  return stream as unknown as MediaStream & { track: FakeTrack; frames: boolean };
}

class FakeVideo implements VideoLike {
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  playCalls = 0;
  playFailures: string[] = [];
  private listeners = new Map<string, Set<() => void>>();
  private source: MediaProvider | null = null;
  assignments = 0;
  get srcObject() {
    return this.source;
  }
  set srcObject(v: MediaProvider | null) {
    this.assignments++;
    this.source = v;
    this.readyState = 0;
    this.videoWidth = 0;
    this.videoHeight = 0;
    const s = v as (MediaStream & { frames: boolean }) | null;
    if (s?.frames) {
      setTimeout(() => {
        if (this.source !== s) return;
        this.readyState = 4;
        this.videoWidth = 640;
        this.videoHeight = 480;
        this.listeners.get('loadedmetadata')?.forEach((l) => l());
      }, 1);
    }
  }
  play() {
    this.playCalls++;
    const fail = this.playFailures.shift();
    return fail ? Promise.reject(new DOMException('play failed', fail)) : Promise.resolve();
  }
  addEventListener(type: string, l: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(l);
  }
  removeEventListener(type: string, l: () => void) {
    this.listeners.get(type)?.delete(l);
  }
}

interface Pending {
  constraints: MediaStreamConstraints;
  resolve: (s: MediaStream) => void;
  reject: (e: unknown) => void;
}

/** getUserMedia whose calls are resolved manually; records concurrency. */
function manualMedia() {
  const calls: Pending[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const media: MediaDevicesLike = {
    getUserMedia: (constraints) =>
      new Promise<MediaStream>((resolve, reject) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        calls.push({
          constraints,
          resolve: (s) => {
            inFlight--;
            resolve(s);
          },
          reject: (e) => {
            inFlight--;
            reject(e);
          },
        });
      }),
  };
  return { media, calls, maxInFlight: () => maxInFlight };
}

/** getUserMedia driven by a script of outcomes. */
function scriptedMedia(outcomes: ((c: MediaStreamConstraints, n: number) => MediaStream | Error)[]) {
  const seen: MediaStreamConstraints[] = [];
  const media: MediaDevicesLike = {
    getUserMedia: async (c) => {
      seen.push(c);
      const out = outcomes[Math.min(seen.length - 1, outcomes.length - 1)](c, seen.length);
      if (out instanceof Error) throw out;
      return out;
    },
  };
  return { media, seen };
}

function session(media: MediaDevicesLike, video: FakeVideo, metadataTimeoutMs = 50) {
  return new CameraSession({ mediaDevices: () => media, isSecureContext: () => true, video: () => video, metadataTimeoutMs });
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  for (let i = 0; i < 10; i++) await tick();
};
const err = (name: string, message = name) => Object.assign(new Error(message), { name });

describe('CameraSession lifecycle', () => {
  it('starts with the preferred constraints, attaches and plays the stream', async () => {
    const video = new FakeVideo();
    const stream = fakeStream('a');
    const { media, seen } = scriptedMedia([() => stream]);
    const s = session(media, video);
    await s.start(DEFAULT_CAMERA_SETTINGS);
    const snap = s.getSnapshot();
    expect(snap.status).toBe('active');
    expect(snap.stage).toBe('live');
    expect(snap.notice).toBeNull();
    expect(video.srcObject).toBe(stream);
    expect(video.assignments).toBe(1);
    expect(video.playCalls).toBe(1);
    expect(seen).toHaveLength(1);
    expect(seen[0].audio).toBe(false);
    expect(snap.negotiated?.width).toBe(640);
    expect(snap.trackState).toBe('live');
  });

  it('skips a superseded start entirely when a newer one arrives first', async () => {
    const video = new FakeVideo();
    const m = manualMedia();
    const s = session(m.media, video);
    const first = s.start(DEFAULT_CAMERA_SETTINGS);
    const second = s.start({ ...DEFAULT_CAMERA_SETTINGS, resolution: '640x480' });
    await settle();
    expect(m.calls).toHaveLength(1);
    expect(((m.calls[0].constraints.video as MediaTrackConstraints).width as ConstrainULongRange).ideal).toBe(640);
    m.calls[0].resolve(fakeStream('b'));
    await Promise.all([first, second]);
    expect(s.getSnapshot().status).toBe('active');
  });

  it('never runs getUserMedia requests concurrently and keeps only the newest stream', async () => {
    const video = new FakeVideo();
    const m = manualMedia();
    const s = session(m.media, video);
    const first = s.start(DEFAULT_CAMERA_SETTINGS);
    await settle();
    expect(m.calls).toHaveLength(1);
    const second = s.start({ ...DEFAULT_CAMERA_SETTINGS, resolution: '640x480' });
    await settle();
    // the second request waits until the first one has settled
    expect(m.calls).toHaveLength(1);
    expect(s.getSnapshot().status).toBe('starting');
    const a = fakeStream('a');
    m.calls[0].resolve(a);
    await first;
    await settle();
    expect(a.track.stopped).toBe(true);
    expect(m.calls).toHaveLength(2);
    const b = fakeStream('b');
    m.calls[1].resolve(b);
    await second;
    expect(m.maxInFlight()).toBe(1);
    expect(s.getSnapshot().status).toBe('active');
    expect(video.srcObject).toBe(b);
    expect(b.track.stopped).toBe(false);
  });

  it('stops a stream that arrives after the user pressed Stop', async () => {
    const video = new FakeVideo();
    const m = manualMedia();
    const s = session(m.media, video);
    const run = s.start(DEFAULT_CAMERA_SETTINGS);
    await settle();
    s.stop();
    const late = fakeStream('late');
    m.calls[0].resolve(late);
    await run;
    expect(late.track.stopped).toBe(true);
    expect(video.srcObject).toBeNull();
    expect(s.getSnapshot().status).toBe('idle');
  });

  it('releases the old camera when switching to another one', async () => {
    const video = new FakeVideo();
    const streams = [fakeStream('a'), fakeStream('b')];
    const { media, seen } = scriptedMedia([() => streams[0], () => streams[1]]);
    const s = session(media, video);
    await s.start({ ...DEFAULT_CAMERA_SETTINGS, deviceId: 'a' });
    await s.start({ ...DEFAULT_CAMERA_SETTINGS, deviceId: 'b' });
    expect(streams[0].track.stopped).toBe(true);
    expect((seen[1].video as MediaTrackConstraints).deviceId).toEqual({ exact: 'b' });
    expect(video.srcObject).toBe(streams[1]);
  });

  it('falls back to relaxed constraints after a getUserMedia timeout and says so', async () => {
    const video = new FakeVideo();
    const ok = fakeStream('ok');
    const { media, seen } = scriptedMedia([() => err('AbortError', 'Timeout starting video source'), () => ok]);
    const s = session(media, video);
    await s.start(DEFAULT_CAMERA_SETTINGS);
    const snap = s.getSnapshot();
    expect(snap.status).toBe('active');
    expect(seen).toHaveLength(2);
    expect(snap.attempts.map((a) => a.outcome)).toEqual(['failed', 'ok']);
    expect(snap.attempts[0].detail).toMatchObject({ stage: 'getUserMedia', name: 'AbortError', message: 'Timeout starting video source' });
    expect(snap.notice).toMatch(/fallback/);
  });

  it('announces when it had to switch from the selected camera to the default camera', async () => {
    const video = new FakeVideo();
    const def = fakeStream('default');
    const { media, seen } = scriptedMedia([(c) => ((c.video as MediaTrackConstraints | boolean) === true ? def : err('NotReadableError', 'Could not start video source'))]);
    const s = session(media, video);
    await s.start({ ...DEFAULT_CAMERA_SETTINGS, deviceId: 'broken' });
    expect(seen).toHaveLength(4);
    expect(seen[3]).toEqual({ audio: false, video: true });
    expect(s.getSnapshot().notice).toMatch(/selected camera could not be started/);
  });

  it('reports the real exception and stops retrying when permission is denied', async () => {
    const video = new FakeVideo();
    const { media, seen } = scriptedMedia([() => err('NotAllowedError', 'Permission denied')]);
    const s = session(media, video);
    await s.start(DEFAULT_CAMERA_SETTINGS);
    const snap = s.getSnapshot();
    expect(seen).toHaveLength(1);
    expect(snap.status).toBe('error');
    expect(snap.error?.code).toBe('denied');
    expect(snap.error?.detail).toEqual({ stage: 'getUserMedia', name: 'NotAllowedError', message: 'Permission denied' });
  });

  it('keeps OverconstrainedError.constraint in the diagnostics', async () => {
    const video = new FakeVideo();
    const { media } = scriptedMedia([() => Object.assign(err('OverconstrainedError', ''), { constraint: 'deviceId' })]);
    const s = session(media, video);
    await s.start(DEFAULT_CAMERA_SETTINGS);
    expect(s.getSnapshot().error?.detail?.constraint).toBe('deviceId');
  });

  it('retries an interrupted video.play() once', async () => {
    const video = new FakeVideo();
    video.playFailures = ['AbortError'];
    const { media } = scriptedMedia([() => fakeStream('a')]);
    const s = session(media, video);
    await s.start(DEFAULT_CAMERA_SETTINGS);
    expect(video.playCalls).toBe(2);
    expect(s.getSnapshot().status).toBe('active');
  });

  it('treats a stream without frames as a failed attempt and releases it', async () => {
    const video = new FakeVideo();
    const silent = fakeStream('silent', false);
    const good = fakeStream('good');
    const { media } = scriptedMedia([() => silent, () => good]);
    const s = session(media, video, 20);
    await s.start(DEFAULT_CAMERA_SETTINGS);
    expect(silent.track.stopped).toBe(true);
    expect(s.getSnapshot().attempts[0].detail?.stage).toBe('metadata');
    expect(video.srcObject).toBe(good);
  });

  it('compatibility mode requests only { video: true } and never audio', async () => {
    const video = new FakeVideo();
    const { media, seen } = scriptedMedia([() => fakeStream('a')]);
    const s = session(media, video);
    await s.start({ ...DEFAULT_CAMERA_SETTINGS, deviceId: 'x', compatibility: true });
    expect(seen).toEqual([{ audio: false, video: true }]);
    const all = buildAttempts({ ...DEFAULT_CAMERA_SETTINGS, deviceId: 'x' } as CameraSettings);
    expect(all.every((a) => a.constraints.audio === false)).toBe(true);
  });

  it('stops tracks and detaches the video on stop, and reports a track that ends', async () => {
    const video = new FakeVideo();
    const a = fakeStream('a');
    const { media } = scriptedMedia([() => a]);
    const s = session(media, video);
    await s.start(DEFAULT_CAMERA_SETTINGS);
    a.track.fireEnded();
    expect(s.getSnapshot().status).toBe('error');
    expect(s.getSnapshot().stage).toBe('track');
    const b = fakeStream('b');
    const s2 = session(scriptedMedia([() => b]).media, video);
    await s2.start(DEFAULT_CAMERA_SETTINGS);
    s2.stop();
    expect(b.track.stopped).toBe(true);
    expect(video.srcObject).toBeNull();
  });

  it('reports an insecure context without calling getUserMedia', async () => {
    const spy = vi.fn();
    const s = new CameraSession({ mediaDevices: () => ({ getUserMedia: spy }), isSecureContext: () => false, video: () => new FakeVideo() });
    await s.start(DEFAULT_CAMERA_SETTINGS);
    expect(spy).not.toHaveBeenCalled();
    expect(s.getSnapshot().error?.code).toBe('insecure');
  });

  it('is live only after a frame is presented; a stream without frames falls through', async () => {
    const video = new FakeVideo() as FakeVideo & { requestVideoFrameCallback?: (cb: () => void) => number };
    let presented = 0;
    // The first stream never presents a frame, the second does.
    video.requestVideoFrameCallback = (cb) => {
      if ((video.srcObject as unknown as { id: string })?.id === 'good') setTimeout(() => {
        presented++;
        cb();
      }, 1);
      return 1;
    };
    const frozen = fakeStream('frozen');
    const good = fakeStream('good');
    const media = scriptedMedia([() => frozen, () => good]);
    const s2 = new CameraSession({ mediaDevices: () => media.media, isSecureContext: () => true, video: () => video, frameTimeoutMs: 30 });
    await s2.start(DEFAULT_CAMERA_SETTINGS);
    const snap = s2.getSnapshot();
    expect(frozen.track.stopped).toBe(true);
    expect(snap.attempts[0].detail).toMatchObject({ stage: 'frames', name: 'NoFrames' });
    expect(snap.status).toBe('active');
    expect(presented).toBe(1);
  });
});

describe('remembered (last known working) camera settings', () => {
  function memoryStorage() {
    const data = new Map<string, string>();
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  }

  it('stores configurations per camera and never mixes cameras', () => {
    const store = memoryStorage();
    saveKnownConfig(store, cameraKey('cam-a'), { width: 640, height: 480, frameRate: 30, source: 'Relaxed', actualDeviceId: 'cam-a', savedAt: 't' });
    expect(loadKnownConfig(store, cameraKey('cam-a'))?.width).toBe(640);
    expect(loadKnownConfig(store, cameraKey('cam-b'))).toBeNull();
    expect(loadKnownConfig(store, cameraKey(null))).toBeNull();
    forgetKnownConfig(store, cameraKey('cam-a'));
    expect(loadKnownConfig(store, cameraKey('cam-a'))).toBeNull();
    expect(loadKnownConfig({ getItem: () => '{broken' }, 'x')).toBeNull();
  });

  it('tries the remembered configuration first, before the preferred one', () => {
    const attempts = buildAttempts({ ...DEFAULT_CAMERA_SETTINGS, deviceId: 'cam' }, { width: 640, height: 480, frameRate: 30 });
    expect(attempts.map((a) => a.kind)).toEqual(['remembered', 'preferred', 'relaxed', 'device-only', 'default-camera']);
    expect(attempts[0].constraints).toEqual({ audio: false, video: { deviceId: { exact: 'cam' }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } } });
    // compatibility mode ignores remembered settings
    expect(buildAttempts({ ...DEFAULT_CAMERA_SETTINGS, compatibility: true }, { width: 640, height: 480, frameRate: 30 }).map((a) => a.kind)).toEqual(['compatibility']);
  });

  it('reports the working configuration only after frames arrived, and skips the known-failing preferred one', async () => {
    const video = new FakeVideo();
    const onLive = vi.fn();
    const { media, seen } = scriptedMedia([() => fakeStream('a')]);
    const s = new CameraSession({ mediaDevices: () => media, isSecureContext: () => true, video: () => video, onLive });
    await s.start(DEFAULT_CAMERA_SETTINGS, { remembered: { width: 640, height: 480, frameRate: 30 } });
    expect(seen).toHaveLength(1);
    expect((seen[0].video as MediaTrackConstraints).width).toEqual({ ideal: 640 });
    expect(s.getSnapshot().usedAttempt?.kind).toBe('remembered');
    expect(s.getSnapshot().notice).toMatch(/last known working/);
    expect(onLive).toHaveBeenCalledTimes(1);
    expect(onLive.mock.calls[0][0].negotiated.width).toBe(640);
  });

  it('reports a failing remembered configuration so it can be invalidated, then continues', async () => {
    const video = new FakeVideo();
    const failed = vi.fn();
    const { media } = scriptedMedia([() => err('AbortError', 'Timeout starting video source'), () => fakeStream('b')]);
    const s = new CameraSession({ mediaDevices: () => media, isSecureContext: () => true, video: () => video, onAttemptFailed: failed });
    await s.start(DEFAULT_CAMERA_SETTINGS, { remembered: { width: 320, height: 240, frameRate: 15 } });
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed.mock.calls[0][0].kind).toBe('remembered');
    expect(s.getSnapshot().usedAttempt?.kind).toBe('preferred');
  });

  it('does not report success when no frames ever arrive', async () => {
    const video = new FakeVideo();
    const onLive = vi.fn();
    const { media } = scriptedMedia([() => fakeStream('silent', false)]);
    const s = new CameraSession({ mediaDevices: () => media, isSecureContext: () => true, video: () => video, onLive, metadataTimeoutMs: 10 });
    await s.start({ ...DEFAULT_CAMERA_SETTINGS, compatibility: true });
    expect(onLive).not.toHaveBeenCalled();
    expect(s.getSnapshot().status).toBe('error');
    expect(s.getSnapshot().error?.code).toBe('no-frames');
  });

  it('a manual override (no remembered config passed) starts with the preferred settings', async () => {
    const video = new FakeVideo();
    const { media, seen } = scriptedMedia([() => fakeStream('a')]);
    const s = session(media, video);
    await s.start({ ...DEFAULT_CAMERA_SETTINGS, resolution: '1920x1080', frameRate: 60 }, { remembered: null });
    expect((seen[0].video as MediaTrackConstraints).width).toEqual({ ideal: 1920 });
    expect((seen[0].video as MediaTrackConstraints).frameRate).toEqual({ ideal: 60 });
  });
});
