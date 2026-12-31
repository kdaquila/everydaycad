import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { startExtrude } from "@/extrude/mode";
import type { Variable } from "@/format";
import { showVersion } from "@/leaving/moves";
import { newFile } from "@/state/edits";
import { startOnPlane } from "@/sketch/mode";
import { type ServerState, useServer } from "@/server/store";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { closeVariable, startVariable, useNewVariable } from "./newVariable";

/* The New variable panel, which saves as it goes. The engine here knows no name but `pi`. */

interface Asked {
  variables: Variable[];
  formulas: string[];
}
let answers: (() => void)[] = [];
const letAnswer = () => act(async () => answers.splice(0).forEach((answer) => answer()));
beforeEach(() => {
  vi.useFakeTimers();
  answers = [];
  useWindow.setState(startingWindow(1366));
  openForTest(newFile("Plate"));
  const askSketch = async (_: string, { variables, formulas }: Asked) => {
    await new Promise<void>((resolve) => answers.push(resolve));
    const results = formulas.map((name: string) => {
      const value = String(variables.find((each) => each.name === name)?.value ?? "");
      return value.includes("zzz") ? { problem: "zzz isn't a variable." } : { value: 1 };
    });
    return { kind: "worked_out", results };
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only this question is asked.
  useServer.setState({ askSketch: askSketch as ServerState["askSketch"] });
  render(<App />);
  act(startVariable);
});
afterEach(() => {
  act(() => useNewVariable.setState({ draft: undefined }));
  cleanup();
  vi.useRealTimers();
});

const field = (name: string) =>
  within(screen.getByRole("form")).getByRole<HTMLInputElement>("textbox", {
    name: new RegExp(`^${name}`),
  });
const type = (name: string, value: string) => fireEvent.input(field(name), { target: { value } });
const wait = async () => {
  await act(() => vi.advanceTimersByTimeAsync(1000));
  await letAnswer();
};
const inFile = () => openFile()?.variables.map(({ name, value }) => `${name} = ${value}`);
const isAsked = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

test("a formula that can't work is said, and the last value that did stays", async () => {
  type("Name", "wall");
  type("Value", "5");
  await wait();
  type("Value", "5 + zzz");
  await wait();
  expect(screen.getByRole("form").textContent).toContain("zzz isn't a variable.");
  expect(inFile()).toEqual(["wall = 5"]);
  act(() => void undo()); // Only what was typed.
  expect(field("Value").value).toBe("5");
  expect(inFile()).toEqual(["wall = 5"]);
  type("Value", "5 + zzz");
  await wait();
  act(closeVariable);
  expect(useWindow.getState().notice).toBe("The last change wasn't kept. zzz isn't a variable.");
  expect(inFile()).toEqual(["wall = 5"]);
});

test("beside a sketch, only its own panel says what is wrong", async () => {
  act(closeVariable);
  act(() => startOnPlane("XY"));
  act(startVariable);
  fireEvent.keyDown(document.body, { key: "Enter" });
  const { notice } = useWindow.getState();
  expect(notice).toBeTruthy();
  const [sketch, own] = [/^Sketch/, "New variable"].map((name) =>
    screen.getByRole("form", { name }),
  );
  expect(own!.textContent).toContain(notice);
  expect(sketch!.textContent).not.toContain(notice);
});

test("another tool and the page itself wait for what the engine is looking at", async () => {
  type("Name", "wall");
  type("Value", "pi * 2");
  act(startExtrude);
  expect(isAsked()).toBe(true);
  expect(inFile()).toEqual([]);
  await letAnswer();
  expect(inFile()).toEqual(["wall = pi * 2"]);
  expect(useNewVariable.getState().draft).toBeUndefined();
});

test("another name from elsewhere doesn't make it two variables", async () => {
  type("Name", "wall");
  type("Value", "5");
  await wait();
  type("Value", "12 +");
  await wait();
  act(() => useServer.setState({ file: { ...openFile()!, variables: [{ name: "w", value: 5 }] } }));
  type("Value", "13");
  await wait();
  expect(inFile()).toEqual(["w = 13"]);
});

test("going back to an old version waits too", async () => {
  type("Name", "wall");
  type("Value", "pi * 2");
  const go = vi.fn<() => void>();
  act(() => showVersion(go));
  expect(go).not.toHaveBeenCalled();
  await letAnswer();
  expect(inFile()).toEqual(["wall = pi * 2"]);
  expect(go).toHaveBeenCalledOnce();
});
