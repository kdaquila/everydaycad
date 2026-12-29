import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { AxisStep, Step } from "@/format";
import type { Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { newFile } from "@/state/edits";
import { currentDocument, undo, useFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { usePlane } from "./state";

const user = userEvent.setup({ delay: null });

function open(steps: Step[] = [], problems: Problem[] = []) {
  const { documents, ...rest } = newFile("Document 1");
  act(() => {
    openForTest({ ...rest, documents: [{ ...documents[0]!, steps }] });
    useServer.setState({
      solids: {
        name: "test.ecad.json",
        revision: "",
        parts: [],
        sketches: [],
        planes: [],
        problems,
      },
    });
  });
}

beforeEach(() => {
  usePlane.setState(usePlane.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  open();
  render(<App />);
});
afterEach(cleanup);

const start = (id: "axis" | "placePoint" | "ucs") => act(() => runCommand(commandOf(id)));
const pick = (name: string) => user.click(screen.getByRole("button", { name }));
const places = () =>
  (currentDocument()?.steps ?? []).map((step) => "place" in step && [step.kind, step.place]);
async function type(name: string, text: string) {
  const field = screen.getByRole("textbox", { name: new RegExp(`^${name}`) });
  await user.clear(field);
  await user.type(field, text);
}

test("an axis where two planes meet can point the other way, and be undone", async () => {
  start("axis");
  await pick("XY plane");
  expect(screen.getByRole("button", { name: /^OK/ })).toHaveProperty("ariaDisabled", "true");
  await pick("XZ plane");
  await user.click(screen.getByRole("checkbox", { name: "Point the other way" }));
  expect(useFile.getState().past).toHaveLength(0);
  await user.keyboard("{Enter}");
  expect(places()).toEqual([["axis", { kind: "meeting", between: ["XY", "XZ"], reverse: true }]]);

  act(() => void undo());
  expect(places()).toEqual([]);
});

test("a point is measured from a plane", async () => {
  start("placePoint");
  await pick("XZ plane");
  await type("At x", "12");
  await type("Distance", "wall / 2");
  await user.keyboard("{Enter}");
  expect(places()).toEqual([
    ["point", { kind: "measured", on: "XZ", at: [12, 0], offset: "wall / 2" }],
  ]);
});

test("a UCS has a place, and its own z and x if they are picked", async () => {
  start("ucs");
  await pick("Origin 0, 0");
  await pick("Y axis");
  await type("Turn", "30");
  await user.keyboard("{Enter}");
  expect(places()).toEqual([["ucs", { at: { kind: "point", on: "origin" }, z: "Y", turn: 30 }]]);
});

const escape = () => act(() => void fireEvent.keyDown(document.body, { key: "Escape" }));

test("Esc keeps what is ready, and closes a tool where nothing was picked", async () => {
  start("ucs");
  escape();
  expect(usePlane.getState().draft).toBeUndefined();
  expect(places()).toEqual([]);

  start("ucs");
  await pick("Origin 0, 0");
  escape();
  expect(places()).toEqual([["ucs", { at: { kind: "point", on: "origin" } }]]);
});

test("Esc in the middle of picking says what is missing, or closes", async () => {
  start("axis");
  await pick("XY plane");
  escape();
  const { draft } = usePlane.getState();
  expect(places()).toEqual([]);
  expect(!draft || useWindow.getState().notice).toBeTruthy();
});

test("an axis that lost its edge can be picked again", async () => {
  const hinge: AxisStep = {
    id: "hinge",
    name: "Hinge",
    kind: "axis",
    place: { kind: "along", on: "gone/l1 & gone/top" },
  };
  const { id } = newFile("Document 1").documents[0]!;
  const message = 'There is no edge "gone/l1 & gone/top" at this point. Pick another.';
  open([hinge], [{ where: `documents/${id}/steps/hinge/place/on`, message, choices: [] }]);
  await pick("Pick again: Hinge");
  expect(screen.getByText("Gone. Pick something else.")).toBeTruthy();
  await pick("Z axis");
  await user.keyboard("{Enter}");
  expect(places()).toEqual([["axis", { kind: "along", on: "Z" }]]);
});
