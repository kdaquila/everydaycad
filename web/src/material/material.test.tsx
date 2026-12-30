import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, afterEach, expect, test } from "vite-plus/test";

import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, OwnMaterial, Part } from "@/format";
import { select } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { addInsert, newFile } from "@/state/edits";
import { openFile, undo } from "@/state/file";
import { BUILT_IN, lookOf, materialOn } from "@/state/materials";
import { openForTest } from "@/state/openForTest";
import { showPanel } from "@/state/window";
import { isDark } from "@/view/looks";
import { isAllOf } from "@/view/Parts";
import { useView } from "@/view/view";

import { MaterialPanel } from "./MaterialPanel";
import { useTrying } from "./trying";

const withParts = (materials: OwnMaterial[], ...parts: Part[]): EcadFile => {
  const file = newFile("D");
  return {
    ...file,
    ...(materials.length && { materials }),
    documents: file.documents.map((document) => ({ ...document, parts })),
  };
};
const base: Part = { id: "base", name: "Base", material: "plain" };
const arm: Part = { id: "arm", name: "Arm", description: "Thin", material: "red" };
const leg: Part = { id: "leg", name: "Leg", material: "red" };
const red: OwnMaterial = {
  id: "red",
  name: "Red plastic",
  realistic: { color: "#c0392b", roughness: 0.38, metallic: 0, opacity: 1 },
};

const renderPanel = () => render(<MaterialPanel />);
const parts = () => openFile()?.documents[0]?.parts;
const own = () => openFile()?.materials;
const button = (name: string) => screen.getByRole("button", { name });
const colorOf = (section: string) => screen.getByLabelText<HTMLInputElement>(`${section} color`);
const pick = (part: string, add = false) =>
  act(() => select({ kind: "part", part, name: "" }, add));
/** Picks a color in the window for that, and closes it. */
function give(section: string, color: string) {
  const field = colorOf(section);
  fireEvent.input(field, { target: { value: color } });
  act(() => void field.dispatchEvent(new Event("change", { bubbles: true })));
}

beforeEach(() => {
  openForTest(withParts([red], base, arm, leg));
  select(null);
  showPanel("material");
  useView.setState({ shading: "edges", light: "studio" });
});
afterEach(cleanup);

test("a material goes on every selected part in one step", () => {
  renderPanel();
  expect(screen.getByText("No part selected")).toBeDefined();

  pick("base");
  pick("arm", true);
  expect(screen.getByText("2 parts")).toBeDefined();
  expect(screen.getByText("These parts have different materials.")).toBeDefined();
  expect(screen.queryByRole("button", { pressed: true })).toBeNull();
  expect(screen.queryByLabelText("Shaded color")).toBeNull();

  fireEvent.click(button("Cast iron"));
  expect(parts()).toEqual([
    { ...base, material: "cast iron" },
    { ...arm, material: "cast iron" },
    leg,
  ]);
  expect(button("Cast iron").ariaPressed).toBe("true");
  act(() => void undo());
  expect(parts()).toEqual([base, arm, leg]);

  fireEvent.click(button("Red plastic"));
  expect(parts()?.map(({ material }) => material)).toEqual(["red", "red", "red"]);
});

test("Plain is the first in the list, and None isn't in it", () => {
  renderPanel();
  pick("base");
  const [first] = within(screen.getByRole("group", { name: "Materials" })).getAllByRole("button");
  expect(first?.textContent).toBe("Plain");
  expect(first?.ariaPressed).toBe("true");
  expect(screen.queryByRole("button", { name: "None" })).toBeNull();
});

test("another color for one that is built in makes a material of your own", () => {
  renderPanel();
  pick("base");
  fireEvent.click(button("Plastic"));
  give("Realistic", "#aa0000");
  const made = {
    id: "plastic-2",
    name: "Plastic 2",
    realistic: { color: "#aa0000", roughness: 0.38, metallic: 0, opacity: 1 },
  };
  expect(own()).toEqual([red, made]);
  expect(parts()?.[0]?.material).toBe("plastic-2");
  expect(colorOf("Shaded").value).toBe("#aa0000"); // It is the same until it is set.

  give("Shaded", "#00aa00");
  expect(own()?.[1]).toEqual({ ...made, shaded: { color: "#00aa00" } });
  expect(colorOf("Realistic").value).toBe("#aa0000");
  fireEvent.click(button("Same as Realistic"));
  expect(own()?.[1]).toEqual(made);
  act(() => void undo());
  act(() => void undo());
  act(() => void undo());
  expect(own()).toEqual([red]);
  expect(parts()?.[0]?.material).toBe("plastic");
});

test("a color shows on every part that has it while it is picked, and is saved once", () => {
  renderPanel();
  pick("arm");
  expect(screen.getByText("Used by 2 parts")).toBeDefined();
  const before = openFile();
  const field = colorOf("Realistic");
  expect(field.value).toBe("#c0392b");
  fireEvent.input(field, { target: { value: "#aa0000" } });
  fireEvent.input(field, { target: { value: "#bb0000" } });
  expect(useTrying.getState()).toMatchObject({
    shown: ["arm", "leg"],
    look: { color: "#bb0000", shaded: "#bb0000" },
  });
  expect(openFile()).toBe(before);

  act(() => void field.dispatchEvent(new Event("change", { bubbles: true })));
  expect(own()?.[0]?.realistic).toEqual({ ...red.realistic, color: "#bb0000" });
  expect(useTrying.getState().color).toBeUndefined();
  act(() => void undo());
  expect(own()).toEqual([red]);
});

test("a click beside the color window keeps the color", () => {
  renderPanel();
  pick("arm");
  const field = colorOf("Shaded");
  fireEvent.input(field, { target: { value: "#aa0000" } });
  // The order that Chrome has them in.
  fireEvent.blur(field);
  act(() => void field.dispatchEvent(new Event("change", { bubbles: true })));
  expect(own()).toEqual([{ ...red, shaded: { color: "#aa0000" } }]);
  act(() => void undo());
  expect(own()).toEqual([red]);
});

test("Esc in the color window changes nothing", () => {
  renderPanel();
  pick("arm");
  const before = openFile();
  const field = colorOf("Realistic");
  fireEvent.input(field, { target: { value: "#aa0000" } });
  fireEvent.input(field, { target: { value: "#c0392b" } });
  expect(useTrying.getState().color).toBeUndefined();
  fireEvent.blur(field);
  expect(openFile()).toBe(before);
});

test("a separate copy is for the selected part only", () => {
  renderPanel();
  pick("arm");
  fireEvent.click(button("Make a separate copy"));
  expect(own()).toEqual([red, { ...red, id: "red-plastic-2", name: "Red plastic 2" }]);
  expect(parts()?.map(({ material }) => material)).toEqual(["plain", "red-plastic-2", "red"]);
  expect(screen.getByText("Used by 1 part")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Make a separate copy" })).toBeNull();
});

const nameField = () => screen.getByLabelText<HTMLInputElement>("Material");

test("one of your own can get another name, but not an empty one", () => {
  renderPanel();
  pick("arm");
  const type = (value: string) => {
    fireEvent.change(nameField(), { target: { value } });
    fireEvent.blur(nameField());
  };
  type("  ");
  expect(nameField().value).toBe("Red plastic");
  expect(own()).toEqual([red]);
  type(" Rubber ");
  expect(own()).toEqual([{ ...red, name: "Rubber" }]);
  expect(button("Rubber").ariaPressed).toBe("true");
});

test("deleting one names its parts, and puts them on the plain one", () => {
  renderPanel();
  pick("arm");
  fireEvent.click(button("Delete material"));
  const question = within(screen.getByRole("alertdialog", { name: "Delete Red plastic?" }));
  expect(question.getAllByRole("listitem").map((it) => it.textContent)).toEqual(["Arm", "Leg"]);
  fireEvent.click(question.getByRole("button", { name: "Keep it" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(own()).toEqual([red]);

  fireEvent.click(button("Delete material"));
  fireEvent.keyDown(button("Delete"), { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(own()).toEqual([red]);

  fireEvent.click(button("Delete material"));
  fireEvent.click(button("Delete"));
  expect(openFile()).not.toHaveProperty("materials");
  expect(parts()?.map(({ material }) => material)).toEqual(["plain", "plain", "plain"]);
  act(() => void undo());
  expect(own()).toEqual([red]);
  expect(parts()).toEqual([base, arm, leg]);
});

test("one that no part has goes right away", async () => {
  openForTest(withParts([red], base));
  renderPanel();
  pick("base");
  fireEvent.contextMenu(button("Plain"));
  expect(screen.queryByRole("menuitem")).toBeNull();
  fireEvent.contextMenu(button("Red plastic"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete material" }));
  expect(own()).toBeUndefined();
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("a copy has the material of its original until it gets another one", () => {
  openForTest(addInsert(withParts([red], arm), "d", { original: "arm" }));
  renderPanel();
  pick("arm-2");
  expect(screen.getByText("Red plastic, as its original.")).toBeDefined();
  expect(screen.getByText("Used by 2 parts")).toBeDefined();
  expect(button("As original").ariaPressed).toBe("true");
  expect(button("Red plastic").ariaPressed).toBe("false");
  fireEvent.click(button("Brass"));
  expect(materialOn(openFile(), "arm-2")).toBe("brass");
  fireEvent.click(button("As original"));
  expect(parts()?.[1]).toEqual({ id: "arm-2", name: "Arm 2" });
});

test("copies that follow the selected part count as part of it", () => {
  const file = withParts([red], base, arm);
  const { id } = file.documents[0]!;
  const inserted = ["base", "arm"].reduce(
    (before, original) => addInsert(before, id, { original, name: `${original} copy` }),
    file,
  );
  openForTest(inserted);
  renderPanel();
  pick("base");
  expect(screen.getByText(/for this part and the copies that follow\./)).toBeDefined();
  fireEvent.input(colorOf("Realistic"), { target: { value: "#00aa00" } });
  expect(useTrying.getState().shown).toEqual(["base", "base-copy"]);

  // A separate one would take the copy along, so nothing would be separate.
  pick("arm");
  expect(screen.getByText("Used by 2 parts")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Make a separate copy" })).toBeNull();

  pick("arm-copy");
  fireEvent.click(button("Make a separate copy"));
  expect(materialOn(openFile(), "arm-copy")).toBe("red-plastic-2");
  expect(materialOn(openFile(), "arm")).toBe("red");
});

test("a material that is gone is said, and another one can be picked", () => {
  openForTest(withParts([], arm));
  renderPanel();
  expect(screen.getByText(/isn’t in this file/)).toBeDefined();
  expect(lookOf(openFile(), "red")).toEqual(lookOf(null, "plain"));
  fireEvent.click(button("Brass")); // With only one part there is nothing to select first.
  expect(parts()).toEqual([{ ...arm, material: "brass" }]);
});

test("picking a light changes neither the mode nor the file", () => {
  const before = openFile();
  runCommand(commandOf("workshop"));
  expect(useView.getState()).toMatchObject({ shading: "edges", light: "workshop" });
  expect(commandOf("workshop").isOn?.()).toBe(true);
  expect(commandOf("studio").isOn?.()).toBe(false);
  expect(openFile()).toBe(before);
});

test("dark parts are known", () => {
  expect(BUILT_IN.filter((material) => isDark(lookOf(null, material).shaded))).toEqual(["plastic"]);
});

test("a step that made all of a part counts as the part, so its material can be seen", () => {
  const solid = solidForTest("plate");
  const step = { kind: "step" as const, part: "plate", name: "plate" };
  expect(isAllOf(step, solid)).toBe(true);
  expect(isAllOf({ ...step, name: "other" }, solid)).toBe(false);
  expect(isAllOf({ ...step, part: "other" }, solid)).toBe(false);
  expect(isAllOf({ kind: "part", part: "plate", name: "" }, solid)).toBe(true);
});
