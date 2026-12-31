import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { startExtrude } from "@/extrude/mode";
import type { Variable } from "@/format";
import { newFile } from "@/state/edits";
import { type ServerState, useServer } from "@/server/store";
import { openFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { finishVariable, startVariable, useNewVariable } from "./newVariable";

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
      const value = String(variables.find((each) => each.name === name)?.value ?? name);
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

test("a variable is there after OK, and not before", async () => {
  type("Name", "wall");
  type("Value", "pi * 2");
  await wait();
  expect(inFile()).toEqual([]);
  expect(isAsked()).toBe(true);
  act(finishVariable);
  expect(inFile()).toEqual(["wall = pi * 2"]);
  expect(useNewVariable.getState().draft).toBeUndefined();
});

test("a formula that can't work is said, and isn't made", async () => {
  type("Name", "wall");
  type("Value", "5 + zzz");
  await wait();
  expect(screen.getByRole("form").textContent).toContain("zzz isn't a variable.");
  act(finishVariable);
  expect(useWindow.getState().notice).toBe("zzz isn't a variable.");
  expect(inFile()).toEqual([]);
  type("Value", "5");
  act(finishVariable);
  expect(inFile()).toEqual(["wall = 5"]);
});

test("another tool gives up a new variable", () => {
  type("Name", "wall");
  type("Value", "5");
  act(startExtrude);
  expect(useNewVariable.getState().draft).toBeUndefined();
  expect(inFile()).toEqual([]);
});
