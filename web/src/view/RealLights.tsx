import { useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Box3, type DirectionalLight, Object3D, Sphere, Vector3 } from "three";

import type { ShownPart } from "@/model/open";

import { WHITE_POINT } from "./lightBox";
import { isBox } from "./looks";
import { axes } from "./orbit";
import { makeLightBox, makeRoom, radians, sheetColor, sunOf, tone } from "./realMaterial";
import { useView } from "./view";

const SHADOW_PIXELS = 2048;

/** The ball around all parts, and how low they go. */
export function measure(parts: ShownPart[]) {
  const box = new Box3();
  const point = new Vector3();
  for (const { solid } of parts)
    for (let i = 0; i < solid.positions.length; i += 3)
      box.expandByPoint(point.fromArray(solid.positions, i));
  if (box.isEmpty()) return undefined;
  const { center, radius } = box.getBoundingSphere(new Sphere());
  return { center, radius: Math.max(radius, 1e-3), floor: box.min.z };
}

/** The light of the Realistic mode: something to reflect, a sun, and shadows on the ground. */
export function RealLights({ parts }: { parts: ShownPart[] }) {
  const light = useView((view) => view.light);
  const angle = useView((view) => view.lightAngle);
  const get = useThree((state) => state.get);
  const invalidate = useThree((state) => state.invalidate);
  const sun = useRef<DirectionalLight>(null);
  const target = useMemo(() => new Object3D(), []);

  useEffect(() => {
    const { gl, scene } = get();
    if (isBox(light)) return undefined;
    const room = makeRoom(gl, light);
    scene.environment = room.texture;
    invalidate();
    return () => {
      // The light box may already be there, as it starts before this ends.
      if (scene.environment === room.texture) scene.environment = null;
      room.dispose();
    };
  }, [get, light, invalidate]);

  // The room stays as it is, so that turning it is quick.
  useLayoutEffect(() => {
    const { scene } = get();
    scene.environmentRotation.z = isBox(light) ? 0 : radians(angle);
    invalidate();
  }, [get, light, angle, invalidate]);

  // The light box goes with the camera, so it is made anew whenever that turns.
  useLayoutEffect(() => {
    if (!isBox(light)) return undefined;
    const { gl, scene } = get();
    const box = makeLightBox(gl);
    let last = "";
    function follow() {
      const { pose, lightAngle } = useView.getState();
      const now = [pose.yaw, pose.pitch, pose.roll ?? 0, lightAngle].join();
      if (now === last) return;
      last = now;
      scene.environment = box.turnTo(axes(pose), lightAngle);
      invalidate();
    }
    follow();
    const stop = useView.subscribe(follow);
    const before = scene.background;
    scene.background = sheetColor(WHITE_POINT[light]);
    tone.white.value = WHITE_POINT[light];
    return () => {
      stop();
      tone.white.value = 0;
      scene.background = before;
      scene.environment = null;
      box.dispose();
      invalidate();
    };
  }, [get, light, invalidate]);

  const around = useMemo(() => measure(parts), [parts]);
  const { toward, color, intensity } = useMemo(() => sunOf(light, angle), [light, angle]);
  // Wide enough for the long shadow of a low sun.
  const reach = (around?.radius ?? 1) * 3;

  // Three.js doesn't see by itself that the edges of the shadow have moved.
  useLayoutEffect(() => {
    sun.current?.shadow.camera.updateProjectionMatrix();
    invalidate();
  });

  const center = around?.center ?? new Vector3();
  return (
    <>
      <primitive object={target} position={center} />
      <directionalLight
        ref={sun}
        target={target}
        color={color}
        intensity={intensity}
        position={center.clone().addScaledVector(toward, reach * 2)}
        castShadow={Boolean(around)}
        shadow-mapSize={[SHADOW_PIXELS, SHADOW_PIXELS]}
        shadow-camera-left={-reach}
        shadow-camera-right={reach}
        shadow-camera-top={reach}
        shadow-camera-bottom={-reach}
        shadow-camera-near={reach * 0.1}
        shadow-camera-far={reach * 4}
        shadow-bias={-0.0005}
        shadow-normalBias={(reach * 8) / SHADOW_PIXELS}
        shadow-radius={3}
      />
      {around && (
        <mesh
          receiveShadow
          position={[center.x, center.y, around.floor - around.radius * 0.002]}
          scale={around.radius * 20}
        >
          <planeGeometry />
          <shadowMaterial opacity={0.34} />
        </mesh>
      )}
    </>
  );
}
