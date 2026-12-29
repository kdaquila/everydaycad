import { Vector3 } from "three";

import type { Joint, JointPlace, Relationship, Size } from "@/format";
import type { SketchPlane } from "@/server/messages";
import { tidyPlace } from "@/state/edits";

/*
 * Which ways to move a joint leaves free, and which kind that makes it. The directions are x, y and z
 * of its places. `freeing.py` has the same.
 */

export type Axis = "x" | "y" | "z";
/** The direction that it turns around, every way, or not at all. */
export type Turns = Axis | "free" | undefined;
export interface Free {
  /** In the order of x, y and z. */
  slides: Axis[];
  turns: Turns;
}

export const AXES: Axis[] = ["x", "y", "z"];

type Seated = Exclude<Joint, Relationship>;
export type SeatedKind = Seated["kind"];
export type NamedKind = Exclude<SeatedKind, "custom">;

/** What each kind with a name slides along, and what it turns around. */
export const FREE: Record<NamedKind, Free> = {
  rigid: { slides: [], turns: undefined },
  revolute: { slides: [], turns: "z" },
  slider: { slides: ["z"], turns: undefined },
  cylindrical: { slides: ["z"], turns: "z" },
  "pin-slot": { slides: ["x"], turns: "z" },
  planar: { slides: ["x", "y"], turns: "z" },
  ball: { slides: [], turns: "free" },
};

export interface Named {
  kind: NamedKind;
  z: Axis;
  x: Axis;
}

const is = (kind: NamedKind, z: Axis = "z", x: Axis = "x"): Named => ({ kind, z, x });

/** The kind that leaves just this free, if that has a name. */
export function named({ slides, turns }: Free): Named | undefined {
  const [along] = slides;
  if (turns === "free") return along ? undefined : is("ball");
  if (!along) return turns ? is("revolute", turns) : is("rigid");
  if (slides.length === 1) {
    if (!turns) return is("slider", along);
    return along === turns ? is("cylindrical", turns) : is("pin-slot", turns, along);
  }
  const isFlat = slides.length === 2 && turns && !slides.includes(turns);
  return isFlat ? is("planar", turns) : undefined;
}

export const isAllFree = ({ slides, turns }: Free) => turns === "free" && slides.length === 3;

/** Which directions of its places x and z of the joint are. */
function axesOf(joint: Seated): Pick<Named, "z" | "x"> {
  if (joint.kind === "custom") return { z: "z", x: "x" };
  const { z_is: z = "z" } = joint;
  return { z, x: joint.kind === "pin-slot" ? (joint.x_is ?? "x") : "x" };
}

/** What a joint slides along and turns around, in the directions of its places. */
export function freeIn(joint: Seated): Free {
  if (joint.kind === "custom") {
    const { slides = [], turns_around: turns } = joint;
    return { slides: AXES.filter((axis) => slides.some((each) => each === axis)), turns };
  }
  const { z, x } = axesOf(joint);
  const { slides, turns } = FREE[joint.kind];
  const along = slides.length === 2 ? AXES.filter((axis) => axis !== z) : [];
  if (slides.length === 1) along.push(slides[0] === "z" ? z : x);
  return { slides: along, turns: turns === "z" ? z : turns };
}

/** The direction in the part of the z that a joint goes by, from where the engine found its place. */
export function zIn(joint: Seated, { x, y }: SketchPlane): Vector3 {
  const [along, up] = [new Vector3(...x), new Vector3(...y)];
  const { z } = axesOf(joint);
  return z === "x" ? along : z === "y" ? up : along.cross(up);
}

/** Whether x and y are different to it, so that it matters which way the red line goes. */
export const needsX = ({ slides, turns }: Free) =>
  slides.includes("x") !== slides.includes("y") || turns === "x" || turns === "y";

const opposite = (size: Size): Size => (typeof size === "string" ? `-(${size})` : -size + 0);

/**
 * The same spot, facing the opposite way. What it turns around has to point the other way too, so x
 * only stays if that isn't x.
 */
export function turnedOver(place: JointPlace, turns: Turns): JointPlace {
  const { offset, turn = 0, reverse = false } = place;
  const [x, y, z] = offset ?? [0, 0, 0];
  if (turns === "x")
    return tidyPlace<JointPlace>({
      ...place,
      turn: typeof turn === "string" ? `(${turn}) + 180` : (((turn + 180) % 360) + 360) % 360,
      ...(offset && { offset: [opposite(x), opposite(y), z] }),
    });
  return tidyPlace<JointPlace>({
    ...place,
    reverse: !reverse,
    turn: turn === 180 ? 180 : opposite(turn),
    ...(offset && { offset: [x, opposite(y), opposite(z)] }),
  });
}

/**
 * The same spot, half a turn further around x or y, so that z faces the opposite way. Its line stays,
 * so this only says where 0 is.
 */
export function halfRound(place: JointPlace, turns: Turns): JointPlace {
  if (turns !== "x" && turns !== "y") return place;
  const reversed = turnedOver(place, undefined);
  return turns === "x" ? reversed : turnedOver(reversed, "x");
}

/** Both of these, as far as they are asked for. */
export function wayRound(place: JointPlace, turns: Turns, isOver: boolean, isHalf: boolean) {
  const next = isOver ? turnedOver(place, turns) : place;
  return isHalf ? halfRound(next, turns) : next;
}

/** What the lines in the view look like, by the direction that they show. */
export const COLORS: Record<Axis, string> = { x: "red", y: "green", z: "blue" };

const lines = (axes: Axis[]) => {
  const names = axes.map((axis) => COLORS[axis]);
  return `the ${names.join(" and the ")} line${names.length > 1 ? "s" : ""}`;
};

/** How it can move, in a sentence. */
export function movesInWords(free: Free): string {
  const { slides, turns } = free;
  if (isAllFree(free)) return "Holds nothing.";
  const ways = [
    slides.length === 3 ? "slides every way" : slides.length > 0 && `slides along ${lines(slides)}`,
    turns === "free" ? "turns every way" : turns && `turns around ${lines([turns])}`,
  ].filter(Boolean);
  const text = ways.join(", and ");
  return text ? `${text[0]!.toUpperCase()}${text.slice(1)}.` : "Holds the two together as one.";
}
