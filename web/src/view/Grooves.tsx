import { useFrame } from "@react-three/fiber";
import { type RefObject, useMemo, useState } from "react";
import {
  type Material,
  Matrix4,
  type Object3D,
  OrthographicCamera,
  PerspectiveCamera,
} from "three";

import type { Solid } from "@/server/shapes";

import { closeFaces, groovesOf, type RoundThread, threadsOn } from "./threadGrooves";

const NONE: ReadonlySet<string> = new Set();
const HERE = new Matrix4();

const isSame = (one: ReadonlySet<string>, two: ReadonlySet<string>) =>
  one.size === two.size && [...one].every((each) => two.has(each));

/** The threads of a part that have real grooves right now. It looks again for every picture. */
export function useGrooved(solid: Solid, isOn: boolean, body: RefObject<Object3D | null>) {
  // By the names of the faces, so that a part that changes keeps them from the first picture on.
  const [close, setClose] = useState(NONE);
  useFrame(({ camera, size }) => {
    if (!isOn) return;
    if (!(camera instanceof PerspectiveCamera || camera instanceof OrthographicCamera)) return;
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
  castShadow: boolean;
}

/** They are drawn in place of the flat pattern. */
export function Grooves({ threads, materialOf, castShadow }: GroovesProps) {
  return threads.map((thread, index) => (
    <mesh
      key={index}
      geometry={groovesOf(thread)}
      material={materialOf(thread.face)}
      matrix={thread.matrix}
      matrixAutoUpdate={false}
      castShadow={castShadow}
      receiveShadow
    />
  ));
}
