// @vitest-environment node
// Puts parts in the same places with `placing.py`, and compares every number.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { Vector3 } from "three";
import { expect, test } from "vite-plus/test";

import type { PartPlace } from "@/format";

import {
  andThen,
  DRAWN,
  moving,
  type Placing,
  placingOf,
  pointIn,
  turning,
  undone,
  writtenOf,
} from "./placing";

type Triple = [number, number, number];
interface Turned {
  angle: number;
  around: Triple;
  about: Triple;
}

const turns: Turned[] = [
  0, 1e-7, 0.5, 90, -90, 179.9999999, 180, -180, 270, 359, 720, 1000,
].flatMap((angle) =>
  [
    [0, 0, 1],
    [0, -1, 0],
    [1, 1, 1],
    [1, -1, 0],
    [-3, 2, 1e-9],
    [1e200, 0, 1],
  ].map((around) => ({
    angle,
    around: [around[0]!, around[1]!, around[2]!],
    about: [12.3, -4.5, 6.7],
  })),
);
const BY: Triple = [1.25, -300, 0.1];
const AT: Triple = [90, -70, 50];

const answersOf = (placing: Placing) => ({
  written: writtenOf(placing) ?? null,
  at: pointIn(placing, new Vector3(...AT)).toArray(),
  back: pointIn(undone(placing), new Vector3(...AT)).toArray(),
});

const inPython = `
import json, sys
from everydaycad.placing import DRAWN, Placing, moving, turning

def answers(placing):
    written = placing.written()
    return {
        "written": written and written.model_dump(mode="json", exclude_none=True),
        "at": placing.point(${JSON.stringify(AT)}),
        "back": placing.undone.point(${JSON.stringify(AT)}),
    }

found, whole = [], DRAWN
for turn in json.load(sys.stdin):
    one = turning(turn["angle"], turn["around"], turn["about"]).then(moving(${JSON.stringify(BY)}))
    whole = Placing.of(whole.then(one).written())
    found.append([answers(one), answers(whole)])
print(json.dumps(found))
`;

/** As the engine's numbers can differ in the last digit, which is far less than an atom. */
function expectSame(mine: ReturnType<typeof answersOf>, theirs: ReturnType<typeof answersOf>) {
  const numbers = ({ written, at, back }: typeof mine) => [
    ...at,
    ...back,
    ...(written?.moved ?? [0, 0, 0]),
    // Of hardly any turn, nobody can tell what it goes around.
    ...[written?.turned].flatMap((turn) =>
      turn ? [turn.angle, ...(Math.abs(turn.angle) > 0.01 ? turn.around : [])] : [],
    ),
  ];
  expect(Object.keys(mine.written ?? {})).toEqual(Object.keys(theirs.written ?? {}));
  const expected = numbers(theirs);
  numbers(mine).forEach((each, index) => expect(each).toBeCloseTo(expected[index]!, 9));
}

test("the page and the engine agree on where a part is", () => {
  const root = path.resolve(import.meta.dirname, "../../../engine");
  const answer = execFileSync("uv", ["run", "--directory", root, "python", "-c", inPython], {
    input: JSON.stringify(turns),
    encoding: "utf8",
  });
  const theirs: ReturnType<typeof answersOf>[][] = JSON.parse(answer);
  expect(theirs).toHaveLength(turns.length);
  let whole = DRAWN;
  turns.forEach(({ angle, around, about }, index) => {
    const one = andThen(turning(angle, around, about), moving(...BY));
    whole = placingOf(writtenOf(andThen(whole, one)));
    expectSame(answersOf(one), theirs[index]![0]!);
    expectSame(answersOf(whole), theirs[index]![1]!);
  });
}, 60_000);

test("a place that is read and written again stays the same", () => {
  const places: PartPlace[] = [
    { moved: [1, 0, -2.5] },
    { turned: { angle: 30, around: [0, 0, 1] } },
    { moved: [0.1, 0.2, 0.3], turned: { angle: 180, around: [1, 0, 0] } },
    { turned: { angle: -45.5, around: [0, 1, 0] } },
  ];
  for (const place of places) expect(writtenOf(placingOf(place))).toEqual(place);
});

test("nothing but rounding errors is where it was drawn", () => {
  let placing = DRAWN;
  for (let step = 0; step < 48; step++) {
    const about = pointIn(placing, new Vector3(20.0333, -117.25, 3.1)).toArray();
    placing = placingOf(writtenOf(andThen(placing, turning(7.5, [1, 2, 3], about))));
  }
  expect(writtenOf(placing)).toBeUndefined();
  expect(writtenOf(turning(30, [0, 0, 0]))).toBeUndefined();
});
