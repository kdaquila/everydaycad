import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { commandOf, runCommand, whyNotRun } from "@/commands/commands";
import type { EcadDocument, EcadFile, Step } from "@/format";
import { useGap } from "@/model/readout";
import { select, useSelection } from "@/model/selection";
import { originThing } from "@/model/origin";
import { hasParts, partsAtEnd } from "@/model/open";
import { visibleSolids } from "@/section/shown";
import { boxForTest } from "@/section/solidsForTest";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { closeSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { currentDocument, openFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";
import { LeftOut } from "@/window/LeftOut";
import { outlineOf } from "@/list/rows";

import { getReady, keepUpWithMarker } from "./keepUp";
import { seenDocument, useEarlier } from "./leftOut";
import { putMarker, useLeftOut } from "./marker";
import { useHiding } from "./state";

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
const change = (to: EcadFile) => act(async () => useServer.setState({ file: to }));
const fileWith = (steps: Step[]): EcadFile => ({ ...file, documents: [{ ...home, steps }] });

/** Each part gets longer with each of its steps. A face that the last one of the base takes away has a name of its own. */
const LONG: Record<string, number> = { one: 10, two: 20, three: 30, four: 40, top: 105 };
function partAfter(part: string, step: string): Solid {
  if (part === "lid") return boxForTest("lid", [100, 0, 0], [LONG[step]!, 5, 5]);
  const solid = boxForTest(part, [0, 0, 0], [LONG[step]!, 5, 5]);
  if (step === "three") return solid;
  const faces = solid.faces.map((face, index) =>
    index ? face : { ...face, name: "early", names: ["early"] },
  );
  return { ...solid, faces };
}

/** What the page asked for, with how to answer it. */
let asked: { at: string; parts: string[]; answer: (words?: string) => Promise<void> }[] = [];
const answerNext = async (words?: string) => {
  await asked.shift()?.answer(words);
};
const answerAll = async () => {
  while (asked.length) await answerNext();
};

/** The parts as the engine has them right before a step. */
function partsBefore(step: string, parts: string[]) {
  const { steps } = currentDocument()!;
  const there = steps.slice(
    0,
    steps.findIndex(({ id }) => id === step),
  );
  return parts.flatMap((part) => {
    const last = there.findLast((each) => each.part === part && each.kind === "extrude");
    return last ? [partAfter(part, last.id)] : [];
  });
}
const solidsOf = (last: string) => ({
  ...useServer.getState().solids!,
  revision: last,
  parts: [partAfter("base", last), partAfter("lid", "top")],
});

beforeAll(keepUpWithMarker);
beforeEach(() => {
  useSketch.setState(useSketch.getInitialState(), true);
  useHiding.setState(useHiding.getInitialState(), true);
  useWindow.setState({ notice: "" });
  getReady(false);
  asked = [];
  openForTest(file);
  useServer.setState({
    solids: solidsOf("three"),
    showBefore: ({ step }, parts) =>
      new Promise((resolve) => {
        const found = { ...useServer.getState().solids!, parts: partsBefore(step, parts) };
        asked.push({
          at: step,
          parts,
          answer: async (words) => {
            resolve(words ?? found);
            for (let turn = 0; turn < 10; turn++) await Promise.resolve();
          },
        });
      }),
  });
  select(null);
});
afterEach(async () => {
  cleanup();
  useHiding.setState(useHiding.getInitialState(), true);
  await answerAll();
});

const step = (name: string, part = "base") => ({ kind: "step", part, name }) as const;
const face = (name: string, part = "base") => ({ kind: "face", part, name }) as const;
const part = (id: string) => ({ kind: "part", part: id, name: "" }) as const;
const run = (id: Parameters<typeof commandOf>[0], ...things: string[]) =>
  act(async () => {
    if (things.length) useSelection.setState({ selected: things.map((name) => step(name)) });
    runCommand(commandOf(id));
    await answerAll();
  });
/** Puts the marker right before a step, and waits for the view. */
const goTo = (before: string | undefined) =>
  act(async () => {
    putMarker(before);
    await answerAll();
  });
/** How long each part is in the view. */
const shown = () =>
  Object.fromEntries(
    visibleSolids().map(({ id, positions }) => [
      id,
      Math.max(...positions.filter((_, index) => index % 3 === 0)),
    ]),
  );
const ALL = { base: 30, lid: 105 };
const leftOut = () => [...renderHook(() => useLeftOut()).result.current];
const listed = () => outlineOf(seenDocument()!).parts.map(({ id }) => id);
const notice = () => useWindow.getState().notice;
const join: Step = {
  id: "join",
  name: "Join",
  kind: "combine",
  part: "base",
  operation: "join",
  others: [{ part: "lid" }],
};

test("everything after the marker is left out, in all parts", async () => {
  await goTo("three");
  expect(shown()).toEqual({ base: 20, lid: 105 });
  expect(leftOut()).toEqual(["three"]);
  await goTo("top");
  expect(shown()).toEqual({ base: 20 });
  expect(listed()).toEqual(["base"]);
  await goTo("two");
  expect(shown()).toEqual({ base: 10 });
  await goTo("drawn");
  expect(shown()).toEqual({});
  expect(seenDocument()!.steps).toEqual([]);
  // Nothing shows, but tools can still start.
  expect(hasParts()).toBe(true);
  expect(partsAtEnd().map(({ solid }) => solid.id)).toEqual(["base", "lid"]);
  await goTo(undefined);
  expect(shown()).toEqual(ALL);
  expect(openFile()).toBe(file);
});

test("a part that is used up later is back before that", async () => {
  openForTest(fileWith([...home.steps, join]));
  act(() =>
    useServer.setState({ solids: { ...solidsOf("three"), parts: [partAfter("base", "three")] } }),
  );
  expect(listed()).toEqual(["base"]);
  await goTo("join");
  expect(shown()).toEqual(ALL);
  expect(listed()).toEqual(["base", "lid"]);

  // It can be looked at and hidden, but at the end it is no part of its own.
  act(() => select(part("lid")));
  expect(whyNotRun(commandOf("hidePart"))).toBeUndefined();
  expect(whyNotRun(commandOf("movePart"))).toBe(
    "Lid is a piece of Base at the end. Show all steps first.",
  );
  // Other tools start without it.
  expect(whyNotRun(commandOf("sketch"))).toBeUndefined();
  act(() => runCommand(commandOf("sketch")));
  expect(useSketch.getState().isPicking).toBe(true);
  expect(useSelection.getState().selected).toEqual([]);
  act(() => useSketch.setState({ isPicking: false }));
  await act(answerAll);
  // A face of it is on the whole by then, where this one has gone.
  act(() => select(face("lid/s1", "lid")));
  expect(whyNotRun(commandOf("sketch"))).toMatch(/isn't there at the end of Base/);
  await goTo(undefined);
  expect(shown()).toEqual({ base: 30 });
  expect(useSelection.getState().selected).toEqual([]);
});

test("the view keeps what it had until all parts are there", async () => {
  act(() => putMarker("three"));
  await act(() => answerNext());
  act(() => putMarker("two"));
  // The steps are grey right away, and everything else goes together.
  expect(leftOut()).toEqual(["two", "top", "three"]);
  expect(shown()).toEqual({ base: 20, lid: 105 });
  expect(listed()).toEqual(["base", "lid"]);
  await act(answerAll);
  expect(shown()).toEqual({ base: 10 });
  expect(listed()).toEqual(["base"]);
});

test("while it is dragged, one question goes at a time, and the next one is about the newest place", async () => {
  act(() => putMarker("three"));
  act(() => putMarker("top"));
  act(() => putMarker("two"));
  expect(asked.map(({ at }) => at)).toEqual(["three"]);
  await act(() => answerNext());
  // That is on the way there, so it shows.
  expect(shown()).toEqual({ base: 20, lid: 105 });
  expect(asked.map(({ at }) => at)).toEqual(["two"]);
  await act(() => answerNext());
  expect(shown()).toEqual({ base: 10 });
});

test("the places nearby are asked for ahead, and going there asks nothing again", async () => {
  // Someone is at the marker.
  await act(async () => {
    getReady(true);
    await answerAll();
  });
  for (const [place, base] of [
    ["three", 20],
    ["two", 10],
  ] as const) {
    act(() => putMarker(place));
    expect(shown()).toMatchObject({ base });
    expect(asked).toEqual([]);
  }
});

test("a slow engine isn't asked ahead", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  act(() => putMarker("three"));
  clock.mockReturnValue(5000);
  await act(() => answerNext());
  clock.mockRestore();
  expect(shown()).toEqual({ base: 20, lid: 105 });
  expect(asked).toEqual([]);
});

test("without an answer, the marker goes back to where the view is", async () => {
  await goTo("three");
  useServer.setState({ solids: solidsOf("three") });
  await act(answerAll);
  act(() => useServer.setState({ solids: { ...solidsOf("three"), revision: "new" } }));
  await act(() => answerNext());
  act(() => putMarker("two"));
  // What is asked ahead first says nothing to anyone.
  while (asked.length) await act(() => answerNext("The engine is gone."));
  expect(notice()).toBe("The engine is gone.");
  expect(leftOut()).toEqual(["three"]);
  expect(shown()).toEqual({ base: 20, lid: 105 });
});

test("a place that fails once the file has changed is only asked for once", async () => {
  await goTo("three");
  act(() => useServer.setState({ solids: { ...solidsOf("three"), revision: "new" } }));
  for (let turn = 0; turn < 3; turn++) await act(() => answerNext("That can't be shown."));
  expect(asked).toEqual([]);
  // The view doesn't show that place any more, so the marker is at the end.
  expect(notice()).toBe("That can't be shown.");
  expect(useHiding.getState().markers.size).toBe(0);
  expect(shown()).toEqual(ALL);
});

test("asking ahead comes to an end, however many parts there are", async () => {
  const ids = Array.from({ length: 450 }, (_, index) => `part${index}`);
  const steps = ["a", "b", "c"].flatMap((turn) => ids.map((id) => push(`${id}${turn}`, id)));
  const parts = ids.map((id) => ({ id, name: id }));
  openForTest({ ...file, documents: [{ ...home, parts, steps }] });
  const { solids } = useServer.getState();
  let count = 0;
  useServer.setState({
    showBefore: async (_, names) => {
      if (++count > 60) return null;
      return { ...solids!, parts: names.map((id) => boxForTest(id, [0, 0, 0], [1, 1, 1])) };
    },
  });
  await act(async () => {
    putMarker("part0c");
    for (let turn = 0; turn < 500; turn++) await Promise.resolve();
  });
  expect(count).toBeGreaterThan(1);
  expect(count).toBeLessThan(40);
});

test("the commands put it after a step and back, and the view says what is left out", async () => {
  render(<LeftOut />);
  expect(whyNotRun(commandOf("showAllSteps"))).toBe("All steps show already.");
  expect(whyNotRun(commandOf("showUpTo"))).toBe("Select a step first.");
  // After the last one of them.
  await run("showUpTo", "two", "one");
  expect(screen.getByText("Steps after two are left out.")).toBeTruthy();
  expect(shown()).toEqual({ base: 20 });
  await act(async () => screen.getByRole("button", { name: "Show all steps" }).click());
  expect(screen.queryByText(/left out/)).toBeNull();
  expect(shown()).toEqual(ALL);
  await goTo("drawn");
  expect(screen.getByText("All steps are left out.")).toBeTruthy();
  await run("showAllSteps");
  expect(shown()).toEqual(ALL);
  // The last step is the end.
  await run("showUpTo", "three");
  expect(useHiding.getState().markers.size).toBe(0);
});

test("the eye of a part still hides it, and Show all brings back the steps too", async () => {
  await goTo("three");
  act(() => select(part("base")));
  await run("hidePart");
  expect(shown()).toEqual({ lid: 105 });
  // Steps that shape a part have no eye, and what is left out has nothing to hide.
  act(() => select(step("two")));
  expect(whyNotRun(commandOf("hidePart"))).toMatch(/has no eye/);
  act(() => select(step("three")));
  expect(whyNotRun(commandOf("hidePart"))).toBe("three is left out now. Show all steps first.");
  expect(whyNotRun(commandOf("hideOthers"))).toBe("three is left out now. Show all steps first.");
  await run("showAll");
  expect(shown()).toEqual(ALL);
  // What is made later isn't there to be hidden.
  await goTo("top");
  act(() => select(part("base")));
  expect(whyNotRun(commandOf("hideOthers"))).toBeUndefined();
  await run("hideOthers");
  await goTo(undefined);
  expect(shown()).toEqual(ALL);
  await run("showAll");
  expect(whyNotRun(commandOf("showAll"))).toBe("Everything shows as it did at first.");
});

test("an open tool or sketch needs all steps, and the marker counts again after it", async () => {
  await goTo("two");
  await act(async () => useSketch.setState({ isPicking: true }));
  expect(shown()).toEqual(ALL);
  expect(listed()).toEqual(["base", "lid"]);
  expect(leftOut()).toEqual([]);
  await run("showUpTo", "one");
  expect(whyNotRun(commandOf("showUpTo"))).toBe(
    "An open tool or sketch works with all steps. Close it first.",
  );
  await act(async () => useSketch.setState({ isPicking: false }));
  await act(answerAll);
  expect(shown()).toEqual({ base: 10 });
});

test("a new step goes to the end, and so does the marker once the tool is closed", async () => {
  await goTo("two");
  await act(async () => useSketch.setState({ isPicking: true }));
  // Given up again.
  act(() => useServer.setState({ file: fileWith([...home.steps, push("four")]) }));
  await act(async () => {
    useSketch.setState({ isPicking: false });
    useServer.setState({ file });
  });
  expect(leftOut()).toEqual(["two", "top", "three"]);
  await act(async () =>
    useServer.setState({
      file: fileWith([...home.steps, push("four")]),
      solids: solidsOf("four"),
    }),
  );
  expect(leftOut()).toEqual([]);
  expect(shown()).toEqual({ base: 40, lid: 105 });
});

test("without the step right after it, the marker is before the next one", async () => {
  await goTo("two");
  await change(fileWith(home.steps.filter(({ id }) => id !== "two")));
  expect(leftOut()).toEqual(["top", "three"]);
  // An undo brings it back as it was.
  await change(file);
  expect(leftOut()).toEqual(["two", "top", "three"]);
  // Also when there was no next one.
  await change(fileWith(home.steps.slice(0, 2)));
  expect(leftOut()).toEqual([]);
  expect(whyNotRun(commandOf("showAllSteps"))).toBe("All steps show already.");
  await change(file);
  expect(leftOut()).toEqual(["two", "top", "three"]);
});

test("a new sketch that is closed empty is no new step", async () => {
  await goTo("two");
  act(() => select(originThing("XY")));
  await run("sketch");
  expect(useSketch.getState().open?.isNew).toBe(true);
  expect(currentDocument()?.steps).toHaveLength(home.steps.length + 1);
  expect(leftOut()).toEqual([]);
  await act(async () => closeSketch());
  expect(currentDocument()?.steps).toHaveLength(home.steps.length);
  expect(leftOut()).toEqual(["two", "top", "three"]);
});

test("changed solids are asked for again, and another file starts with all steps", async () => {
  await goTo("two");
  act(() => useServer.setState({ solids: { ...solidsOf("three"), revision: "new" } }));
  expect(asked.map(({ at, parts }) => [at, parts])).toEqual([["two", ["base"]]]);
  act(() => useServer.setState({ name: "other.ecad.json", file: fileWith(home.steps) }));
  expect(useHiding.getState().markers.size).toBe(0);
  expect(useEarlier.getState().now).toBeUndefined();
});

test("a copy of a part that isn't finished there is asked for along with all others", async () => {
  const copy: Step = { id: "copy", name: "Copy", kind: "insert", part: "twin", original: "base" };
  openForTest({
    ...file,
    documents: [
      {
        ...home,
        parts: [...home.parts, { id: "twin", name: "Twin" }],
        steps: [drawn, push("one"), push("top", "lid"), push("two"), copy, push("three")],
      },
    ],
  });
  act(() => putMarker("three"));
  // The copy has no step of its own after the marker, but its original has.
  expect(asked[0]!.parts.toSorted()).toEqual(["base", "lid", "twin"]);
  await act(answerAll);
});

test("a tool never starts with a face that isn't there at the end of the part", async () => {
  await goTo("two");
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

test("a part that isn't there yet can't stay selected, but a step can", async () => {
  useSelection.setState({ selected: [part("lid"), step("top", "lid")] });
  await goTo("top");
  expect(useSelection.getState().selected).toEqual([step("top", "lid")]);
});

test("two things are measured as they show", async () => {
  await goTo("three");
  const calls: unknown[] = [];
  useServer.setState({
    measure: (_, before) => {
      calls.push(before);
      return Promise.resolve(null);
    },
  });
  const things = [part("base"), part("lid")];
  function Gap() {
    useGap(things);
    return null;
  }
  render(<Gap />);
  expect(calls).toEqual([{ document: "d", step: "three" }]);
});
