import {
  DoubleSide,
  EqualStencilFunc,
  GreaterDepth,
  KeepStencilOp,
  MeshBasicMaterial,
  ReplaceStencilOp,
} from "three";

/*
 * The graphics chip draws see-through faces in any order, also one from the back over one in front of
 * it. When you see far through them that looks right, but with little transparency it would look as if
 * the back were in front. So up to `MUCH`, the nearest faces are drawn once more, over all others
 * (`NEAREST`), and the less transparency there is, the more they cover. What is the nearest is found
 * out just before (`HOW_FAR`). What is clear by its material, such as glass, comes after that (`CLEAR`),
 * but where it is behind those nearest faces, it comes before them (`CLEAR_BEHIND`).
 */
export const HOW_FAR = 0.5;
export const CLEAR_BEHIND = 0.55;
export const NEAREST = 0.6;
export const CLEAR = 0.7;

const MUCH = 0.58;

/**
 * How much each face covers, and the nearest ones once more. Through a front and a back, you always
 * see `transparency` squared of what is behind them.
 */
export function coverOf(transparency: number) {
  const nearest = transparency > 0 && transparency < MUCH ? 1 - transparency / MUCH : 0;
  return { all: 1 - (nearest ? Math.sqrt(transparency * MUCH) : transparency), nearest };
}

/** Pushes faces back a little, so that the lines along their edges are never hidden. */
export const PUSHED = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };

/** The mark of pixels where the nearest faces were found. `Edges` has 1, and takes it away before. */
const FOUND = 2;
/** For a material that only draws what is behind the nearest faces, and not what is behind lines. */
export const BEHIND_NEAREST = {
  depthFunc: GreaterDepth,
  stencilWrite: true,
  stencilRef: FOUND,
  stencilFunc: EqualStencilFunc,
  stencilZPass: KeepStencilOp,
};

/** For finding out how far away the nearest faces are. A little farther, or some would miss themselves. */
const makeHowFar = () =>
  new MeshBasicMaterial({
    colorWrite: false,
    stencilWrite: true,
    stencilRef: FOUND,
    stencilZPass: ReplaceStencilOp,
    // Or it would come before everything that is see-through.
    transparent: true,
    side: DoubleSide,
    forceSinglePass: true,
    ...PUSHED,
    polygonOffsetFactor: 1.1,
    polygonOffsetUnits: 4,
  });
export const howFar = makeHowFar();
/** Grooves change their shape on the graphics chip, so they can't share the one for plain faces. */
export const howFarGrooves = makeHowFar();
