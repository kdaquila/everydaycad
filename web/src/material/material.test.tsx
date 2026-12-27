import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, afterEach, expect, test } from "vite-plus/test";

import { commandOf, runCommand } from "@/commands/commands";
import { ResizablePanelGroup } from "@/components/ui/resizable";
import type { EcadFile, Part } from "@/format";
import { select } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { newFile } from "@/state/edits";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { showMaterial } from "@/state/window";
import { isDark, lookOf, MATERIALS } from "@/view/looks";
import { isAllOf } from "@/view/Parts";
import { useView } from "@/view/view";

import { MaterialPanel } from "./MaterialPanel";
import { useTrying } from "./trying";

const withParts = (...parts: Part[]): EcadFile => {
  const file = newFile("D");
  return { ...file, documents: file.documents.map((document) => ({ ...document, parts })) };
};
const base: Part = { id: "base", name: "Base" };
const arm: Part = { id: "arm", name: "Arm", note: "Thin", material: "steel", color: "#112233" };

const renderPanel = () =>
  render(
    <ResizablePanelGroup orientation="vertical">
      <MaterialPanel />
    </ResizablePanelGroup>,
  );
const parts = () => openFile()?.documents[0]?.parts;
const swatch = (name: string) => screen.getByRole("button", { name });
const pick = (part: string, add = false) =>
  act(() => select({ kind: "part", part, name: "" }, add));

beforeEach(() => {
  openForTest(withParts(base, arm));
  select(null);
  showMaterial();
  useView.setState({ shading: "edges", light: "studio" });
});
afterEach(cleanup);

test("a material goes on every selected part in one step, and brings its own color", () => {
  renderPanel();
  expect(screen.getByText("No part selected")).toBeDefined();

  pick("base");
  pick("arm", true);
  expect(screen.getByText("2 parts")).toBeDefined();
  expect(screen.queryByRole("button", { pressed: true })).toBeNull(); // They differ.

  fireEvent.click(swatch("Cast iron"));
  expect(parts()).toEqual([
    { ...base, material: "cast iron" },
    { id: "arm", name: "Arm", note: "Thin", material: "cast iron" },
  ]);
  expect(swatch("Cast iron").getAttribute("aria-pressed")).toBe("true");

  act(() => void undo());
  expect(parts()).toEqual([base, arm]);
});

test("None takes the material and the color off again", () => {
  renderPanel();
  pick("arm");
  fireEvent.click(swatch("None"));
  expect(parts()?.[1]).toEqual({ id: "arm", name: "Arm", note: "Thin" });
});

test("a color shows while it is picked, and is saved once at the end", () => {
  renderPanel();
  pick("arm");
  const field = screen.getByLabelText<HTMLInputElement>("Color");
  expect(field.value).toBe("#112233");

  fireEvent.input(field, { target: { value: "#aa0000" } });
  fireEvent.input(field, { target: { value: "#bb0000" } });
  expect(useTrying.getState()).toEqual({ parts: ["arm"], color: "#bb0000" });
  expect(parts()?.[1]).toEqual(arm);

  act(() => void field.dispatchEvent(new Event("change", { bubbles: true })));
  expect(parts()?.[1]).toEqual({ ...arm, color: "#bb0000" });
  expect(useTrying.getState().color).toBeUndefined();

  fireEvent.click(screen.getByRole("button", { name: "Go back to the usual color" }));
  expect(parts()?.[1]).toEqual({ id: "arm", name: "Arm", note: "Thin", material: "steel" });
  act(() => void undo());
  act(() => void undo());
  expect(parts()?.[1]).toEqual(arm);
});

test.each([arm, base])("a click beside the color window keeps the color of $name", (part) => {
  renderPanel();
  pick(part.id);
  const field = screen.getByLabelText<HTMLInputElement>("Color");
  fireEvent.input(field, { target: { value: "#aa0000" } });
  // The order that Chrome has them in.
  fireEvent.blur(field);
  act(() => void field.dispatchEvent(new Event("change", { bubbles: true })));

  const saved = () => parts()?.find(({ id }) => id === part.id);
  expect(saved()).toEqual({ ...part, color: "#aa0000" });
  act(() => void undo());
  expect(parts()).toEqual([base, arm]);
});

test("Esc in the color window changes nothing", () => {
  renderPanel();
  pick("arm");
  const before = openFile();
  const field = screen.getByLabelText("Color");
  fireEvent.input(field, { target: { value: "#aa0000" } });
  fireEvent.input(field, { target: { value: "#112233" } });
  expect(useTrying.getState().color).toBeUndefined();
  fireEvent.blur(field);
  expect(openFile()).toBe(before);
});

test("with only one part there is nothing to pick first", () => {
  openForTest(withParts(base));
  renderPanel();
  fireEvent.click(swatch("Brass"));
  expect(parts()).toEqual([{ ...base, material: "brass" }]);
});

test("picking a light shows it right away, and changes nothing in the file", () => {
  const before = openFile();
  runCommand(commandOf("workshop"));
  expect(useView.getState()).toMatchObject({ shading: "materials", light: "workshop" });
  expect(commandOf("workshop").isOn?.()).toBe(true);
  expect(commandOf("studio").isOn?.()).toBe(false);
  expect(openFile()).toBe(before);
});

test("a color of its own wins, and dark parts are known", () => {
  expect(lookOf({ material: "brass", color: "#ffffff" }, 0)).toEqual({
    ...lookOf({ material: "brass" }, 0),
    color: "#ffffff",
  });
  expect(MATERIALS.filter((material) => isDark(lookOf({ material }, 0)))).toEqual(["plastic"]);
});

test("a step that made all of a part counts as the part, so its material can be seen", () => {
  const solid = solidForTest("plate");
  const step = { kind: "step" as const, part: "plate", name: "plate" };
  expect(isAllOf(step, solid)).toBe(true);
  expect(isAllOf({ ...step, name: "other" }, solid)).toBe(false);
  expect(isAllOf({ ...step, part: "other" }, solid)).toBe(false);
  expect(isAllOf({ kind: "part", part: "plate", name: "" }, solid)).toBe(true);
});
