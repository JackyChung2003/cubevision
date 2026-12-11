/** Ground-truth poses for tests: the camera looks at the F face, then the cube is turned. */
import { axisAngle, matMul, type Mat3 } from '../math';
import type { Pose } from '../pose';

const DEG = Math.PI / 180;

/** Cube → camera with F towards the camera and U up in the image (OpenCV camera frame). */
export const FRONT: Mat3 = [1, 0, 0, 0, -1, 0, 0, 0, -1];

/**
 * The cube turned by `yaw` (about the image's vertical axis), then `pitch` (horizontal axis), then
 * `roll` (line of sight), in degrees, `dist` cube units in front of the camera.
 */
export function poseOf(yaw: number, pitch: number, roll: number, dist = 13, offset: [number, number] = [0, 0]): Pose {
  const turn = matMul(axisAngle([0, 0, 1], roll * DEG), matMul(axisAngle([1, 0, 0], pitch * DEG), axisAngle([0, 1, 0], yaw * DEG)));
  return { R: matMul(turn, FRONT), t: [offset[0], offset[1], dist] };
}
