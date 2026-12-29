// @vitest-environment node
// Makes, deletes and copies the same arrays with the Python API, and compares the files.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { EcadFile } from "@/format";
import type { ArrayCopies } from "@/server/messages";
import { duplicateParts } from "@/state/duplicating";
import { addArray, changeArray, type Repeated } from "@/state/edits";
import { carryOut, carryOutCopies, planCopies, planRemoval } from "@/state/removing";

const script = `
import json
import everydaycad as ecad
from everydaycad import format

model = ecad.new("Bench")
home = next(iter(model.documents.values()))
def bar(name, at=0, on=None, part=None):
    part = part or model.add_part(name)
    sketch = part.add_sketch(f"{name} outline", on=on or "XY")
    sketch.circle(6, at=(at, 0))
    return part.extrude(sketch, 5, name=name)

plate = model.add_part("Plate")
sketch = plate.add_sketch("Plate outline")
sketch.rectangle(200, 100)
slab = plate.extrude(sketch, 5, name="Slab")
peg = bar("Peg", -80, slab.top, plate)
pin = bar("Pin", -60, slab.top, plate)
bolt, nut = bar("Bolt", 0).part, bar("Nut", 20).part
bolt.move((0, 0, 50))
nut.move((0, 0, 50))

def now():
    model.rebuild()
    model._keep_places(home.data)
    return json.loads(format.to_text(model.file))

cases = []
def compare(name, do, **asked):
    before = now()
    do()
    cases.append(dict(name=name, before=before, after=now(), **asked))
def undo():
    global model, home
    model = ecad.Model(format.parse(json.dumps(cases[-1]["before"]))[0], memory=model._memory)
    home = next(iter(model.documents.values()))
def remove(what, id, **asked):
    compare(f"without {id}", lambda: getattr(model, what)[id].remove("remove"), remove=asked)
    undo()

compare("steps in a row", lambda: plate.array_line([peg, pin], "X", 40, count=3, name="Row", skip=[3]),
    add=dict(name="Row", part="plate", repeats=["peg", "pin"], skip=[3],
        shape=dict(kind="line", count=3, axis="X", distance=40)))
compare("another count", lambda: setattr(model.arrays["row"], "count", 4), change=["row", {"count": 4}])
model.parts["plate"].fillet("row/2(peg/o1) & row/2(peg/top)", 0.5, name="Soft")
model.array_line([model.parts["bolt"], model.parts["nut"]], "Y", 30, count=4, name="Rank")
now()
remove("steps", "peg", steps=["peg"])
remove("arrays", "row", steps=["row"])
remove("arrays", "rank", steps=["rank"])
remove("parts", "nut", parts=["nut"])
[second, *_] = [it.id for it in model.parts.values() if it.id not in ("plate", "bolt", "nut")]
remove("parts", second, parts=[second])
for parts in (["plate"], ["bolt"], [second]):
    compare(f"copies of {parts}", lambda: home.duplicate_parts(parts, (0, 0, 90)), copy=parts)
    undo()
print(json.dumps(cases))
`;

interface Case {
  name: string;
  before: EcadFile;
  after: EcadFile;
  add?: Repeated & { name: string };
  change?: [string, { count: number }];
  remove?: { steps?: string[]; parts?: string[] };
  copy?: string[];
}

/** Where the engine says that the copies of the second array are. */
const RANK: ArrayCopies = {
  id: "rank",
  middle: [0, 0, 0],
  copies: ["2", "3", "4"].map((id, at) => ({ id, place: { moved: [0, 30 * (at + 1), 0] } })),
};

function same({ before, add, change, remove, copy }: Case): EcadFile | undefined {
  const document = before.documents[0]!;
  if (add) return addArray(before, document.id, add);
  if (change) {
    const step = document.steps.find(({ id }) => id === change[0]);
    if (step?.kind !== "array" || step.shape.kind !== "line") throw new Error("No such array.");
    return changeArray(before, step.id, { ...step, shape: { ...step.shape, ...change[1] } });
  }
  if (remove) {
    const copies = planCopies(before, remove.parts ?? [], document.id, remove);
    const next = carryOut(before, document.id, planRemoval(document, remove), true);
    return carryOutCopies(next, copies);
  }
  return duplicateParts(before, document.id, {
    parts: new Set(copy),
    by: [0, 0, 90],
    outside: [],
    into: [],
    seats: [],
    arrays: [RANK],
  })?.file;
}

const inShort = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value), (_, each: unknown) =>
    typeof each === "number" ? Number(each.toFixed(7)) + 0 : each,
  );

test("the page and the Python API change arrays in the same way", () => {
  const output = execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: path.resolve(import.meta.dirname, "../../../engine"),
    encoding: "utf8",
    maxBuffer: 2 ** 24,
  });
  const cases: Case[] = JSON.parse(output);
  expect(cases).toHaveLength(10);
  for (const each of cases) {
    const { name, after } = each;
    expect({ name, file: inShort(same(each)) }).toEqual({ name, file: inShort(after) });
  }
}, 60_000);
