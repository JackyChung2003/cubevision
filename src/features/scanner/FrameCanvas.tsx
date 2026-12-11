import { useEffect, useRef } from 'react';

/** Draws a captured frame; sized by CSS, so an overlay with the same aspect ratio lines up. */
export function FrameCanvas({ pixels, mirrored }: { pixels: ImageData; mirrored: boolean }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = pixels.width;
    canvas.height = pixels.height;
    canvas.getContext('2d')?.putImageData(pixels, 0, 0);
  }, [pixels]);
  return <canvas ref={ref} className={`frame-canvas${mirrored ? ' mirrored' : ''}`} />;
}
