import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, afterEach, expect, test } from "vite-plus/test";

import { commandOf, runCommand } from "@/commands/commands";
import { onKeyDown } from "@/commands/shortcuts";
import type { EcadFile, OwnMaterial, Part } from "@/format";
import { select } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { addInsert, newFile } from "@/state/edits";
import { openFile, setMaterial, undo } from "@/state/file";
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
  expect(useTrying.getState().edit).toBeUndefined();
  act(() => void undo());
  expect(own()).toEqual([red]);
});

const slider = (name: string) => screen.getByRole<HTMLInputElement>("slider", { name });
const number = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
const slide = (name: string, value: number) =>
  fireEvent.input(slider(name), { target: { value: String(value) } });
const typeIn = (name: string, value: string) => {
  fireEvent.change(number(name), { target: { value } });
  fireEvent.blur(number(name));
};

test("dragging a slider shows at once, and is saved once", () => {
  renderPanel();
  pick("arm");
  const before = openFile();
  expect(slider("Roughness").value).toBe("0.38");
  slide("Roughness", 0.5);
  slide("Roughness", 0.7);
  expect(number("Roughness").value).toBe("0.7");
  expect(useTrying.getState()).toMatchObject({ shown: ["arm", "leg"], look: { roughness: 0.7 } });
  expect(openFile()).toBe(before);
  fireEvent.pointerUp(slider("Roughness"));
  expect(own()?.[0]?.realistic).toEqual({ ...red.realistic, roughness: 0.7 });
  expect(useTrying.getState().edit).toBeUndefined();
  act(() => void undo());
  expect(openFile()).toEqual(before);

  slide("Metallic", 0.5);
  slide("Metallic", 0); // Back where it was, there is nothing to undo.
  fireEvent.pointerUp(slider("Metallic"));
  expect(openFile()).toEqual(before);
});

test("a key that is let go doesn't end a drag", () => {
  renderPanel();
  pick("arm");
  const before = openFile();
  fireEvent.pointerDown(slider("Roughness"));
  slide("Roughness", 0.5);
  fireEvent.keyUp(slider("Roughness"), { key: "Shift" });
  expect(openFile()).toBe(before);
  slide("Roughness", 0.7);
  fireEvent.pointerUp(slider("Roughness"));
  expect(own()?.[0]?.realistic.roughness).toBe(0.7);
  act(() => void undo());
  expect(openFile()).toEqual(before);
});

test("the slider keeps the keyboard when it makes a material of your own", () => {
  renderPanel();
  pick("base");
  const it = slider("Opacity");
  it.focus();
  slide("Opacity", 0.99);
  slide("Opacity", 0.98);
  fireEvent.keyUp(it, { key: "ArrowLeft" });
  expect(own()?.[1]).toMatchObject({ id: "plain-2", realistic: { opacity: 0.98 } });
  expect(document.activeElement).toBe(it);
  expect(slider("Opacity")).toBe(it);
});

test("a number can be typed, but only from 0 to 1", () => {
  renderPanel();
  pick("arm");
  typeIn("Metallic", "0.255");
  expect(own()?.[0]?.realistic.metallic).toBe(0.255);
  typeIn("Metallic", "2");
  expect(screen.getByText("Type a number from 0 to 1.")).toBeDefined();
  expect(number("Metallic").ariaInvalid).toBe("true");
  expect(own()?.[0]?.realistic.metallic).toBe(0.255);
  number("Metallic").focus();
  fireEvent.keyDown(number("Metallic"), { key: "Escape" });
  expect(number("Metallic").value).toBe("0.255");
  number("Metallic").focus();
  fireEvent.change(number("Metallic"), { target: { value: "0.5" } });
  fireEvent.keyDown(number("Metallic"), { key: "Escape" });
  expect(own()?.[0]?.realistic.metallic).toBe(0.255);
});

test("a wrong number goes when the parts get another material", () => {
  renderPanel();
  pick("arm");
  typeIn("Roughness", "5");
  expect(number("Roughness").ariaInvalid).toBe("true");
  act(() => setMaterial(["arm"], "brass"));
  expect(number("Roughness").value).toBe("0.22");
  expect(number("Roughness").ariaInvalid).toBe("false");
});

test("Tab reaches the settings that an amount turns on", () => {
  renderPanel();
  pick("arm");
  fireEvent.click(button("Coat"));
  number("Coat amount").focus();
  fireEvent.change(number("Coat amount"), { target: { value: "0.7" } });
  fireEvent.keyDown(number("Coat amount"), { key: "Tab" });
  expect(slider("Coat roughness").disabled).toBe(false); // Before the browser looks for it.
  fireEvent.blur(number("Coat amount"));
  expect(own()?.[0]?.realistic.coat).toEqual({ amount: 0.7, roughness: 0.1 });
});

test("Ctrl+Z on a slider undoes, and its arrows stay its own", () => {
  renderPanel();
  pick("arm");
  const before = openFile();
  const it = slider("Roughness");
  it.focus();
  slide("Roughness", 0.5);
  fireEvent.keyUp(it, { key: "ArrowRight" });
  const isTaken = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
    Object.defineProperty(event, "target", { value: it });
    act(() => onKeyDown(event));
    return event.defaultPrevented;
  };
  expect(isTaken({ key: "ArrowRight" })).toBe(false);
  expect(isTaken({ key: "Home" })).toBe(false);
  expect(isTaken({ key: "z", ctrlKey: true })).toBe(true);
  expect(openFile()).toEqual(before);
});

test("a built-in material keeps its texture when it gets a coat", () => {
  renderPanel();
  act(() => setMaterial(["base"], "wood"));
  pick("base");
  fireEvent.click(button("Coat"));
  slide("Coat amount", 0.8);
  expect(useTrying.getState().look?.texture).toBe("wood");
  fireEvent.pointerUp(slider("Coat amount"));
  const made = { texture: "wood", coat: { amount: 0.8, roughness: 0.1 } };
  expect(own()?.[1]?.realistic).toMatchObject(made);
  typeIn("Roughness", "0.4");
  expect(own()?.[1]?.realistic).toMatchObject({ ...made, roughness: 0.4 });
});

test("coat and sheen are folded until a material has them", () => {
  renderPanel();
  pick("arm");
  for (const title of ["Coat", "Sheen"]) expect(button(title).ariaExpanded).toBe("false");
  expect(screen.queryByRole("slider", { name: "Coat amount" })).toBeNull();

  fireEvent.click(button("Coat"));
  expect(slider("Coat roughness").disabled).toBe(true);
  slide("Coat amount", 0.8);
  expect(slider("Coat roughness").disabled).toBe(false);
  fireEvent.pointerUp(slider("Coat amount"));
  typeIn("Coat roughness", "0.3");
  expect(own()?.[0]?.realistic).toEqual({
    ...red.realistic,
    coat: { amount: 0.8, roughness: 0.3 },
  });
  // Without a coat it is still open, and knows how rough it was.
  slide("Coat amount", 0);
  fireEvent.pointerUp(slider("Coat amount"));
  expect(slider("Coat roughness").value).toBe("0.3");
  expect(slider("Coat roughness").disabled).toBe(true);
  typeIn("Coat amount", "0.5");

  fireEvent.click(button("Sheen"));
  expect(screen.getByLabelText<HTMLInputElement>("Sheen color").disabled).toBe(true);
  typeIn("Sheen amount", "1");
  give("Sheen", "#ff8800");
  expect(own()?.[0]?.realistic.sheen).toEqual({ amount: 1, roughness: 0.5, color: "#ff8800" });

  pick("base");
  expect(button("Coat").ariaExpanded).toBe("false");
  pick("leg");
  expect(button("Coat").ariaExpanded).toBe("true");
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
  expect(useTrying.getState().edit).toBeUndefined();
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
