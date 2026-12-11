# Roadmap

Ordered by dependency. Each item is a separate task; nothing here is implemented unless
PROGRESS.md says so.

1. **Physical validation of the integrated scanner and Solve tab.** The product owner scans and
   solves their own cube with their webcam. Collect short local clips (kept out of Git) to replay
   through the e2e harness.
2. **Adopt the remaining upstream tabs formally:** Timer, Learn and Algorithms. They are already
   present unchanged from upstream but not parity-verified; verify them and give them CubeVision
   branding where needed.
3. **Camera controls:** exposure and white balance through `MediaStreamTrack.applyConstraints`
   where supported, as an adapter around upstream's scanner.
4. **CubeVision 3D cube renderer**, fed by `src/cube/cubeStateStore.ts`. It replaces the temporary
   cubing.js viewer only where CubeVision needs its own behaviour.
5. **Frame-to-frame tracking and pose:** continuous `PhysicalPose` from the followed face and the
   visible sides.
6. **Move recognition:** layer turns from tracked observations, with certainty flags. Only certain
   moves change the cube state.
7. **Hand-controlled timing, solve recording and analysis**, built on the upstream timer and CFOP
   step detection.
8. **Video reconstruction:** run tracking on imported videos.
