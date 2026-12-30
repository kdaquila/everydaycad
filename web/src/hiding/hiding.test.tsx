import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { useCombine } from "@/combining/state";
import { commandOf, runCommand, whyNotRun } from "@/commands/commands";
import { onKeyDown } from "@/commands/shortcuts";
import type { EcadDocument, EcadFile, Step } from "@/format";
import { useGrouping } from "@/grouping/state";
import { select, useSelection } from "@/model/selection";
import { partToMove } from "@/move/mode";
import { shownSketches } from "@/plane/pickBase";
import { useRender } from "@/render/state";
import { openedUp, visibleSolids, wholeParts } from "@/section/shown";
import { boxForTest } from "@/section/solidsForTest";
import { useServer } from "@/server/store";
import { ORIGIN_PLANES } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { openFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";
import { castRay } from "@/view/pick";
import { HOME } from "@/view/orbit";
import { boxOfParts } from "@/view/view";
import { PartsList } from "@/window/PartsList";

import { hiddenNow } from "./look";
import { useHiding } from "./state";

const sketch = (id: string, part: string, on = "XY"): Step => ({
  id,
  name: id,
  kind: "sketch",
  part,
  on,
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
});
const home: EcadDocument = {
  id: "d",
  name: "D",
  parts: [
    { id: "base", name: "Base" },
    { id: "lid", name: "Lid" },
    { id: "pin", name: "Pin" },
  ],
  steps: [sketch("spare", "lid", "slab/top")],
  joints: [],
};
const file: EcadFile = { version: 2, variables: [], documents: [home] };
/** The lid is on the base, and the pin beside both. */
const solids = [
  boxForTest("base", [0, 0, 0], [20, 20, 10]),
  boxForTest("lid", [0, 0, 10], [20, 20, 15]),
  boxForTest("pin", [100, 0, 0], [105, 5, 5]),
];

function open(of = file, parts = solids) {
  openForTest(of);
  useServer.setState({ solids: { ...useServer.getState().solids!, parts } });
}
beforeEach(() => {
  useSketch.setState(useSketch.getInitialState(), true);
  open();
  select(null);
});
afterEach(cleanup);

const part = (id: string) => ({ kind: "part", part: id, name: "" }) as const;
const seen = () => visibleSolids().map(({ id }) => id);
const run = (id: "hidePart" | "hideOthers" | "showAll") => act(() => runCommand(commandOf(id)));
const whyNot = (id: "hidePart" | "hideOthers" | "showAll") => whyNotRun(commandOf(id));
const selected = () => useSelection.getState().selected;
const notice = () => useWindow.getState().notice;
const change = (documents: EcadDocument[], more = {}) =>
  useServer.setState({ file: { ...file, documents }, ...more });

const under = () =>
  castRay(visibleSolids(), { from: new Vector3(5, 5, 50), way: new Vector3(0, 0, -1) });
const drawn = () => shownSketches().length;
const ids = () => [...useHiding.getState().hidden];
const row = () => screen.getByRole("button", { name: "Lid" });
/** The row of the lid, once it says what used it. */
const piece = () => screen.getByRole("button", { name: /^Lid ?Used by/ });
const press = (code: KeyboardEventInit) =>
  onKeyDown(new KeyboardEvent("keydown", { key: "v", ...code }));
/** Opens a sketch, without turning the view to it. */
const draw = (id: string) =>
  useSketch.setState({
    open: {
      id,
      place: { plane: ORIGIN_PLANES.XY!, outline: [] },
      view: { pose: HOME, facing: false },
      earlier: [],
      others: [],
    },
  });
const started = { stage: "preparing", samples: 0, shown: undefined } as const;

test("a hidden part is out of the view and out of the way, and the file stays as it is", () => {
  expect(under()?.thing.part).toBe("lid");
  select(part("lid"));
  run("hidePart");
  expect(seen()).toEqual(["base", "pin"]);
  expect(under()?.thing.part).toBe("base");
  expect(openedUp(solids).map(({ id }) => id)).toEqual(["base", "pin"]);
  expect(openFile()).toBe(file);
  // Selected in the list, the same brings it back.
  select(part("lid"));
  expect(commandOf("hidePart").isOn?.()).toBe(true);
  run("hidePart");
  expect(seen()).toEqual(["base", "lid", "pin"]);
});

test("what was selected on it is let go, so that no tool starts with it", () => {
  useSelection.setState({
    selected: [
      { kind: "face", part: "lid", name: "lid/top" },
      { kind: "edge", part: "lid", name: "lid/a" },
    ],
    hovered: { kind: "face", part: "lid", name: "lid/top" },
  });
  run("hidePart");
  expect(selected()).toEqual([]);
  expect(useSelection.getState().hovered).toBeNull();
  select(part("lid"));
  expect(partToMove()).toBeUndefined();
});

test("all others can be hidden, and all shown again", () => {
  expect(whyNot("hideOthers")).toBe("Select a part first.");
  expect(whyNot("showAll")).toBe("No part is hidden.");
  select(part("pin"));
  run("hideOthers");
  expect(seen()).toEqual(["pin"]);
  expect(notice()).toBe("Only Pin shows now.");
  expect(whyNot("hideOthers")).toBe("There's no other part in the view.");
  expect(boxOfParts().min.x).toBe(100);
  // Another one alone, although it was hidden.
  select(part("lid"));
  run("hideOthers");
  expect(seen()).toEqual(["lid"]);
  run("showAll");
  expect(seen()).toEqual(["base", "lid", "pin"]);
});

test("a part that a sketch works on shows until that is finished", () => {
  select(part("lid"));
  run("hidePart");
  draw("spare");
  expect(seen()).toEqual(["base", "lid", "pin"]);
  useSketch.setState({ open: undefined });
  expect(seen()).toEqual(["base", "pin"]);
  run("showAll");
  draw("spare");
  select(part("lid"));
  expect(whyNot("hidePart")).toBe("Finish what you are doing with Lid first.");
  // With nothing selected, that part is the one to keep.
  select(null);
  run("hideOthers");
  expect(seen()).toEqual(["lid"]);
});

test("the sketches of a hidden part can't be picked, unless one is selected", () => {
  useServer.setState({
    solids: {
      ...useServer.getState().solids!,
      sketches: [
        {
          id: "spare",
          plane: { at: [0, 0, 15], x: [1, 0, 0], y: [0, 1, 0] },
          outline: [],
          points: {},
          radii: {},
          outside: {},
        },
      ],
    },
  });
  expect(drawn()).toBe(1);
  select(part("lid"));
  run("hidePart");
  expect(drawn()).toBe(0);
  select({ kind: "step", part: "lid", name: "spare" });
  expect(drawn()).toBe(1);
});

test("while parts are where they were drawn, a hidden original doesn't stand for its copy", () => {
  const copy: Step = { id: "lid-2", name: "Lid 2", kind: "insert", part: "lid-2", original: "lid" };
  const parts = [...home.parts, { id: "lid-2", name: "Lid 2" }];
  open({ ...file, documents: [{ ...home, parts, steps: [copy, sketch("doodle", "pin")] }] }, [
    ...solids,
    boxForTest("lid-2", [0, 0, 10], [20, 20, 15]),
  ]);
  draw("doodle");
  expect(seen()).toEqual(["base", "lid", "pin"]);
  select(part("lid"));
  run("hidePart");
  select(null);
  expect(seen()).toEqual(["base", "pin", "lid-2"]);
});

test("it follows a part to its new id, and forgets parts and files that are gone", () => {
  select(part("lid"));
  run("hidePart");
  // Someone else has used the id meanwhile.
  const renamed = [{ id: "lid", name: "Theirs" }, { id: "lid-2", name: "Lid" }, home.parts[0]!];
  change([{ ...home, parts: renamed }], {
    newIds: [{ where: ["documents", "d", "parts", "lid"], id: "lid-2" }],
  });
  expect(ids()).toEqual(["lid-2"]);
  // Another part can get that id later on.
  change([home]);
  expect(ids()).toEqual([]);
  select(part("lid"));
  run("hidePart");
  useServer.setState({ name: "copy.ecad.json", file: structuredClone(file) });
  expect(ids()).toEqual([]);
});

test("the list greys it out, and its eye shows it again without selecting it", () => {
  render(<PartsList />);
  fireEvent.contextMenu(row());
  fireEvent.click(screen.getByRole("menuitem", { name: /^Hide( |V|$)(?!all)/ }));
  expect(seen()).toEqual(["base", "pin"]);
  expect(row().className).toContain("opacity-50");
  act(() => select(null));
  fireEvent.click(screen.getByRole("button", { name: "Show Lid" }));
  expect(seen()).toEqual(["base", "lid", "pin"]);
  expect(row().className).not.toContain("opacity-50");
  expect(selected()).toEqual([]);
  // During a render the view is locked.
  act(() =>
    useRender.setState({
      render: { ...started, parts: [], picture: document.createElement("canvas") },
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Hide Lid" }));
  act(() => useRender.setState({ render: undefined }));
  expect(seen()).toHaveLength(3);
  expect(notice()).toBe("Close the render first.");
});

test("V hides, Shift+V hides the others, and Alt+V shows all", () => {
  select(part("lid"));
  press({});
  expect(seen()).toEqual(["base", "pin"]);
  select(part("lid"));
  press({ key: "V", shiftKey: true });
  expect(seen()).toEqual(["lid"]);
  press({ altKey: true });
  expect(wholeParts()).toHaveLength(3);
});

test("what a combine used up is hidden with the part it is in now, and never by itself", () => {
  select(part("lid"));
  run("hidePart");
  const combine: Step = {
    id: "joined",
    name: "Joined",
    kind: "combine",
    part: "base",
    others: [{ part: "lid" }],
    operation: "join",
  };
  act(() => change([{ ...home, steps: [...home.steps, combine] }]));
  render(<PartsList />);
  expect(piece().className).not.toContain("opacity-50");
  expect(whyNot("showAll")).toBe("No part is hidden.");
  act(() => select(part("lid")));
  expect(whyNot("hidePart")).toBe("Lid is a piece of Base now. Hide or show that instead.");
  act(() => select(part("base")));
  run("hidePart");
  // Its planes and sketches go by this too.
  expect([...hiddenNow()].toSorted()).toEqual(["base", "lid"]);
  expect(piece().className).toContain("opacity-50");
  run("showAll");
  expect(hiddenNow().size).toBe(0);
});

test("a choice in a tool isn't taken for a step with that word as its id", () => {
  open({ ...file, documents: [{ ...home, steps: [sketch("join", "lid")] }] });
  select(part("lid"));
  run("hidePart");
  select(null);
  const draft = {
    documentId: "d",
    part: "base",
    others: [],
    operation: "join",
    keep: false,
    keepLines: false,
    isTouched: false,
  } as const;
  useCombine.setState({ draft: { ...draft, others: [] } });
  expect(seen()).toEqual(["base", "pin"]);
  useCombine.setState({ draft: { ...draft, others: [{ part: "lid" }] } });
  expect(seen()).toEqual(["base", "lid", "pin"]);
  useCombine.setState({ draft: undefined });
});

test("a part in an open rigid group shows, and hiding can't take it out of that", () => {
  select(part("lid"));
  run("hidePart");
  const draft = { documentId: "d", parts: ["base", "lid"], start: [] };
  useGrouping.setState({ draft });
  expect(seen()).toEqual(["base", "lid", "pin"]);
  select(part("base"));
  expect(whyNot("hidePart")).toBe("Finish what you are doing with Base first.");
  useGrouping.setState({ draft: undefined });
  expect(seen()).toEqual(["base", "pin"]);
});
