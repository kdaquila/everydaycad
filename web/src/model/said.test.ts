// @vitest-environment node

import { expect, test } from "vite-plus/test";

import type { EcadDocument, Extrude, Step } from "@/format";

import { inPanelWords } from "./said";

const solid = (id: string, name: string, operation: Extrude["operation"]): Extrude => ({
  id,
  name,
  kind: "extrude",
  part: "body",
  sketch: "drawn",
  operation,
  extent: { kind: "distance", distance: 5 },
});
const steps: Step[] = [
  { id: "half", name: "Half", kind: "mirror", part: "body", repeats: ["peg"], across: "XZ" },
  { id: "thin", name: "Thin", kind: "shell", part: "body", thickness: 2 },
  {
    id: "drawn",
    name: "Drawn",
    kind: "sketch",
    on: "XY",
    points: [{ id: "p1", at: [0, 0] }],
    shapes: [
      { id: "l1", kind: "line", start: "p1", end: "p2" },
      { id: "l2", kind: "line", start: "p2", end: "p1", name: "felt seat" },
    ],
    constraints: [],
    dimensions: [],
  },
  solid("block", "Block", "new"),
  solid("hole-2", "Hole 2", "cut"),
  solid("peg", "Peg", "add"),
  {
    id: "row",
    name: "Row",
    kind: "array",
    part: "body",
    repeats: ["peg"],
    shape: { kind: "line", count: 4, axis: "X", distance: 9 },
  },
  {
    id: "rim",
    name: "Rim",
    kind: "fillet",
    part: "body",
    groups: [{ edges: ["block/l1 & block/top"], radius: 1 }],
  },
  {
    id: "both",
    name: "Both",
    kind: "combine",
    part: "body",
    operation: "join",
    others: [{ part: "other" }],
  },
  { id: "motor", name: "Motor", kind: "import", part: "body", file: "motor.step", solid: "a" },
  { id: "lid", name: "Lid", kind: "plane", place: { kind: "lean", on: "XY", offset: 3 } },
];
const document: EcadDocument = {
  id: "d",
  name: "D",
  parts: [{ id: "body", name: "Body" }],
  steps,
  joints: [],
};

const pieces = (text: string) => inPanelWords(text, [document], null);
const said = (text: string) =>
  pieces(text)
    .map((piece) => piece.text)
    .join("");
const things = (text: string) =>
  pieces(text).flatMap(({ thing }) => (thing ? [`${thing.kind} ${thing.name}`] : []));

test("faces and edges in a message are called what the panels call them", () => {
  const room = 'Between "block/l1" and "hole-2/o1" there are only 16 mm. That leaves no room.';
  expect(said(room)).toBe(
    'Between "Side of Block" and "Wall of Hole 2" there are only 16 mm. That leaves no room.',
  );
  expect(things(room)).toEqual(["face block/l1", "face hole-2/o1"]);
  const edge = `"block/l1 & block/top[near block/l3]" can't be rounded by 9 mm.`;
  expect(said(edge)).toBe(`"Top of Block" can't be rounded by 9 mm.`);
  expect(things(edge)).toEqual(["edge block/l1 & block/top[near block/l3]"]);
  expect(said(`"block/p1" can't be rounded.`)).toBe(`"Corner of Block" can't be rounded.`);
  expect(said('There is no corner "block/l1 & block/l2 & block/top".')).toBe(
    'There is no corner "Corner of Body".',
  );
});

test.each([
  ["row/3(peg/top)", "Top of Peg, copy 3 of Row", "face"],
  ["row/3(peg/l1) & block/top", "Between Peg and Block, copy 3 of Row", "edge"],
  ["thin/inside(block/p1)", "Corner of Thin", "edge"],
  ["thin/inside(block/p1)[near thin/inside(block/l1)]", "Corner of Thin", "edge"],
  ["block/l1 & block/top[from block/l2, to block/l4, along x and -y]", "Top of Block", "edge"],
  ["thin/outside(block/l1)", "Outside of Thin", "face"],
  ["both/from(thin/inside(block/p1))", "Corner of Thin", "edge"],
  ["rim/side(block/p1)", "Face of Rim", "face"],
  ["row/p2(peg/p1)", "Corner of Peg, copy p2 of Row", "edge"],
  ["half/2(row/3(peg/top))", "Top of Peg, copy 3 of Row, other side of Half", "face"],
  ["both/from(peg/top)", "Top of Peg", "face"],
  ["rim/side(block/l1+block/top)", "Face of Rim", "face"],
  ["block/l1(w1)", "Side of Block", "face"],
  ["block/l1(start)", "Side of Block", "face"],
  ["block/l2(end)", "felt seat of Block", "face"],
  ["block/top (1 of 2)", "Top of Block", "face"],
  ["block/felt seat", "Side of Block", "face"],
  ["motor/flat z 4.5 at 1 -2 4.5 size 20", "Flat face of Body", "face"],
  ["motor/edge at 0 0 4 size 20", "Edge of Body", "edge"],
])("the name %s in quotes and in a sentence", (name, words, kind) => {
  expect(said(`It is "${name}".`)).toBe(`It is "${words}".`);
  expect(said(`Fillet on ${name}.`)).toBe(`Fillet on ${words}.`);
  expect(things(`Fillet on ${name}.`)).toEqual([`${kind} ${name}`]);
});

test("different ones with the same words are told apart", () => {
  expect(said('Between "block/l1" and "block/l3" there are only 2 mm.')).toBe(
    'Between "Side of Block" and another "Side of Block" there are only 2 mm.',
  );
  expect(said('"block/l1" and "block/l1"')).toBe('"Side of Block" and "Side of Block"');
  expect(said("It is now 3 faces: block/l1, block/top, block/l3. Pick one.")).toBe(
    "It is now 3 faces: 2 × Side of Block, Top of Block. Pick one.",
  );
});

test("the sentence goes on after an imported face", () => {
  expect(said("On motor/flat z 4 at (10, 0) mm.")).toBe("On Flat face of Body at (10, 0) mm.");
});

test("a sentence about the whole file only uses words that fit in every document", () => {
  const other = { ...document, id: "e", steps: [solid("block", "Lid", "new")] };
  const inBoth = (text: string) =>
    inPanelWords(text, [document, other], null)
      .map((piece) => piece.text)
      .join("");
  expect(inBoth("On block/top, peg/top.")).toBe("On block/top, Top of Peg.");
});

test("a face that is gone isn't mixed up with those that are there", () => {
  const gone = 'There is no face "block/l9" at this point. Did you mean "block/l1"?';
  expect(said(gone)).toBe(
    'The face "Side of Block" isn\'t there at this point. Did you mean another "Side of Block"?',
  );
  const tied =
    'What this is tied to is lost: There is no edge "block/l9 & block/top" at this point.';
  expect(said(tied)).toBe(
    'What this is tied to is lost: The edge "Top of Block" isn\'t there at this point.',
  );
});

test.each([
  'There is no face "gone/top" at this point.',
  'It is on "row/3(gone/top)".',
  "The file block/motor.step isn't there.",
  "It is in pictures/block/l1/plan.png.",
  '"lid/x" is turned.',
  '"block/2" has to be more than 0.',
  '"block/l1 & block/top|1" is held.',
  "It moves 3 mm/s and/or stops.",
  'Use the name of an edge, such as "block/l1 & block/top".',
  'Names can change, so write "block/l2" instead of "block/felt seat".',
  "Nothing to see here.",
])("what isn't known stays as it is: %s", (text) => {
  expect(said(text)).toBe(text);
  expect(things(text)).toEqual([]);
});

test("a tie to a line that was deleted is told by the name of its sketch", () => {
  expect(said('Sketch "drawn" has no point or shape "o1". There is: p1, l1.')).toBe(
    "What this was tied to in Drawn isn't there any more.",
  );
  const unknown = 'Sketch "other" has no point or shape "o1".';
  expect(said(unknown)).toBe(unknown);
});
