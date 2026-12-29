// @vitest-environment node
// Combines the same parts with the Python API, and compares the files.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { EcadDocument, EcadFile, PartPlace } from "@/format";

import { bodiesIn, stayingIn } from "./bodies";
import { hasMoved, otherPart, usedUp, within } from "./combining";
import { calledOnCopies } from "./copies";
import { duplicateParts } from "./duplicating";
import { addCombine, changeCombine, type Combined } from "./edits";
import { carryOut, planRemoval } from "./removing";

const script = `
import json
import everydaycad as ecad
from everydaycad import format, removing

def bar(name, at=0, document="bench"):
    part = model.add_part(name, document=document)
    sketch = part.add_sketch(f"{name} outline")
    sketch.rectangle(20, 10, at=(0, at))
    part.extrude(sketch, 5, name=f"{name} plate")
    return part

model = ecad.new("Bench")
home = next(iter(model.documents.values()))
base, peg, pin, lid = bar("Base"), bar("Peg", 8), bar("Pin", 16), bar("Lid", 24)
base.turn(35, around=(1, 2, 0))
base.move((3, 4, 5))
peg.turn(-20, around=(0, 0, 1))
model.add_rigid_group("Handle", [base, peg, lid])
model.add_joint("Rest", base, pin, ("base-plate/top", "pin-plate/top"))
lid.grounded = True

def now():
    model._keep_places(home.data)
    return json.loads(format.to_text(model.file))

cases = []
def compare(name, do, **asked):
    before = now()
    do()
    cases.append(dict(name=name, before=before, after=now(), **asked))

def remove(thing, **asked):
    compare(f"without {thing.id}", lambda: thing.remove("remove"), remove=asked)

def undo(count=1):
    global model, home
    model = ecad.Model(format.parse(json.dumps(cases[-count]["before"]))[0], memory=model._memory)
    home = next(iter(model.documents.values()))

part = lambda id: model.parts[id]
def join():
    part("peg").combine(part("pin"), name="First")
def cut():
    part("base").combine([part("peg"), part("lid")], "cut", name="Second", keep=True)
def intersect():
    part("base").combine(part("peg"), "intersect", name="Third")
compare("a join", join, add=["First", "peg", ["pin"], "join"])
compare("a cut that keeps", cut, add=["Second", "base", ["peg", "lid"], "cut", True])
compare("an intersect", intersect, add=["Third", "base", ["peg"], "intersect"])
part("base").fillet("pin-plate/l1 & pin-plate/top", 0.5, name="Soft")
hollow = part("base").shell(1, "peg-plate/top", name="Hollow")
hollow.set_walls("pin-plate/l3", 2)
part("base").move((0, 0, 30))
data = now()
[here] = data["documents"]
here["notes"] = [
    dict(id=f"note-{id}", text="Look", spot=dict(kind="face", part=id, on="pin-plate/top"))
    for id in ("base", "pin")
]
here["steps"].append(dict(
    id="late", name="Late", kind="sketch", part="base", on="peg-plate/top",
    points=[], shapes=[], constraints=[], dimensions=[],
))
rest = json.dumps(here["joints"][0]).replace("base-plate/top", "pin-plate/l1").replace("pin-plate/top", "lid-plate/top")
here["joints"].append({**json.loads(rest), "id": "lid-on", "name": "Lid on", "parts": ["base", "lid"]})
model = ecad.Model(format.parse(json.dumps(data))[0], memory=model._memory)
home = next(iter(model.documents.values()))
rules = dict(
    file=now(),
    used={id: step.id for id, step in format.used_up(home.data).items()},
    within={id: sorted(all) for id, all in format.within(home.data).items()},
    bodies=format.bodies(home.data),
    staying=sorted(format.staying(home.data)),
)
compare("kept after all", lambda: setattr(model.combines["third"], "keep", True), change=["third", {"keep": True}])
compare("used up again", lambda: setattr(model.combines["third"], "keep", False), change=["third", {"keep": False}])
undo(2)
compare("others", lambda: model.combines["third"].use(part("lid")), change=["third", {"others": ["lid"]}])
undo()
remove(model.combines["third"], steps=["third"])
undo()
remove(model.combines["first"], steps=["first"])
undo()
remove(part("base"), parts=["base"])
undo()
remove(part("pin"), parts=["pin"])
undo()
by = (0, 0, 50)
compare("a copy", lambda: home.duplicate_parts(["base"], by), copy=dict(parts=["base"], by=by))

model.add_document("Works")
model.insert_part("base", document="works", name="Slab")
model.insert_part("slab", document=model.add_document("Yard"), name="Block")
file = model.file
copies = [[it.id, called] for it, called in format.called_on_copies(file, "pin", "pin-plate")]
print(json.dumps(dict(cases=cases, rules=rules, copies=copies, copied=json.loads(format.to_text(file)))))
`;

interface Case {
  name: string;
  before: EcadFile;
  after: EcadFile;
  add?: [string, string, string[], Combined["operation"], boolean?];
  change?: [string, { keep?: boolean; others?: string[] }];
  remove?: { steps?: string[]; parts?: string[] };
  copy?: { parts: string[]; by: [number, number, number] };
}

const inShort = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value), (_, each: unknown) =>
    typeof each === "number" ? Number(each.toFixed(7)) + 0 : each,
  );

const othersOn = ({ parts }: EcadDocument, part: string, others: string[]) => {
  const placeOf = (id: string) => parts.find((it) => it.id === id)?.place;
  const [first, ...more] = others.map((id) => otherPart(part, id, placeOf));
  if (!first) throw new Error("Nothing is used.");
  return [first, ...more] satisfies Combined["others"];
};

function same({ before, add, change, remove, copy }: Case): EcadFile | undefined {
  const document = before.documents[0]!;
  if (add) {
    const [name, part, others, operation, keep] = add;
    const chosen = { name, part, others: othersOn(document, part, others), operation, keep };
    return addCombine(before, document.id, chosen);
  }
  if (change) {
    const [id, { keep, others }] = change;
    const step = document.steps.find((it) => it.id === id);
    if (step?.kind !== "combine") throw new Error("There is no such step.");
    return changeCombine(before, id, {
      ...step,
      keep,
      ...(others && { others: othersOn(document, step.part, others) }),
    });
  }
  if (remove) return carryOut(before, document.id, planRemoval(document, remove), true);
  return duplicateParts(before, document.id, {
    parts: new Set(copy?.parts),
    by: copy!.by,
    outside: [],
    into: ["handle"],
    seats: [],
  })?.file;
}

test("the page and the Python API combine the same", () => {
  const output = execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: path.resolve(import.meta.dirname, "../../../engine"),
    encoding: "utf8",
    maxBuffer: 2 ** 24,
  });
  const {
    cases,
    rules,
    copies,
    copied,
  }: {
    cases: Case[];
    rules: { file: EcadFile } & Record<"used" | "within" | "bodies" | "staying", unknown>;
    copies: [string, string][];
    copied: EcadFile;
  } = JSON.parse(output);
  expect(cases.length).toBe(11);
  for (const each of cases) {
    const { name, after } = each;
    expect({ name, file: inShort(same(each)) }).toEqual({ name, file: inShort(after) });
  }

  const document = rules.file.documents[0]!;
  expect(Object.fromEntries([...usedUp(document)].map(([id, step]) => [id, step.id]))).toEqual(
    rules.used,
  );
  expect(
    Object.fromEntries([...within(document)].map(([id, all]) => [id, [...all].toSorted()])),
  ).toEqual(rules.within);
  expect(Object.fromEntries(bodiesIn(document))).toEqual(rules.bodies);
  expect([...stayingIn(document)].toSorted()).toEqual(rules.staying);
  const onCopies = calledOnCopies(copied, "pin", "pin-plate");
  expect(onCopies.map((it) => [it.document.id, it.called])).toEqual(copies);
}, 60_000);

const placeOf = (id: string): PartPlace => ({ moved: id === "peg" ? [1, 2, 0] : [1, 0, 0] });

test("a part that is kept can have moved since", () => {
  expect(hasMoved("base", { part: "peg", place: { moved: [0, 2, 0] } }, placeOf)).toBe(false);
  expect(hasMoved("base", { part: "peg" }, placeOf)).toBe(true);
});
