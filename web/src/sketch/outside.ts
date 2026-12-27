import { Vector3 } from "three";

import type { EcadDocument, Position, Sketch } from "@/format";
import { stepsIn } from "@/model/names";
import { isOnlyCounted } from "@/model/selection";
import type { Outside, OutsideShape } from "@/server/messages";
import type { Edge, Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument } from "@/state/file";

import { placeOf, useBuilt } from "./built";
import type { Plane } from "./plane";

/* What a sketch can be tied to outside itself: the edges of parts that earlier steps made. */

/** Whether a constraint or dimension means something outside its sketch by this name. */
export const isOutside = (id: string) => id.includes("/");

/** How far an edge may rise, for its size, and still lie flat. These numbers are rounded ones. */
const LEVEL = 1e-5;
const tidy = (value: number) => Math.round(value * 1e4) / 1e4 + 0;

/** The middle of a circle through three points. */
function middleOf(a: Vector3, b: Vector3, c: Vector3) {
  const [u, v] = [b.clone().sub(a), c.clone().sub(a)];
  const out = u.clone().cross(v);
  const size = 2 * out.lengthSq();
  if (!size) return undefined;
  return a
    .clone()
    .addScaledVector(v.clone().cross(out), -u.lengthSq() / size)
    .addScaledVector(u.clone().cross(out), v.lengthSq() / size);
}

/**
 * What an edge is to a sketch on this plane, as `seen_from` in the engine has it: a line, the point
 * where it goes through, or a circle. The engine works it out again from the exact edge.
 */
export function seenFrom(plane: Plane, { line, radius }: Edge): OutsideShape | undefined {
  const points = Array.from({ length: line.length / 3 }, (_, index) =>
    new Vector3().fromArray(line, index * 3).sub(plane.at),
  );
  const spot = (at: Vector3): Position => [tidy(at.dot(plane.x)), tidy(at.dot(plane.y))];
  const height = (at: Vector3) => at.dot(plane.out);
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return undefined;
  if (points.length === 2) {
    const [low, high] = [height(first), height(last)];
    if (Math.abs(high - low) <= LEVEL * first.distanceTo(last))
      return { points: [spot(first), spot(last)] };
    const part = low / (low - high);
    // It may end before it gets there.
    return part < -LEVEL || part > 1 + LEVEL
      ? undefined
      : { points: [spot(first.clone().lerp(last, part))] };
  }
  if (radius === undefined) return undefined;
  if (points.some((at) => Math.abs(height(at) - height(first)) > LEVEL * (radius + 1)))
    return undefined;
  const at = (part: number) => points[Math.floor((points.length - 1) * part)]!;
  const middle = middleOf(at(0), at(0.35), at(0.7));
  return middle && { points: [spot(middle)], radius };
}

const findEdge = (parts: Solid[], name: string) =>
  parts.flatMap(({ edges }) => edges).find((edge) => edge.name === name);

/** Why a sketch can't be tied to an edge, or nothing. */
export function whyNotTie(document: EcadDocument | undefined, sketch: Sketch, name: string) {
  if (isOnlyCounted(name)) return "Several edges have this name, so it wouldn't be found again.";
  const steps = document?.steps.map(({ id }) => id) ?? [];
  const here = steps.indexOf(sketch.id);
  // Otherwise the sketch would need itself to be built first.
  const makers = stepsIn(name).map((id) => steps.indexOf(id ?? ""));
  return makers.every((step) => step >= 0 && step < here)
    ? undefined
    : "That edge is made after this sketch. Only edges made before it can hold it.";
}

/** The parts with only those edges that this sketch can be tied to. */
export function partsToTie(parts: Solid[], sketch: Sketch): Solid[] {
  const document = currentDocument();
  return parts.map((part) => ({
    ...part,
    edges: part.edges.filter(({ name }) => !whyNotTie(document, sketch, name)),
  }));
}

/** An edge of a part, as the sketch sees it. */
export function edgeCalled(sketch: Sketch, name: string): OutsideShape | undefined {
  const built = useBuilt.getState().sketches.get(sketch.id)?.outside[name];
  if (built) return built;
  const place = placeOf(sketch);
  const edge = findEdge(useServer.getState().solids?.parts ?? [], name);
  return place && edge && seenFrom(place.plane, edge);
}

type Rule = Sketch["constraints"][number] | Sketch["dimensions"][number];

/** Everything outside that a sketch is tied to, for as far as it is still there. */
export function outsideOf(sketch: Sketch): Outside {
  const names = [...sketch.constraints, ...sketch.dimensions].flatMap((rule: Rule): string[] => [
    ...rule.items,
    ...("about" in rule ? [rule.about] : []),
  ]);
  return Object.fromEntries(
    [...new Set(names.filter(isOutside))].flatMap((name) => {
      const shape = edgeCalled(sketch, name);
      return shape ? [[name, shape]] : [];
    }),
  );
}
