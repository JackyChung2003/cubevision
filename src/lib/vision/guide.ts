import type { Point } from './homography';

/** A centred square scan guide covering `share` of the shorter image side. */
export function centredGuide(width: number, height: number, share = 0.55): [Point, Point, Point, Point] {
  const side = Math.min(width, height) * share;
  const x0 = (width - side) / 2;
  const y0 = (height - side) / 2;
  return [
    [x0, y0],
    [x0 + side, y0],
    [x0 + side, y0 + side],
    [x0, y0 + side],
  ];
}
