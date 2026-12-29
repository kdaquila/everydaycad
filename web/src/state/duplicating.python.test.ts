// @vitest-environment node
// Copies the same parts with the Python API, and compares the files.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import type { EcadDocument, EcadFile, Joint } from "@/format";
import type { JointSeat } from "@/server/messages";

import {
  duplicateParts,
  groupedWithGround,
  heldByGround,
  outsideGroups,
  outsideJoints,
  whyNotThere,
} from "./duplicating";

const script = `
import json
import everydaycad as ecad
from everydaycad import format
from everydaycad.api import JointPlace
from everydaycad.drawing import draw_plane
from everydaycad.rebuild import Memory
from everydaycad.worker import _tie

memory = Memory()  # so that parts that are alike in several of these are only built once

def new(name):
    return ecad.Model(ecad.new(name).file, memory=memory)

def bar(model, name, at=0, document="rail"):
    part = model.add_part(name, document=document)
    sketch = part.add_sketch(f"{name} outline")
    box = sketch.rectangle(40, 10, at=(0, at))
    plate = part.extrude(sketch, 5, name=f"{name} plate")
    hole = part.add_sketch(f"{name} hole outline", on=plate.top)
    hole.circle(4, at=(5, at + 5))
    part.cut(hole, name=f"{name} hole")
    part.fillet(f"{plate.side(box.right_line)} & {plate.top}", 1, name=f"{name} round")
    return part

def rim(part, side="top"):
    own = part.original or part
    [edge] = [
        edge.name for edge in own.edges
        if f"{own.id}-hole/" in edge.name and f"{own.id}-plate/{side}" in edge.name
    ]
    return part.called(edge) if part.original else edge

cases = []

def compare(name, parts, by, **more):
    home = next(iter(model.documents.values()))
    model._keep_places(home.data)
    before = json.loads(format.to_text(model.file))
    built = model.rebuild()
    broken = {it.where.split("/")[3] for it in model.problems}
    seats = [
        {"id": id, "on": [draw_plane(id, on).plane.model_dump() for on in both],
         "tie": built.ties.get(id) and _tie(built.ties[id]).model_dump(exclude_none=True)}
        for id, both in built.joints.items() if id not in broken
    ]
    outside = more.get("outside")
    home.duplicate_parts(parts, by, **more)
    after = json.loads(format.to_text(model.file))
    cases.append(dict(name=name, before=before, seats=seats, parts=parts, by=by,
        outside=outside, after=after))

def compare_alone(*args, **more):
    """Without the copy afterwards, as a file that grows takes longer each time."""
    global model
    was = format.to_text(model.file)
    compare(*args, **more)
    model = ecad.Model(format.parse(was)[0], memory=memory)

model = new("Rail")
model.add_document("Library")
model.set_variable("reach", 60)
frame, hammer = bar(model, "Frame"), bar(model, "Hammer", 20)
hammer.material, hammer.description = "wood", "Along the grain"
frame.turn(35, around=(1, 2, 0))
frame.move((3, 4, 5))
jack = model.insert_part(bar(model, "Bar", 0, "library"), document="rail", name="Jack")
on_frame = JointPlace("frame-plate/top", offset=("reach / 2", 0, 0))
swing = model.add_revolute("Hammer hinge", frame, hammer, (on_frame, rim(hammer)), limits=(-30, 50))
model.add_revolute("Jack hinge", jack, hammer, (rim(jack), rim(hammer)))
swing.drive(angle=10)
compare("a drawn part and a copy", ["hammer", "jack"], (7, -8, 25))
compare("copies of those", ["hammer-2", "jack-2"], (0.1, 0, -1e-3))
compare("only one of them", ["hammer"], (0, 0, 50))
compare("with all that it is joined to", ["hammer"], (0, 0, 70), outside=True)
compare("only a copy", ["jack"], (0, 5, 0), outside=False)
compare("the whole of it", ["frame", "hammer", "jack"], (0, 90, 0))
compare("where they are", ["hammer", "jack"], (0, 0, 0))
compare("those that are alike", ["hammer", "hammer-2", "jack"], (0, 200, 0))

for on, is_first in (("frame", True), ("arm", False)):
    model = new("Rail")
    frame, arm = bar(model, "Frame"), bar(model, "Arm")
    pair = (frame, arm) if is_first else (arm, frame)
    pin = model.add_revolute("Pin", *pair, rim(model.parts[on]), limits=(-9, 60))
    pin.drive(angle=30)
    compare(f"one place on the {on}", ["arm"], (1, 2, 12))

for way in ((0, 0, 1), (0, -1, 0), (1, 0, 0)):
    model = new("Rail")
    frame, arm = bar(model, "Frame"), bar(model, "Arm")
    model.add_revolute("Pin", frame, arm, at=(5, 5, 0), direction=way)
    compare(f"a line in numbers, {way}", ["arm"], (1, 2, 12))

model = new("Rail")
frame, arm = bar(model, "Frame"), bar(model, "Arm")
halfway = JointPlace(("frame-plate/l1", "frame-plate/l3"), offset=(0, 0, 2))
model.add_joint("Rail", frame, arm, (halfway, "arm-plate/top"), slides="xz")
compare_alone("a custom joint between two faces", ["arm"], (1, 2, 30), outside=True)

model = new("Rail")
frame = bar(model, "Frame")
plane = frame.add_plane("Above", on="frame-plate/top", offset=3)
sketch = frame.add_sketch("Both", on=plane)
sketch.rectangle(8, 6)
arm = model.add_part("Arm")
arm.extrude(sketch, 4, name="Arm")
compare("a sketch on another part", ["arm"], (0, 0, 20))

model = new("Rail")
model.set_variable("reach", 5)
frame, arm, post = bar(model, "Frame"), bar(model, "Arm"), bar(model, "Post", 40)
frame.grounded = post.grounded = True
pivot = arm.add_ucs("Pivot", arm.add_point("Tip", on="arm-plate/top", at=(5, 5)))
lean = frame.add_plane("Lean", on="arm-plate/top", offset=2)
model.add_revolute("One", frame, arm, pivot)
model.add_rigid("Two", frame, arm, (JointPlace(lean), JointPlace(lean)))
model.add_revolute("Down", arm, post, at=("reach", "reach - 1", 0), direction=(0, 0, -1))
compare("places on the copied part", ["arm"], (3, 0, 30), outside=True)
compare("grounded ones", ["frame", "post"], (0, 0, 60), outside=False)

model = new("Rail")
table, slab, peg = bar(model, "Table"), bar(model, "Slab"), bar(model, "Peg")
table.turn(90, around=(0, 0, 1))
tip = slab.add_point("Tip", on="slab-plate/top")
model.add_align("Flat", table, slab, ("table-plate/top", "slab-plate/bottom"), offset="2 * 3")
model.add_angle("Way", slab, table, ("slab-plate/l1", "table-plate/l1"), 90, reverse=True)
model.add_center("Line", slab, peg, (rim(slab), rim(peg)), description="Snug")
model.add_align("Spot", peg, slab, ("peg-plate/bottom", tip))
model.add_align("Tips", table, peg, (table.add_point("Tip", on="table-plate/top"), peg.add_point("Tip", on="peg-plate/top")))
compare("relationships that slide along", ["slab", "peg"], (0, 60, 0))
compare("relationships that would pull it back", ["slab"], (0, 7, 30))
compare("along the line of one", ["peg"], (0, 0, 30))

model = new("Rail")
sun, planet = pins = [model.add_part(name) for name in ("Sun", "Planet")]
for number, pin in enumerate(pins):
    outline = pin.add_sketch(f"{pin.name} outline")
    outline.circle(10, at=(10 * number, 0))
    pin.extrude(outline, 5, name=pin.name)
sides = [next(it for it in pin.faces if "/o" in it.name) for pin in pins]
model.add_tangent("Touch", planet, sun, (sides[1], sides[0]))
tilt = model.add_angle("Tilt", sun, planet, ("sun/top", "planet/top"), 0)
model.add_align("Flat", sun, planet, ("sun/top", "planet/top"))
tilt.angle = 40
compare("around another one, and one with a problem", ["planet"], (-10, 10, 0))
compare("where it is, with the one that has a problem", ["planet"], (0, 0, 0))

model = new("Rail")
frame, base, shaft, gear, blade, key = (
    bar(model, name, 20 * at)
    for at, name in enumerate(("Frame", "Base", "Shaft", "Gear", "Blade", "Key"))
)
model.add_rigid("Inside", shaft, gear, "shaft-plate/top")
model.add_rigid_group("Stand", [frame, base])
model.add_rigid_group("Rotor", [shaft, gear, blade], description="Pressed on")
turning = model.add_revolute("Turning", base, shaft, at=(5, 45, 0), direction=(0, 0, 1))
model.add_revolute("Hub", blade, key, at=(5, 85, 0), direction=(0, 0, 1))
turning.drive(angle=20)
compare_alone("a whole group", ["shaft", "gear", "blade"], (0, 0, 30))
compare_alone("what holds the rest of a group", ["shaft", "gear"], (0, 0, 60))
compare_alone("some of a group that hangs on what stays", ["gear", "blade"], (0, 0, 90))
compare_alone("one of a group and what hangs on it", ["blade", "key"], (0, 0, 120))
compare_alone("some of a group, on their own", ["gear", "blade"], (0, 0, 150), outside=False)
compare_alone("some of a group, with everything", ["gear", "blade"], (0, 0, 180), outside=True)
compare_alone("one of a group that stays", ["base"], (0, 0, 210))
compare_alone("a group that stays, and what hangs on it", ["frame", "base", "shaft"], (0, 0, 240))
compare_alone("a group that stays, on its own", ["frame", "base"], (0, 0, 270), outside=False)
model.add_rigid_group("Hoop", [model.parts["key"], model.parts["blade"], model.parts["base"]])
compare_alone("groups that share a part", ["shaft", "key"], (0, 0, 300))
compare_alone("groups that share a part, on their own", ["shaft", "key"], (0, 0, 330), outside=False)
print(json.dumps(cases))
`;

interface Case {
  name: string;
  before: EcadFile;
  after: EcadFile;
  seats: JointSeat[];
  parts: string[];
  by: [number, number, number];
  outside: boolean | null;
}

/** Without the last digits, as sums of sines aren't the same in both. */
const inShort = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value), (_, each: unknown) =>
    typeof each === "number"
      ? Number(each.toFixed(7)) + 0
      : typeof each === "string"
        ? each.replace(/\d+\.\d{7,}/g, (number) => String(Number(Number(number).toFixed(7))))
        : each,
  );

const none = () => [];

test("the page and the Python API make the same copies", () => {
  const output = execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
    cwd: path.resolve(import.meta.dirname, "../../../engine"),
    encoding: "utf8",
    maxBuffer: 2 ** 24,
  });
  const cases: Case[] = JSON.parse(output);
  expect(cases.length).toBe(33);
  for (const { name, before, after, seats, parts, by, outside } of cases) {
    const [document] = before.documents;
    const chosen = new Set(parts);
    const groups = outside === null ? groupedWithGround : outside ? outsideGroups : none;
    const into = groups(document!, chosen).map(({ id }) => id);
    const asked = outside === null ? heldByGround : outside ? outsideJoints : none;
    const kept = asked(document!, chosen, into).map(({ id }) => id);
    const made = duplicateParts(before, document!.id, {
      parts: chosen,
      by,
      outside: kept,
      into,
      seats,
    });
    expect({ name, file: inShort(made?.file) }).toEqual({ name, file: inShort(after) });
  }
}, 60_000);

test("a copy can't go by one place halfway between two faces that stay behind", () => {
  const joint: Joint = {
    id: "ball",
    name: "Ball",
    kind: "ball",
    parts: ["frame", "arm"],
    places: [{ between: ["bar/top", "bar/bottom"] }],
  };
  const parts = joint.parts.map((id) => ({ id, name: id }));
  const outline = { points: [], shapes: [], constraints: [], dimensions: [], on: "XY" };
  const document: EcadDocument = {
    id: "d",
    name: "D",
    parts,
    steps: [
      { id: "outline", name: "Outline", kind: "sketch", part: "frame", ...outline },
      {
        id: "bar",
        name: "Bar",
        kind: "extrude",
        part: "frame",
        operation: "new",
        sketch: "outline",
        extent: { kind: "distance", distance: 5 },
      },
    ],
    joints: [joint],
  };
  const plane: JointSeat["on"][0] = { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] };
  const wanted = {
    by: [0, 0, 9] as [number, number, number],
    seats: [{ id: "ball", on: [plane, plane] }] as JointSeat[],
  };
  expect(whyNotThere(document, joint, new Set(["arm"]), wanted)).toMatch(/one place halfway/);
});
