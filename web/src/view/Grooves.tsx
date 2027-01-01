import { useFrame } from "@react-three/fiber";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  type Camera,
  type Material,
  Matrix4,
  type Mesh,
  type Object3D,
  OrthographicCamera,
  PerspectiveCamera,
} from "three";

import type { Solid } from "@/server/shapes";

import type { ViewCamera } from "./Camera";
import {
  closeFaces,
  groovesOf,
  growth,
  holdGrooves,
  type RoundThread,
  threadsOn,
} from "./threadGrooves";

const NONE: ReadonlySet<string> = new Set();
const HERE = new Matrix4();

const isViewCamera = (camera: Camera): camera is ViewCamera =>
  camera instanceof PerspectiveCamera || camera instanceof OrthographicCamera;

const isSame = (one: ReadonlySet<string>, two: ReadonlySet<string>) =>
  one.size === two.size && [...one].every((each) => two.has(each));

/** The threads of a part that have real grooves right now. It looks again for every picture. */
export function useGrooved(solid: Solid, isOn: boolean, body: RefObject<Object3D | null>) {
  // By the names of the faces, so that a part that changes keeps them from the first picture on.
  const [close, setClose] = useState(NONE);
  useFrame(({ camera, size }) => {
    if (!isOn || !isViewCamera(camera)) return;
    body.current?.updateWorldMatrix(true, false);
    const toWorld = body.current?.matrixWorld ?? HERE;
    const now = closeFaces(solid, toWorld, camera, size.height, close);
    if (!isSame(now, close)) setClose(now);
  });
  return useMemo(() => threadsOn(solid, isOn ? close : NONE), [solid, isOn, close]);
}

interface GroovesProps {
  threads: RoundThread[];
  /** By the number of the face. */
  materialOf: (face: number) => Material | undefined;
  castShadow?: boolean;
  renderOrder: number;
}

/** They are drawn in place of the flat pattern, and get deeper the closer the camera is. */
export function Grooves({ threads, ...rest }: GroovesProps) {
  return threads.map((thread, index) => <Groove key={index} thread={thread} {...rest} />);
}

function Groove({
  thread,
  materialOf,
  castShadow,
  renderOrder,
}: Omit<GroovesProps, "threads"> & { thread: RoundThread }) {
  const ref = useRef<Mesh>(null);
  const { key } = thread;
  const grooves = useMemo(() => groovesOf(thread), [thread]);
  useEffect(() => holdGrooves(key, grooves), [key, grooves]);
  useFrame(({ camera, size }) => {
    const mesh = ref.current;
    if (!mesh?.parent || !isViewCamera(camera)) return;
    mesh.morphTargetInfluences = [growth(thread, mesh.parent.matrixWorld, camera, size.height)];
  });
  return (
    <mesh
      ref={ref}
      geometry={grooves}
      material={materialOf(thread.face)}
      matrix={thread.matrix}
      matrixAutoUpdate={false}
      castShadow={castShadow}
      receiveShadow
      renderOrder={renderOrder}
    />
  );
}
