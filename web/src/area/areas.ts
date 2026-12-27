import type { Position, Sketch } from "@/format";
import { isSameShape } from "@/model/isSameShape";
import { asArea } from "@/model/readout";
import type { AreaShape } from "@/server/messages";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";

/* What the engine says about the areas of a sketch. It finds them, and the page only shows them. */

const NONE: AreaShape[] = [];

/** Whether the areas are those of the file as it is now. Materials and colors don't change them. */
export const isUpToDate = () => isSameShape(useBuilt.getState().file, useServer.getState().file);

export function useIsUpToDate() {
  const { file } = useBuilt();
  return useServer((state) => isSameShape(state.file, file));
}

export const areasOf = (sketch: string | undefined, { sketches } = useBuilt.getState()) =>
  (sketch !== undefined && sketches.get(sketch)?.areas) || NONE;

export const useAreasOf = (sketch: string | undefined) => areasOf(sketch, useBuilt());

/**
 * The same text for every way to write down an area: it can start at any of the shapes around it,
 * and it doesn't count if one is there twice in a row. The engine compares them like this too.
 */
export function keyOf(around: string[]) {
  const names = around.filter((name, index) => index === 0 || name !== around[index - 1]);
  while (names.length > 1 && names[0] === names.at(-1)) names.pop();
  const ways = names.map((_, start) => [...names.slice(start), ...names.slice(0, start)].join(" "));
  return ways.toSorted()[0] ?? "";
}

/** Whether a place is inside an outline. */
function isInside([x, y]: Position, outline: Position[]) {
  let isIn = false;
  outline.forEach(([ax, ay], index) => {
    const [bx, by] = outline[(index || outline.length) - 1]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) isIn = !isIn;
  });
  return isIn;
}

export const areaAt = (areas: AreaShape[], spot: Position) =>
  areas.find(
    ({ outlines: [outside, ...holes] }) =>
      outside && isInside(spot, outside) && !holes.some((hole) => isInside(spot, hole)),
  );

/** What is around an area, with the names that shapes were given. */
export const describeAround = ({ around }: AreaShape, sketch: Sketch | undefined) => {
  const ids = [...new Set(around.map((name) => name.replace(/^-/, "")))];
  return ids.map((id) => sketch?.shapes.find((shape) => shape.id === id)?.name ?? id).join(", ");
};

export const describeSize = ({ size }: AreaShape) => `${asArea(size)} mm²`;
