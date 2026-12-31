// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { Marker } from "@/state/edits";

import { EMPTY, picksIn, pickNext, placingOf, typedIn } from "./reading";
import type { Base, Draft, Kind, Taken } from "./state";

const flat = (on: string): Taken => ({ as: "flat", on });
const corner = (on: string): Taken => ({ as: "spot", at: "corner", on });
const center = (on: string): Base => ({ as: "spot", at: "center", on });
/** An edge, as each kind takes it. */
const edge = (on: string, kind: Kind): Taken => {
  const middle: Base = { as: "spot", at: "middle", on };
  if (kind === "point") return { ...middle, or: [{ as: "line", on }] };
  return { as: "line", on, ...(kind === "ucs" && { or: [middle] }) };
};
const hole = (on: string, kind: Kind): Taken =>
  kind === "point"
    ? { ...center(on), or: [{ as: "straight", on }] }
    : { as: "straight", on, or: [center(on)] };

/** The place that these clicks give, one after the other. */
function clicked(kind: Kind, ...clicks: Taken[]) {
  const start = { picks: [] as Draft["picks"], slot: 0 };
  const picked = clicks.reduce((now, pick) => pickNext({ kind, ...now }, pick, () => false), start);
  return placingOf({ ...EMPTY, kind, documentId: "", isTouched: false, ...picked })?.place;
}
const centerAt = (on: string) => ({ kind: "center", on });
const ref = ({ at, on }: Base) => ({ kind: at, on });

test("what is clicked for a plane decides how it is placed", () => {
  const [a, b, c] = [corner("a"), corner("b"), corner("c")];
  expect(clicked("plane", flat("XY"))).toEqual({ kind: "lean", on: "XY" });
  expect(clicked("plane", flat("top"), flat("floor"))).toEqual({
    kind: "middle",
    between: ["top", "floor"],
  });
  expect(clicked("plane", a, b)).toBeUndefined();
  expect(clicked("plane", a, b, c)).toEqual({ kind: "through", through: [a, b, c].map(ref) });
  // The order makes no difference where it means nothing.
  const square = { kind: "square", on: "e", through: ref(a) };
  expect(clicked("plane", edge("e", "plane"), a)).toEqual(square);
  expect(clicked("plane", a, edge("e", "plane"))).toEqual(square);
  expect(clicked("plane", { as: "round", on: "pin" })).toEqual({ kind: "touching", on: "pin" });
});

test("holes stand for their axis or their center, whichever fits the rest", () => {
  const [one, two, three] = ["h1", "h2", "h3"].map((on) => hole(on, "plane"));

  expect(clicked("plane", one!)).toEqual({ kind: "square", on: "h1", through: centerAt("h1") });
  expect(clicked("plane", one!, two!)).toEqual({
    kind: "square",
    on: "h1",
    through: centerAt("h2"),
  });
  expect(clicked("plane", one!, two!, three!)).toEqual({
    kind: "through",
    through: [centerAt("h1"), centerAt("h2"), centerAt("h3")],
  });
  expect(clicked("axis", one!)).toEqual({ kind: "along", on: "h1" });
  expect(clicked("axis", one!, two!)).toEqual({
    kind: "through",
    through: [centerAt("h1"), centerAt("h2")],
  });
  expect(clicked("axis", flat("top"), one!)).toEqual({
    kind: "square",
    on: "top",
    through: centerAt("h1"),
  });
});

test("a point can be on something, or where two things meet", () => {
  const line = edge("e", "point");
  expect(clicked("point", line)).toEqual({ kind: "middle", on: "e" });
  expect(clicked("point", hole("h", "point"))).toEqual({ kind: "center", on: "h" });
  expect(clicked("point", flat("top"))).toEqual({ kind: "measured", on: "top" });
  const meeting = { kind: "meeting", on: "e", through: "top" };
  expect(clicked("point", line, flat("top"))).toEqual(meeting);
  expect(clicked("point", flat("top"), line)).toEqual(meeting);
  expect(clicked("point", line, edge("f", "point"))).toEqual({ ...meeting, through: "f" });
});

test("a UCS gets its place first, with the directions of that, and then z and x", () => {
  const top: Taken = { ...flat("top"), or: [center("top")] };
  const at = ref(center("top"));
  expect(clicked("ucs", top)).toEqual({ at, z: "top" });
  expect(clicked("ucs", corner("a"))).toEqual({ at: ref(corner("a")) });
  expect(clicked("ucs", top, edge("e", "ucs"))).toEqual({ at, z: "e" });
  expect(clicked("ucs", top, edge("e", "ucs"), edge("f", "ucs"))).toEqual({ at, z: "e", x: "f" });
  // A corner has no direction, so it can only be another place. The z that was picked stays.
  expect(clicked("ucs", top, edge("e", "ucs"), corner("a"))).toEqual({
    at: ref(corner("a")),
    z: "e",
  });
});

test("an axis has no place, so a UCS that starts with one still asks for that", () => {
  const axis: Taken = { as: "straight", on: "hinge/axis" };
  expect(clicked("ucs", axis)).toBeUndefined();
  const top: Taken = { ...flat("top"), or: [center("top")] };
  expect(clicked("ucs", axis, top)).toEqual({ at: ref(center("top")), z: "hinge/axis" });
});

test("a click takes the place of what it doesn't go with, and takes itself out again", () => {
  expect(clicked("plane", flat("top"), edge("e", "plane"))).toEqual({ kind: "lean", on: "e" });
  expect(clicked("plane", corner("a"), corner("b"), flat("top"))).toEqual({
    kind: "lean",
    on: "top",
  });
  expect(clicked("plane", flat("a"), flat("b"), flat("c"))).toMatchObject({ between: ["a", "c"] });
  expect(clicked("plane", flat("a"), flat("b"), flat("a"))).toEqual({ kind: "lean", on: "b" });
});

test("something that is gone is replaced where it was", () => {
  const picks = ["a", "b", "c"].map(corner);
  const next = pickNext({ kind: "plane", picks, slot: 0 }, corner("d"), ({ on }) => on === "b");
  expect(next.picks.map((pick) => pick?.on)).toEqual(["a", "d", "c"]);
});

const at = { kind: "corner", on: "p/a & p/b & p/c" } as const;
const all: { [Each in Kind]: Extract<Marker, { kind: Each }>["place"][] } = {
  plane: [
    { kind: "lean", on: "XY", at: [1, "w"], offset: 3, toward_x: 4, toward_y: 5 },
    { kind: "lean", on: "p/a & p/top", face: "p/top" },
    { kind: "lean", on: "row/l1" },
    { kind: "middle", between: ["f/ucs", "p/top"] },
    {
      kind: "through",
      through: [at, { kind: "point", on: "origin" }, { kind: "middle", on: "row/l1" }],
    },
    { kind: "square", on: "Z", through: at },
    { kind: "square", on: "p/c1", through: { kind: "center", on: "p/c1" } },
    { kind: "touching", on: "p/c1", angle: "w" },
  ],
  axis: [
    { kind: "along", on: "h/axis", reverse: true },
    { kind: "through", through: [at, { kind: "point", on: "f/ucs" }] },
    { kind: "square", on: "XY", through: at, reverse: true },
    { kind: "meeting", between: ["XY", "p/a"] },
  ],
  point: [
    { kind: "point", on: "origin" },
    { kind: "middle", on: "p/a & p/top" },
    { kind: "center", on: "p/top" },
    at,
    { kind: "measured", on: "t/plane", at: [1, 2], offset: "w" },
    { kind: "meeting", on: "Z", through: "p/top" },
    { kind: "meeting", on: "f/ucs", through: "f/ucs" },
    { kind: "meeting", on: "row/l1", through: "X" },
  ],
  ucs: [
    { at },
    { at, x: "row/l1" },
    { at, z: "p/top", x: "X", reverse: true, turn: 30, offset: [1, 0, "w"] },
  ],
};

test.each(
  Object.entries(all).flatMap(([kind, places]) => places.map((place) => ({ kind, place }))),
)("opening a $kind gives the same place: $place", ({ kind: name, place }) => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The keys of an object are only text.
  const kind = name as Kind;
  const found = picksIn(kind, place, (on) => on.startsWith("row/") || on.includes(" & "));
  const picks =
    kind === "ucs"
      ? ["at", "z", "x"].map((slot) => found.find(({ field }) => field === slot)?.pick)
      : found.map(({ pick }) => pick);
  const draft: Draft = {
    kind,
    documentId: "",
    slot: 0,
    picks,
    isTouched: false,
    ...typedIn(place),
  };
  expect(placingOf(draft)?.place).toEqual(place);
});
