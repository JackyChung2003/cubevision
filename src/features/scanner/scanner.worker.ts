import { FaceScanner } from '../../lib/vision/scanner';
import { SCANNER_PROTOCOL_VERSION, type ScannerRequest, type ScannerResponse } from './protocol';

const scanner = new FaceScanner();
let first = true;

self.onmessage = (event: MessageEvent<ScannerRequest>) => {
  const msg = event.data;
  if (msg.type === 'reset') {
    scanner.reset();
    return;
  }
  const { session, frameId, timestampMs, width, height, buffer, mode, guideShare } = msg;
  if (first) {
    first = false;
    console.info('[CubeVision Worker] first frame received', { width, height, mode });
  }
  let response: ScannerResponse;
  try {
    const observation = scanner.process({ frameId, timestampMs, mode, guideShare, image: { width, height, data: new Uint8ClampedArray(buffer) } });
    response = { type: 'observation', session, observation, buffer };
  } catch (e) {
    scanner.reset();
    const err = e instanceof Error ? e : new Error(String(e));
    console.error('[CubeVision Worker] frame analysis failed', err);
    response = { type: 'error', session, frameId, name: err.name, message: err.message, stack: err.stack, buffer };
  }
  // Always answer, and hand the pixels back: the page keeps the frame of the latest observation.
  self.postMessage(response, { transfer: [buffer] });
};

// The module evaluated (all imports resolved): tell the page analysis can start.
console.info('[CubeVision Worker] ready');
self.postMessage({ type: 'ready', version: SCANNER_PROTOCOL_VERSION } satisfies ScannerResponse);
