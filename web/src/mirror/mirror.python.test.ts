// Makes, changes and deletes the same mirrors with the Python API, and compares the files.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { EcadFile } from "@/format";
import { solidForTest } from "@/model/solidForTest";
import type { SketchPlane } from "@/server/messages";
import { useServer } from "@/server/store";
import { openForTest } from "@/state/openForTest";
import { carryOut, planRemoval } from "@/state/removing";

import { draftOf, fileWith } from "./choices";
import type { Draft } from "./state";

const script = `
import json
import everydaycad as ecad
from build123d import Plane
from everydaycad import format

model = ecad.new("Bench")
home = next(iter(model.documents.values()))
right = model.add_part("Right")
foot = right.add_sketch("Foot")
foot.rectangle(30, 20, at=(10, 0))
slab = right.extrude(foot, 5, name="Slab")
def boss(name, at):
    sketch = right.add_sketch(f"{name} spot", on=slab.top)
    sketch.circle(4, at=(at, 0))
    return right.extrude(sketch, 5, name=name)
peg, pin = boss("Peg", 5), boss("Pin", 12)
post = model.add_part("Post")
sketch = post.add_sketch("Post foot")
sketch.rectangle(10, 10, at=(100, 0))
post.extrude(sketch, 50, name="Post")
post.add_plane("Wall", "XZ", offset=8)
right.place(moved=(7, 8, 9), turned=(30, (1, 2, 3)))
post.place(moved=(-3, 0, 0), turned=(20, "X"))

def now():
    return json.loads(format.to_text(model.file))

cases = []
def compare(name, do, **asked):
    global model, home
    before = now()
    do()
    cases.append(dict(name=name, before=before, after=now(), **asked))
def undo():
    global model, home
    model = ecad.Model(format.parse(json.dumps(cases[-1]["before"]))[0], memory=model._memory)
    home = next(iter(model.documents.values()))

def drawn(plane):
    return dict(at=[*plane.origin], x=[*plane.x_dir], y=[*plane.y_dir])
def flat(on):
    [face] = [it for it, own in model.rebuild().parts["post"].names.items() if on in own]
    return drawn(Plane(face))
faces = {on: flat(on) for on in ("post/l2", "post/l3")}
planes = [dict(id="wall", plane=drawn(model.rebuild().planes["wall"]))]

for on in ("YZ", "post/l2", "wall/plane"):
    compare(f"another part across {on}", lambda: model.parts["right"].mirrored_copy(on),
        choose=dict(of="parts", part="right", isNew=True, across=on))
    undo()
model.parts["right"].mirrored_copy("YZ")
compare("a mirror image across something else",
    lambda: setattr(model.inserts["right-2"], "across", "post/l3"),
    change=["right-2", dict(across="post/l3")])
compare("the whole part", lambda: model.parts["right"].mirror("XZ", name="Mirror 1"),
    choose=dict(of="parts", part="right", isNew=False, across="XZ"))
compare("two steps", lambda: model.parts["right"].mirror("YZ", ["peg", "pin"], name="Mirror 2"),
    choose=dict(of="steps", part="right", isNew=False, across="YZ", repeats=["peg", "pin"]))
compare("one step, across something else",
    lambda: (model.mirrors["mirror-2"].use("pin"), setattr(model.mirrors["mirror-2"], "across", "XZ")),
    change=["mirror-2", dict(across="XZ", repeats=["pin"])])
model.mirrors["mirror-2"].use(["peg", "pin"])
for what, id in (("steps", "peg"), ("mirrors", "mirror-1"), ("mirrors", "mirror-2"), ("steps", "slab")):
    compare(f"without {id}", lambda: getattr(model, what)[id].remove("remove"), remove=id)
    undo()
print(json.dumps(dict(cases=cases, faces=faces, planes=planes)))
`;

interface Case {
  name: string;
  before: EcadFile;
  after: EcadFile;
  choose?: Partial<Draft>;
  change?: [string, Partial<Draft>];
  remove?: string;
}

function same({ before, choose, change, remove }: Case): EcadFile | undefined {
  const document = before.documents[0]!;
  if (remove !== undefined) {
    const removal = planRemoval(document, { steps: [remove] });
    return carryOut(before, document.id, removal, true);
  }
  const step = document.steps.find(({ id }) => id === change?.[0]);
  const isOurs = step?.kind === "mirror" || step?.kind === "insert";
  const start = isOurs
    ? draftOf(step, document.id)
    : { documentId: document.id, isTouched: true, of: "parts", isNew: false, repeats: [] };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Each case has the rest.
  const draft = { ...start, ...choose, ...change?.[1], isTouched: true } as Draft;
  return fileWith(draft, before, document)?.file;
}

const inShort = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value), (_, each: unknown) =>
    typeof each === "number" ? Number(each.toFixed(7)) + 0 : each,
  );

test("the page and the Python API mirror in the same way", () => {
  const output = execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: path.resolve(import.meta.dirname, "../../../engine"),
    encoding: "utf8",
    maxBuffer: 2 ** 24,
  });
  const found: {
    cases: Case[];
    faces: Record<string, SketchPlane>;
    planes: { id: string; plane: SketchPlane }[];
  } = JSON.parse(output);
  const post = solidForTest("post");
  const [some] = post.faces;
  post.faces = Object.entries(found.faces).map(([name, plane]) => ({
    ...some!,
    name,
    names: [name],
    plane,
  }));
  expect(found.cases).toHaveLength(11);
  for (const each of found.cases) {
    // The solids come after the file, or they would be those of the last one.
    openForTest(each.before);
    useServer.setState({
      solids: {
        name: "a",
        revision: "1",
        parts: [solidForTest("right"), post],
        sketches: [],
        planes: found.planes,
        problems: [],
      },
    });
    const { name, after } = each;
    expect({ name, file: inShort(same(each)) }).toEqual({ name, file: inShort(after) });
  }
}, 60_000);
