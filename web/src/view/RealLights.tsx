import { useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Box3, type DirectionalLight, Object3D, Sphere, Vector3 } from "three";

import type { ShownPart } from "@/model/open";

import { shadowFrom } from "./lightBox";
import { axes } from "./orbit";
import { makeLightBox } from "./realMaterial";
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

/** The light of the Realistic mode: a light box to reflect, and a shadow on the ground. */
export function RealLights({ parts }: { parts: ShownPart[] }) {
  const angle = useView((view) => view.lightAngle);
  const pose = useView((view) => view.pose);
  const get = useThree((state) => state.get);
  const invalidate = useThree((state) => state.invalidate);
  const lamp = useRef<DirectionalLight>(null);
  const target = useMemo(() => new Object3D(), []);

  // The light box goes with the camera, so it is made anew whenever that turns.
  useLayoutEffect(() => {
    const { gl, scene } = get();
    const box = makeLightBox(gl);
    let last = "";
    function follow() {
      const { pose: seen, lightAngle } = useView.getState();
      const now = [seen.yaw, seen.pitch, seen.roll ?? 0, lightAngle].join();
      if (now === last) return;
      last = now;
      scene.environment = box.turnTo(axes(seen), lightAngle);
      invalidate();
    }
    follow();
    const stop = useView.subscribe(follow);
    return () => {
      stop();
      scene.environment = null;
      box.dispose();
      invalidate();
    };
  }, [get, invalidate]);

  const around = useMemo(() => measure(parts), [parts]);
  // The lamps go with the camera, and so does the shadow.
  const toward = useMemo(() => shadowFrom(axes(pose), angle), [pose, angle]);
  const reach = (around?.radius ?? 1) * 3;

  // Three.js doesn't see by itself that the edges of the shadow have moved.
  useLayoutEffect(() => {
    lamp.current?.shadow.camera.updateProjectionMatrix();
    invalidate();
  });

  const center = around?.center ?? new Vector3();
  return (
    <>
      <primitive object={target} position={center} />
      <directionalLight
        ref={lamp}
        target={target}
        intensity={0}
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
