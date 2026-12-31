// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { Joint, JointPlace, Relationship } from "@/format";
import type { Taken } from "@/plane/state";

import {
  choiceOf,
  FRESH,
  isChanged,
  jointOf,
  losesFormulas,
  losesLimits,
  nameOfKind,
  switchesOf,
  withFree,
  withoutPlace,
  withPick,
} from "./choice";
import { FREE } from "./freeing";
import type { Draft } from "./state";

const noLine = () => false;
const taken = (part: string, on: string, as: "flat" | "straight"): Taken => {
  const name = `${part}/${on}`;
  return { on: name, as, part, or: [{ on: name, as: "spot", at: "center" }] };
};
const flat = (part: string, on = "top") => taken(part, on, "flat");
const fresh: Draft = { ...FRESH, documentId: "d", slot: 0, start: FRESH, isTouched: false };

/** What is chosen after these clicks. */
function after(draft: Draft, ...picks: Taken[]) {
  return picks.reduce((now, pick) => {
    const next = withPick(now, pick);
    if (typeof next === "string") throw new Error(next);
    return { ...now, ...next };
  }, draft);
}

const top = (part: string) => ({
  at: { kind: "center" as const, on: `${part}/top` },
  z: `${part}/top`,
});
const both = { id: "j", name: "J", parts: ["a", "b"] as [string, string] };
const hinge: Joint = {
  ...both,
  kind: "revolute",
  places: [top("a"), top("b")],
  limits: { min: -90, max: 90 },
};

test.each<[string, Joint]>([
  ["one that moves", hinge],
  [
    "one that is flipped",
    { ...both, kind: "planar", places: [top("a"), { ...top("b"), reverse: true }] },
  ],
  [
    "one with sizes",
    {
      ...both,
      kind: "rigid",
      places: [{ ...top("a"), turn: 30, offset: [1, 0, "gap"] }, top("b")],
    },
  ],
  ["one shared place", { ...both, kind: "ball", places: [top("a")] }],
  ["a slot", { ...both, kind: "pin-slot", places: [{ ...top("a"), x: "a/side" }, top("b")] }],
  [
    "a rod in a sleeve that stops",
    {
      ...both,
      kind: "cylindrical",
      places: [top("a"), top("b")],
      limits: { min: -90, max: "swing" },
      slide_limits: { min: 0 },
    },
  ],
  [
    "a hinge around the red line that is turned over",
    { ...both, kind: "revolute", places: [top("a"), { ...top("b"), turn: 180 }], z_is: "x" },
  ],
  [
    "a slot along the green line",
    { ...both, kind: "pin-slot", places: [top("a"), top("b")], z_is: "x", x_is: "y" },
  ],
  [
    "a custom one between two faces",
    {
      ...both,
      kind: "custom",
      places: [{ between: ["a/left", "a/right"], x: "a/top" }, top("b")],
      slides: ["x", "z"],
    },
  ],
  [
    "a custom one that turns every way",
    { ...both, kind: "custom", places: [top("a"), top("b")], slides: ["y"], turns_around: "free" },
  ],
  ["a hinge in numbers", { ...both, kind: "revolute", at: [1, 2, 3], direction: [0, 0, 1] }],
])("%s is read and written without a change", (_, joint) => {
  const choice = choiceOf(joint, noLine);
  // Once as it is read, and once put together from all that was read.
  for (const start of [choice, FRESH])
    expect(jointOf({ ...fresh, ...choice, start, before: joint }, "j", "Other")).toEqual(joint);
});

test("limits stay with another kind that can have them, and go with one that can't", () => {
  const draft = { ...fresh, ...choiceOf(hinge, noLine), before: hinge };
  expect(jointOf({ ...draft, ...withFree(draft, FREE.slider) }, "j", "")).not.toHaveProperty(
    "limits",
  );
  expect(jointOf({ ...draft, ...withFree(draft, FREE.planar) }, "j", "")).toMatchObject({
    limits: hinge.limits,
  });
  expect(losesLimits({ before: hinge, kind: "slider" })).toBe(true);
  expect(losesLimits({ before: hinge, kind: "planar" })).toBe(false);
});

test("other limits leave the places of a joint as they are, also if its parts stay", () => {
  const second = { ...top("b"), turn: 40, offset: [0, 0, "gap"] as [number, number, string] };
  const joint: Joint = { ...both, kind: "revolute", places: [top("a"), second] };
  const start = choiceOf(joint, noLine);
  const draft: Draft = { ...fresh, ...start, start, id: "j", before: joint };
  expect(draft.stays).toBe(true);
  const limits = { leastTurn: "0", mostTurn: "45" };
  expect(jointOf({ ...draft, ...limits }, "j", "")).toEqual({
    ...joint,
    limits: { min: 0, max: 45 },
  });
  expect(isChanged(draft)).toBe(false);
  expect(isChanged({ ...draft, ...limits })).toBe(true);
  expect(isChanged({ ...draft, to: { angle: 3 } })).toBe(true);
});

test("another place leaves it to the engine again which way round is nearer", () => {
  const start = choiceOf(hinge, noLine);
  const draft: Draft = { ...fresh, ...start, flip: true, start, id: "j", before: hinge };
  expect(draft.isNearest).toBe(false);
  expect(after(draft, flat("b", "side"))).toMatchObject({ isNearest: true, flip: false });
});

test("a click on a part that is in it already gives that part another place", () => {
  const draft = after(fresh, flat("a"), flat("b"), flat("a", "side"));
  expect(draft.sides.map((side) => side?.at?.on)).toEqual(["a/side", "b/top"]);
  expect(after(fresh, flat("a"), flat("a", "side"))).toMatchObject({ slot: 1 });
});

test("a pin-slot asks for the way of the slot last, on the part that has it", () => {
  const draft = after({ ...fresh, kind: "pin-slot", ...FREE["pin-slot"] }, flat("a"), flat("b"));
  expect(draft.slot).toBe("x");
  expect(withPick(draft, flat("b", "side"))).toMatch(/first part/);
  expect(after(draft, flat("a", "side")).sides[0]?.x?.on).toBe("a/side");
});

test("another first place starts without the turn over that the old one had", () => {
  const joint: Joint = {
    ...both,
    kind: "rigid",
    places: [{ ...top("a"), reverse: true }, top("b")],
  };
  const draft = { ...fresh, ...choiceOf(joint, noLine), id: "j", before: joint };
  expect(after(draft, flat("b", "side")).reverse).toBe(true);
  expect(after(draft, flat("a", "side")).reverse).toBe(false);
});

const withOffset = (size: number | string): Joint => ({
  ...both,
  kind: "rigid",
  places: [top("a"), { ...top("b"), offset: [0, 0, size] }],
});

test("formulas of a second place are known, as they turn into numbers", () => {
  expect(losesFormulas({ before: withOffset("gap") })).toBe(true);
  expect(losesFormulas({ before: withOffset(4) })).toBe(false);
  expect(losesFormulas({})).toBe(false);
});

test("a place goes halfway to a face opposite, and back to the first one", () => {
  const draft = after(
    { ...after(fresh, flat("a", "left"), flat("b")), slot: 2 },
    flat("a", "right"),
  );
  const placesNow = (sides: Draft["sides"]) => {
    const joint = jointOf({ ...draft, sides }, "j", "J");
    return joint && "places" in joint ? joint.places : undefined;
  };
  expect(placesNow(draft.sides)).toEqual([{ between: ["a/left", "a/right"] }, top("b")]);
  const alone: JointPlace = { at: { kind: "center", on: "a/left" }, z: "a/left" };
  expect(placesNow(withoutPlace(draft.sides, 2))).toEqual([alone, top("b")]);
  expect(withPick({ ...draft, slot: 2 }, flat("a", "left"))).toMatch(/same face/);
  expect(withPick({ ...draft, slot: 2 }, taken("a", "hole", "straight"))).toMatch(/flat face/);
});

const related = (kind: "align" | "center", sides: Relationship["sides"]): Relationship => ({
  ...both,
  kind,
  sides,
  reverse: true,
});
const corner = (part: string) => ({ at: { kind: "corner" as const, on: `${part}/corner` } });

test.each<[string, Relationship, unknown, string[]]>([
  [
    "faces in one plane",
    { ...related("align", [{ on: "a/top" }, { on: "b/top" }]), offset: "gap" },
    { slides: ["x", "y"], turns: "z" },
    ["a", "b"],
  ],
  [
    "a middle between faces",
    related("center", [{ between: ["a/left", "a/right"] }, { on: "b/top" }]),
    { slides: ["x", "y"], turns: "z" },
    ["a", "b"],
  ],
  [
    "a point on a face",
    { ...related("align", [corner("a"), { on: "b/top" }]), reverse: undefined },
    { slides: ["x", "y"], turns: "free" },
    ["b", "a"],
  ],
  [
    "two points",
    { ...related("align", [corner("a"), corner("b")]), reverse: undefined },
    FREE.ball,
    ["a", "b"],
  ],
])("%s stay what they are, until a switch makes a joint of them", (_, old, free, parts) => {
  const start = choiceOf(old, noLine);
  const draft: Draft = { ...fresh, ...start, start, id: "j", before: old };
  expect(isChanged(draft)).toBe(false);
  expect(jointOf(draft, "j", "")).toEqual(JSON.parse(JSON.stringify(old)));
  expect(switchesOf(draft)).toEqual(free);
  const joint = jointOf({ ...draft, ...withFree(draft, FREE.rigid) }, "j", "");
  const offset = old.offset ? { offset: [0, 0, old.offset] } : {};
  const over = old.reverse ? { reverse: true } : {};
  expect(joint).toMatchObject({ kind: "rigid", parts, places: [offset, over] });
});

test("an edge on a face has a name of its own", () => {
  const edge = { on: "b/top & b/left" };
  const old = { ...related("align", [{ on: "a/top" }, edge]), reverse: undefined };
  expect(nameOfKind(old)).toBe("Edge on a face");
  const choice = choiceOf(old, (on) => on.includes(" & "));
  expect(choice).toMatchObject({ kind: "align", onFace: true });
  expect(switchesOf(choice)).toBeUndefined();
  const between = { between: ["a/left", "a/right"] as [string, string] };
  const halfway = { ...old, kind: "center" as const, sides: [between, edge] as [object, object] };
  const again = choiceOf(halfway, (on) => on.includes(" & "));
  expect(jointOf({ ...fresh, ...again, before: halfway }, "j", "")).toEqual(
    JSON.parse(JSON.stringify(halfway)),
  );
});
