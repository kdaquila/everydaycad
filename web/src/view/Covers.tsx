import { useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { BufferAttribute, BufferGeometry, DoubleSide, type WebGLRenderer } from "three";

import type { Solid } from "@/server/shapes";

/*
 * What is in front of a line isn't always what the view shows: a fillet fills in over the line of an
 * inner corner. So once the view is drawn, how far away everything is gets forgotten (`FORGET`), and is
 * found out again for other solids (`COVERS`). Lines with `isCovered` go by those (`COVERED`). What comes
 * after them is drawn over everything, so it doesn't matter to that.
 */
const FORGET = 1.1;
const COVERS = 1.2;
export const COVERED = 1.3;

/**
 * A line is as wide on the screen at any distance, so its sides reach over the faces beside it. At an
 * inner corner those come towards you, and would hide all but the middle. So the faces go back by how
 * far they come closer within this many pixels, which is a bit more than half of the widest line.
 */
const REACH = 3;

const forget = (renderer: WebGLRenderer) => renderer.clearDepth();

/** A solid, or some of its faces. */
export type Covering = Pick<Solid, "id" | "positions" | "triangles">;

function Cover({ solid }: { solid: Covering }) {
  const ratio = useThree(({ viewport }) => viewport.dpr);
  const faces = useMemo(
    () =>
      new BufferGeometry()
        .setAttribute("position", new BufferAttribute(solid.positions, 3))
        .setIndex(new BufferAttribute(solid.triangles, 1)),
    [solid],
  );
  useEffect(() => () => faces.dispose(), [faces]);
  return (
    <mesh geometry={faces} renderOrder={COVERS}>
      <meshBasicMaterial
        colorWrite={false}
        // Or it would come before everything that is see-through.
        transparent
        side={DoubleSide}
        forceSinglePass
        polygonOffset
        polygonOffsetFactor={REACH * ratio}
        polygonOffsetUnits={4}
      />
    </mesh>
  );
}

/** What can be in front of lines with `isCovered`. It doesn't show by itself. */
export function Covers({ solids }: { solids: Covering[] }) {
  return (
    <>
      <mesh frustumCulled={false} renderOrder={FORGET} onBeforeRender={forget}>
        <bufferGeometry />
        <meshBasicMaterial colorWrite={false} transparent />
      </mesh>
      {solids.map((solid) => (
        <Cover key={solid.id} solid={solid} />
      ))}
    </>
  );
}
