import type { EcadFile, Position, Sketch } from "@/format";
import { isSame } from "@/isSame";
import { isSameShape } from "@/model/isSameShape";
import type { AreaShape } from "@/server/messages";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";

/* What the engine says about the areas of a sketch. It finds them, and the page only shows them. */

const NONE: AreaShape[] = [];

/** All that a sketch can depend on, unless copies of parts come before it: those have what comes later too. */
function upTo(file: EcadFile, sketch: string) {
  for (const { id, steps } of file.documents) {
    const end = steps.findIndex((step) => step.id === sketch);
    if (end < 0) continue;
    const before = steps.slice(0, end + 1);
    if (before.some(({ kind }) => kind === "insert")) return undefined;
    // Making something from a sketch can say which part it is of.
    const bare = before.map((step) => ({
      ...step,
      name: undefined,
      group: undefined,
      ...(step.id === sketch && { part: undefined }),
    }));
    return { id, variables: file.variables, steps: bare };
  }
  return undefined;
}

/** Whether what was built of a sketch still holds, as nothing that it depends on is different. */
function isSameUpTo(sketch: string | undefined, a: EcadFile | null, b: EcadFile | null) {
  if (isSameShape(a, b)) return true;
  if (!a || !b || sketch === undefined) return false;
  const [one, other] = [upTo(a, sketch), upTo(b, sketch)];
  return one !== undefined && other !== undefined && isSame(one, other);
}

/** Whether the areas of a sketch are those of the file as it is now. Materials don't change them. */
export const isUpToDate = (sketch: string | undefined) =>
  isSameUpTo(sketch, useBuilt.getState().file, useServer.getState().file);

export function useIsUpToDate(sketch: string | undefined) {
  const { file } = useBuilt();
  return useServer((state) => isSameUpTo(sketch, state.file, file));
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

/** Whether a place is inside an outline. A drag asks this many thousand times, so it is a plain loop. */
function isInside(spot: Position, outline: Position[]) {
  const [x, y] = spot;
  let isIn = false;
  let last = outline.at(-1);
  for (const next of outline) {
    if (!last) return false;
    const ay = next[1];
    const by = last[1];
    if (ay > y !== by > y && x < ((last[0] - next[0]) * (y - ay)) / (by - ay) + next[0])
      isIn = !isIn;
    last = next;
  }
  return isIn;
}

export const areaAt = (areas: AreaShape[], spot: Position) =>
  areas.find(
    ({ outlines: [outside, ...holes] }) =>
      outside && isInside(spot, outside) && !holes.some((hole) => isInside(spot, hole)),
  );

const KINDS = { line: "line", circle: "circle", arc: "arc", curve: "curve", conic: "conic curve" };

/** What is around an area, such as "3 lines, rib": by the names that people gave, else counted. */
export const describeAround = ({ around }: AreaShape, sketch: Sketch | undefined) => {
  const ids = [...new Set(around.map((name) => name.replace(/^-/, "")))];
  const counts = new Map<string, number>();
  const names: string[] = [];
  for (const id of ids) {
    const shape = sketch?.shapes.find((each) => each.id === id);
    if (shape?.name) names.push(shape.name);
    else {
      const kind = shape ? KINDS[shape.kind] : "edge";
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
  }
  const counted = [...counts].map(([kind, count]) => `${count} ${kind}${count > 1 ? "s" : ""}`);
  return [...counted, ...names].join(", ");
};
