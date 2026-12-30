import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useState } from "react";
import { MathUtils, OrthographicCamera, PerspectiveCamera } from "three";

import { axes, halfHeight, type Pose, slope, turnTo } from "./orbit";
import { isOrthographic, useView } from "./view";

export type ViewCamera = PerspectiveCamera | OrthographicCamera;

export function place(camera: ViewCamera, pose: Pose, aspect: number) {
  const { distance, target, ahead = 0 } = pose;
  const isFlat = camera instanceof OrthographicCamera;
  // Without perspective the distance changes nothing on screen, so stay far enough to clip nothing.
  const away = isFlat ? Math.max(20_000, distance * 20) : distance;
  camera.position.copy(target).addScaledVector(axes(pose).back, away);
  turnTo(pose, camera.quaternion);
  // What it turns around can be much nearer than the target.
  const nearest = ahead < distance ? Math.min(distance, distance - ahead) : distance;
  camera.near = isFlat ? 0 : nearest / 100;
  camera.far = isFlat ? away * 2 : distance * 100;
  if (isFlat) {
    const half = halfHeight(pose);
    Object.assign(camera, { top: half, bottom: -half, left: -half * aspect, right: half * aspect });
  } else {
    Object.assign(camera, { aspect, fov: MathUtils.radToDeg(2 * Math.atan(slope(pose))) });
  }
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}

/** Keeps the 3D camera where the view store says, and asks for a new picture when that changes. */
export function Camera() {
  const set = useThree((state) => state.set);
  const invalidate = useThree((state) => state.invalidate);
  const { width, height } = useThree((state) => state.size);
  const flat = useView(isOrthographic);
  const [cameras] = useState(() => ({
    perspective: new PerspectiveCamera(),
    orthographic: new OrthographicCamera(),
  }));

  useLayoutEffect(() => {
    const camera = flat ? cameras.orthographic : cameras.perspective;
    // `manual` stops the canvas from overwriting the shape we give it.
    set({ camera: Object.assign(camera, { manual: true }) });
  }, [flat, cameras, set]);
  useLayoutEffect(() => useView.setState({ aspect: width / height }), [width, height]);
  useEffect(() => useView.subscribe(() => invalidate()), [invalidate]);

  useFrame(({ camera }) => {
    const { pose, aspect } = useView.getState();
    place(camera, pose, aspect);
  });
  return null;
}
