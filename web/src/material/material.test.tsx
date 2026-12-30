import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
const field = () => screen.getByRole("button", { name: /^Material: / });
const grid = () => screen.queryByRole("group", { name: "Materials" });
/** Opens the grid, if it isn't, and finds a ball in it. */
function ball(name: string) {
  if (!grid()) fireEvent.click(field());
  return within(grid()!).getByRole("button", { name });
}
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
const colorOf = (section: string) => screen.getByLabelText<HTMLInputElement>(`${section} color`);
const pick = (part: string, add = false) =>
  act(() => select({ kind: "part", part, name: "" }, add));
/** Picks a color in the window for that, and closes it. */
function give(section: string, color: string) {
  const input = colorOf(section);
  fireEvent.input(input, { target: { value: color } });
  act(() => void input.dispatchEvent(new Event("change", { bubbles: true })));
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
  expect(field().textContent).toBe("Different materials");
  expect(screen.queryByLabelText("Shaded color")).toBeNull();
  expect(ball("Plain")).toBeDefined();
  expect(screen.queryByRole("button", { pressed: true })).toBeNull();

  fireEvent.click(ball("Cast iron"));
  expect(grid()).toBeNull();
  expect(parts()).toEqual([
    { ...base, material: "cast iron" },
    { ...arm, material: "cast iron" },
    leg,
  ]);
  expect(field().textContent).toBe("Cast iron");
  expect(ball("Cast iron").ariaPressed).toBe("true");
  act(() => void undo());
  expect(parts()).toEqual([base, arm, leg]);

  fireEvent.click(ball("Red plastic"));
  expect(parts()?.map(({ material }) => material)).toEqual(["red", "red", "red"]);
});

test("Plain is the first in the list, and None isn't in it", () => {
  renderPanel();
  pick("base");
  expect(ball("Plain")).toBeDefined();
  const [first] = within(grid()!).getAllByRole("button");
  expect(first?.textContent).toBe("Plain");
  expect(first?.ariaPressed).toBe("true");
  expect(screen.queryByRole("button", { name: "None" })).toBeNull();
});

test("the grid opens on the material, goes by the arrow keys, and Esc changes nothing", async () => {
  renderPanel();
  pick("arm");
  const before = openFile();
  expect(ball("Red plastic").ariaPressed).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(ball("Red plastic")));
  press("ArrowUp");
  expect(document.activeElement).toBe(ball("Wood"));
  press("ArrowLeft");
  expect(document.activeElement).toBe(ball("Aluminum"));
  press("ArrowUp");
  expect(document.activeElement).toBe(ball("Plain"));
  press("ArrowUp"); // There is nothing above it.
  expect(document.activeElement).toBe(ball("Plain"));
  press("Escape");
  await waitFor(() => expect(grid()).toBeNull());
  expect(openFile()).toBe(before);
  await waitFor(() => expect(document.activeElement).toBe(field()));
});

test("the field has the focus again after picking with the keyboard, but not with the mouse", async () => {
  renderPanel();
  pick("arm");
  fireEvent.click(ball("Brass"), { detail: 1 });
  await waitFor(() => expect(grid()).toBeNull());
  expect(document.activeElement).toBe(document.body);
  fireEvent.click(ball("Steel"), { detail: 0 }); // As the browser does for Enter and Space.
  await waitFor(() => expect(document.activeElement).toBe(field()));
});

test("picking the one that a part has is nothing to undo", () => {
  renderPanel();
  pick("arm");
  const before = openFile();
  fireEvent.click(ball("Red plastic"));
  expect(grid()).toBeNull();
  expect(openFile()).toBe(before);
});

test("another color for one that is built in makes a material of your own", () => {
  renderPanel();
  pick("base");
  fireEvent.click(ball("Plastic"));
  give("Realistic", "#aa0000");
  const made = {
    id: "plastic-2",
    name: "Plastic 2",
    realistic: { color: "#aa0000", roughness: 0.38, metallic: 0, opacity: 1, texture: "plastic" },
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
  const input = colorOf("Realistic");
  expect(input.value).toBe("#c0392b");
  fireEvent.input(input, { target: { value: "#aa0000" } });
  fireEvent.input(input, { target: { value: "#bb0000" } });
  expect(useTrying.getState()).toMatchObject({
    shown: ["arm", "leg"],
    look: { color: "#bb0000", shaded: "#bb0000" },
  });
  expect(openFile()).toBe(before);

  act(() => void input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(own()?.[0]?.realistic).toEqual({ ...red.realistic, color: "#bb0000" });
  expect(useTrying.getState().color).toBeUndefined();
  act(() => void undo());
  expect(own()).toEqual([red]);
});

test("a click beside the color window keeps the color", () => {
  renderPanel();
  pick("arm");
  const input = colorOf("Shaded");
  fireEvent.input(input, { target: { value: "#aa0000" } });
  // The order that Chrome has them in.
  fireEvent.blur(input);
  act(() => void input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(own()).toEqual([{ ...red, shaded: { color: "#aa0000" } }]);
  act(() => void undo());
  expect(own()).toEqual([red]);
});

test("Esc in the color window changes nothing", () => {
  renderPanel();
  pick("arm");
  const before = openFile();
  const input = colorOf("Realistic");
  fireEvent.input(input, { target: { value: "#aa0000" } });
  fireEvent.input(input, { target: { value: "#c0392b" } });
  expect(useTrying.getState().color).toBeUndefined();
  fireEvent.blur(input);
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

const nameField = () => screen.getByLabelText<HTMLInputElement>("Name");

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
  expect(ball("Rubber").ariaPressed).toBe("true");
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
  fireEvent.contextMenu(ball("Plain"));
  expect(screen.queryByRole("menuitem")).toBeNull();
  fireEvent.contextMenu(ball("Red plastic"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete material" }));
  expect(own()).toBeUndefined();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(grid()).toBeNull();
});

test("a copy has the material of its original until it gets another one", () => {
  openForTest(addInsert(withParts([red], arm), "d", { original: "arm" }));
  renderPanel();
  pick("arm-2");
  expect(field().ariaLabel).toBe("Material: Red plastic (as original)");
  // Not inside of the name, which is cut short if it is long.
  expect(within(field()).getByText("Red plastic").textContent).toBe("Red plastic");
  expect(within(field()).getByText("(as original)")).toBeDefined();
  expect(screen.getByText("Used by 2 parts")).toBeDefined();
  expect(ball("As original").ariaPressed).toBe("true");
  expect(ball("Red plastic").ariaPressed).toBe("false");
  fireEvent.click(ball("Brass"));
  expect(field().textContent).toBe("Brass");
  expect(materialOn(openFile(), "arm-2")).toBe("brass");
  fireEvent.click(ball("As original"));
  expect(parts()?.[1]).toEqual({ id: "arm-2", name: "Arm 2" });
});

test("copies of parts with different materials go back to their originals together", async () => {
  const file = withParts([red], base, arm);
  const { id } = file.documents[0]!;
  const inserted = ["base", "arm"].reduce(
    (before, original) => addInsert(before, id, { original, name: `${original} copy` }),
    file,
  );
  openForTest(inserted);
  renderPanel();
  pick("base-copy");
  pick("arm-copy", true);
  expect(field().textContent).toBe("Different materials");
  expect(ball("As original").ariaPressed).toBe("false");
  await waitFor(() => expect(document.activeElement?.role).toBe("dialog"));
  press("ArrowDown");
  expect(document.activeElement).toBe(ball("Plain"));
  fireEvent.click(ball("Brass"));
  expect(ball("Brass").ariaPressed).toBe("true");
  fireEvent.click(ball("As original"));
  expect(materialOn(openFile(), "base-copy")).toBe("plain");
  expect(materialOn(openFile(), "arm-copy")).toBe("red");
  expect(openFile()?.documents).toEqual(inserted.documents);

  pick("base"); // One that isn't a copy has nothing to go back to.
  pick("arm-copy", true);
  expect(ball("Plain")).toBeDefined();
  expect(within(grid()!).queryByRole("button", { name: "As original" })).toBeNull();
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
  fireEvent.click(ball("Brass")); // With only one part there is nothing to select first.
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

test("a part and a copy that follows another one have the same material", () => {
  openForTest(addInsert(withParts([red], arm, leg), "d", { original: "arm" }));
  renderPanel();
  pick("leg");
  pick("arm-2", true);
  expect(field().textContent).toBe("Red plastic");
  expect(ball("Red plastic").ariaPressed).toBe("true");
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
