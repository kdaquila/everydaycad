import {
  type BufferGeometry,
  EqualStencilFunc,
  KeepStencilOp,
  ReplaceStencilOp,
  ZeroStencilOp,
} from "three";

import { themeColor } from "./themeColor";
import { useView } from "./view";

/*
 * See-through lines are drawn in steps, after the grid and before anything else that is see-through:
 *
 * 1. Only how far away they are, so that the nearest one counts, and faces in front of it go over it.
 *    Their pixels get a mark in the stencil.
 * 2. With X-ray, the faces behind them (`BEHIND`), or there would be a gap in those. Only where the
 *    mark is, as other lines, such as the axes, can be in front of a face too.
 * 3. The lines, which take the mark away, so that each pixel is drawn once. Lines that cross, or lie
 *    on each other, would be stronger there.
 */
const DISTANCE = -0.9;
export const BEHIND = -0.8;
const LINES = -0.7;

const MARK = { stencilWrite: true, stencilRef: 1, stencilZPass: ReplaceStencilOp };
/** For a material that only draws where the lines are. */
export const ON_LINES = {
  stencilWrite: true,
  stencilRef: 1,
  stencilFunc: EqualStencilFunc,
  stencilZPass: KeepStencilOp,
};
const ONCE = { ...ON_LINES, stencilZPass: ZeroStencilOp };

/** The edges of a part, as strong as was chosen for Shaded with edges. A wireframe has full lines. */
export function Edges({ geometry, color }: { geometry: BufferGeometry; color: string }) {
  const opacity = useView((view) => (view.shading === "edges" ? view.edgeOpacity : 1));
  // The keys keep these apart. Otherwise one would become another, with settings left over.
  if (opacity === 1) {
    return (
      <lineSegments key="full" geometry={geometry}>
        <lineBasicMaterial color={themeColor(color)} />
      </lineSegments>
    );
  }
  return (
    <>
      <lineSegments key="distance" geometry={geometry} renderOrder={DISTANCE}>
        <lineBasicMaterial transparent colorWrite={false} {...MARK} />
      </lineSegments>
      <lineSegments key="lines" geometry={geometry} renderOrder={LINES}>
        <lineBasicMaterial color={themeColor(color)} transparent opacity={opacity} {...ONCE} />
      </lineSegments>
    </>
  );
}
