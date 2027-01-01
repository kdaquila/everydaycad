import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { commandOf, runCommand, whyNotRun } from "@/commands/commands";
import { onKeyDown } from "@/commands/shortcuts";
import type { EcadDocument, EcadFile, Step } from "@/format";
import { useGap } from "@/model/readout";
import { select, useSelection } from "@/model/selection";
import { hasParts, partsAtEnd } from "@/model/open";
import { visibleSolids } from "@/section/shown";
import { boxForTest } from "@/section/solidsForTest";
import type { StepAt } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { setMade } from "@/saving/made";
import { openFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";
import { LeftOut } from "@/window/LeftOut";
import { StepsPanel } from "@/steps/StepsPanel";

import { eyesNow, isGone, whyNotStep } from "./eyes";
import { keepUpWithLeftOut } from "./keepUp";
import { useEarlier } from "./leftOut";
import { useHiding } from "./state";
import { isShaping } from "./steps";

const push = (id: string, part = "base"): Step => ({
  id,
  name: id,
  kind: "extrude",
  part,
  sketch: "drawn",
  operation: "add",
  extent: { kind: "distance", distance: "5" },
});
const drawn: Step = {
  id: "drawn",
  name: "drawn",
  kind: "sketch",
  part: "base",
  on: "XY",
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
};
const home: EcadDocument = {
  id: "d",
  name: "D",
  parts: [
    { id: "base", name: "Base" },
    { id: "lid", name: "Lid" },
  ],
  steps: [drawn, push("one"), push("two"), push("top", "lid"), push("three")],
  joints: [],
};
const file: EcadFile = { version: 2, variables: [], documents: [home] };
const fileWith = (steps: Step[]): EcadFile => ({ ...file, documents: [{ ...home, steps }] });

/** The base gets longer with each step. A face that the last one takes away has a name of its own. */
const LONG: Record<string, number> = { one: 10, two: 20, three: 30, four: 40 };
function baseAfter(step: string): Solid {
  const solid = boxForTest("base", [0, 0, 0], [LONG[step]!, 5, 5]);
  if (step === "three") return solid;
  const faces = solid.faces.map((face, index) =>
    index ? face : { ...face, name: "early", names: ["early"] },
  );
  return { ...solid, faces };
}
const lid = boxForTest("lid", [100, 0, 0], [105, 5, 5]);

/** What the page asked for, with how to answer it. */
let asked: { at: StepAt; answer: () => Promise<void> }[] = [];
const answerAll = async () => {
  for (const each of asked.splice(0)) await each.answer();
};

const solidsOf = (last: string) => ({
  ...useServer.getState().solids!,
  revision: last,
  parts: [baseAfter(last), lid],
});

beforeAll(keepUpWithLeftOut);
beforeEach(() => {
  useSketch.setState(useSketch.getInitialState(), true);
  useHiding.setState(useHiding.getInitialState(), true);
  asked = [];
  openForTest(file);
  useServer.setState({
    solids: solidsOf("three"),
    showAfter: (at) =>
      new Promise((resolve) => {
        asked.push({
          at,
          answer: async () => {
            resolve({ ...useServer.getState().solids!, parts: [baseAfter(at.step)] });
            await Promise.resolve();
            await Promise.resolve();
          },
        });
      }),
  });
  select(null);
});
afterEach(cleanup);

const step = (name: string, part = "base") => ({ kind: "step", part, name }) as const;
const face = (name: string) => ({ kind: "face", part: "base", name }) as const;
const run = async (id: "hidePart" | "showAll" | "hideOthers", ...things: string[]) => {
  await act(async () => {
    if (things.length) useSelection.setState({ selected: things.map((name) => step(name)) });
    runCommand(commandOf(id));
    await answerAll();
  });
};
/** How long each part is in the view. */
const shown = () =>
  Object.fromEntries(
    visibleSolids().map(({ id, positions }) => [
      id,
      Math.max(...positions.filter((_, index) => index % 3 === 0)),
    ]),
  );
const gone = () =>
  home.steps
    .filter((each) => isShaping(each) && isGone(step(each.id), eyesNow()))
    .map(({ id }) => id);
const notice = () => useWindow.getState().notice;

test("a closed eye leaves out the step and all later ones of the part, and an open one goes there", async () => {
  await run("hidePart", "two");
  expect(shown()).toEqual({ base: 10, lid: 105 });
  expect(gone()).toEqual(["two", "three"]);
  // Up to that one, and no further.
  await run("hidePart", "two");
  expect(shown()).toEqual({ base: 20, lid: 105 });
  expect(gone()).toEqual(["three"]);
  await run("hidePart", "one");
  expect(shown()).toEqual({ lid: 105 });
  expect(gone()).toEqual(["one", "two", "three"]);
  // Nothing of it shows, but tools can still start.
  expect(hasParts()).toBe(true);
  expect(partsAtEnd().map(({ solid }) => solid.id)).toEqual(["base", "lid"]);
  await run("hidePart", "three");
  expect(shown()).toEqual({ base: 30, lid: 105 });
  expect(useHiding.getState().until.size).toBe(0);
  expect(openFile()).toBe(file);
});

test("the view keeps what it had until the engine has the shape", async () => {
  await run("hidePart", "three");
  act(() => {
    select(step("two"));
    runCommand(commandOf("hidePart"));
  });
  expect(shown()).toEqual({ base: 20, lid: 105 });
  await act(answerAll);
  expect(shown()).toEqual({ base: 10, lid: 105 });
});

test("the steps nearby are asked for ahead, and going there asks nothing again", async () => {
  await run("hidePart", "two");
  expect(asked.map(({ at }) => at.step)).toEqual(["two"]);
  await act(answerAll);
  act(() => {
    select(step("two"));
    runCommand(commandOf("hidePart"));
  });
  await act(async () => {});
  expect(shown()).toEqual({ base: 20, lid: 105 });
  expect(asked).toEqual([]);
});

test("a slow engine isn't asked ahead", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  act(() => {
    select(step("two"));
    runCommand(commandOf("hidePart"));
  });
  clock.mockReturnValue(5000);
  await act(answerAll);
  clock.mockRestore();
  expect(shown()).toEqual({ base: 10, lid: 105 });
  act(() => select(step("three")));
  expect(asked).toEqual([]);
});

test("a part that is combined into another one has all of its steps in there", async () => {
  await run("hidePart", "two");
  const join: Step = {
    id: "join",
    name: "join",
    kind: "combine",
    part: "lid",
    operation: "join",
    others: [{ part: "base" }],
  };
  act(() => useServer.setState({ file: fileWith([...home.steps, join]) }));
  expect(useHiding.getState().until.size).toBe(0);
});

test("what a combine used up is grey in the list while that is left out", () => {
  const join: Step = {
    id: "join",
    name: "join",
    kind: "combine",
    part: "base",
    operation: "join",
    others: [{ part: "lid" }],
  };
  openForTest(fileWith([...home.steps, join]));
  const lost = () => [
    isGone({ kind: "part", part: "lid", name: "" }, eyesNow()),
    isGone(step("top", "lid"), eyesNow()),
  ];
  const close = (id: string) =>
    act(() => {
      select(step(id));
      runCommand(commandOf("hidePart"));
    });
  expect(lost()).toEqual([false, false]);
  close("join");
  expect(lost()).toEqual([true, true]);
  expect(whyNotStep(step("top", "lid"), eyesNow())).toBe(
    "Lid is in join, which is left out now. Show that first.",
  );
  close("join");
  expect(lost()).toEqual([false, false]);
  // An earlier step takes the combine along.
  close("one");
  expect(lost()).toEqual([true, true]);
});

test("the list has the eyes, V works, and the view says what is left out", async () => {
  render(
    <>
      <StepsPanel />
      <LeftOut />
    </>,
  );
  await act(async () => {
    screen.getByRole("button", { name: "Hide two" }).click();
    await answerAll();
  });
  expect(screen.getByText("Base is shown without two and later.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Show three" })).toBeTruthy();
  await act(async () => {
    select(step("three"));
    onKeyDown(new KeyboardEvent("keydown", { key: "v" }));
    await answerAll();
  });
  expect(screen.queryByText(/is shown without/)).toBeNull();
  await run("hidePart", "three");
  expect(screen.getByText("Base is shown without three.")).toBeTruthy();
  await act(async () => screen.getByRole("button", { name: "Show all steps" }).click());
  expect(shown()).toEqual({ base: 30, lid: 105 });
});

test("the eye of the part still hides all of it, and Show all brings back the steps", async () => {
  await run("hidePart", "two");
  await act(async () => {
    select({ kind: "part", part: "base", name: "" });
    runCommand(commandOf("hidePart"));
  });
  expect(shown()).toEqual({ lid: 105 });
  select(step("two"));
  expect(whyNotRun(commandOf("hidePart"))).toBe("Base is hidden. Show that first.");
  await run("showAll");
  expect(shown()).toEqual({ base: 30, lid: 105 });
  expect(whyNotRun(commandOf("showAll"))).toBe("Everything shows as it did at first.");
});

test("an open sketch needs all steps, and the eyes count again after it", async () => {
  await run("hidePart", "two");
  await act(async () => useSketch.setState({ isPicking: true }));
  expect(shown()).toEqual({ base: 30, lid: 105 });
  await act(async () => useSketch.setState({ isPicking: false }));
  await act(answerAll);
  expect(shown()).toEqual({ base: 10, lid: 105 });
});

test("a new step brings back the whole part, once its tool is closed", async () => {
  await run("hidePart", "two");
  await act(async () => useSketch.setState({ isPicking: true }));
  // Given up again.
  act(() => useServer.setState({ file: fileWith([...home.steps, push("four")]) }));
  await act(async () => {
    useSketch.setState({ isPicking: false });
    useServer.setState({ file });
  });
  expect(gone()).toEqual(["two", "three"]);
  await act(async () =>
    useServer.setState({
      file: fileWith([...home.steps, push("four")]),
      solids: solidsOf("four"),
    }),
  );
  expect(gone()).toEqual([]);
  expect(shown()).toEqual({ base: 40, lid: 105 });
});

test("a step that the open tool is making stays new, also after an eye was clicked meanwhile", async () => {
  await act(async () => useSketch.setState({ isPicking: true }));
  const result = fileWith([...home.steps, push("four")]);
  setMade({ base: file, result, saved: result, id: "four" });
  act(() => useServer.setState({ file: result, solids: solidsOf("four") }));
  await run("hidePart", "two");
  expect(notice()).toMatch(/needs all steps/);
  expect(shown()).toEqual({ base: 40, lid: 105 });
  setMade(undefined);
  await act(async () => useSketch.setState({ isPicking: false }));
  expect(gone()).toEqual([]);
  expect(shown()).toEqual({ base: 40, lid: 105 });
});

test("without the step itself, the next one is left out", async () => {
  await run("hidePart", "two");
  act(() => useServer.setState({ file: fileWith(home.steps.filter(({ id }) => id !== "two")) }));
  expect([...eyesNow().leftOut]).toEqual(["three"]);
  // An undo brings it back as it was.
  act(() => useServer.setState({ file }));
  expect([...eyesNow().leftOut]).toEqual(["two", "three"]);
  act(() =>
    useServer.setState({
      file: fileWith(home.steps.filter(({ id }) => !["two", "three"].includes(id))),
    }),
  );
  expect(useHiding.getState().until.size).toBe(0);
});

test("changed solids are asked for again, and another file starts with all steps", async () => {
  await run("hidePart", "two");
  asked = [];
  act(() => useServer.setState({ solids: { ...solidsOf("three"), revision: "new" } }));
  expect(asked.map(({ at }) => at)).toEqual([{ document: "d", step: "one" }]);
  act(() => useServer.setState({ name: "other.ecad.json", file: fileWith(home.steps) }));
  expect(useHiding.getState().until.size).toBe(0);
  expect(useEarlier.getState().parts.size).toBe(0);
});

test("a tool never starts with a face that isn't there at the end of the part", async () => {
  await run("hidePart", "two");
  select(face("early"));
  expect(whyNotRun(commandOf("sketch"))).toBe(
    "This face isn't there at the end of Base, as a step that is left out changes it. Show all steps first, or click beside it.",
  );
  expect(whyNotRun(commandOf("copyName"))).toMatch(/isn't there at the end/);
  // It has to do with what shows, or with the whole part.
  expect(whyNotRun(commandOf("zoomToSelection"))).toBeUndefined();
  expect(whyNotRun(commandOf("movePart"))).toBeUndefined();
  select(face("base/s1"));
  expect(whyNotRun(commandOf("sketch"))).toBeUndefined();
  // All steps are there again, and that face isn't.
  select(face("early"));
  await run("showAll");
  expect(useSelection.getState().selected).toEqual([]);
  expect(notice()).toBe("");
});

test("two things are measured as they show", async () => {
  await run("hidePart", "two");
  const calls: unknown[] = [];
  useServer.setState({
    measure: (_, after) => {
      calls.push(after);
      return Promise.resolve(null);
    },
  });
  const pair = [
    { kind: "part", part: "base", name: "" },
    { kind: "part", part: "lid", name: "" },
  ] as const;
  const things = [...pair];
  function Gap() {
    useGap(things);
    return null;
  }
  render(<Gap />);
  expect(calls).toEqual([[{ document: "d", step: "one" }]]);
});
