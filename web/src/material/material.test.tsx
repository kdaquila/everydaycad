import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, afterEach, expect, test } from "vite-plus/test";

import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, OwnMaterial, Part } from "@/format";
import { areHidden } from "@/hiding/mode";
import { useHiding } from "@/hiding/state";
import { showThingMenu, ThingMenu } from "@/list/ThingMenu";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { addInsert, newFile } from "@/state/edits";
import { openFile, undo } from "@/state/file";
import { BUILT_IN, lookOf, materialOn } from "@/state/materials";
import { openForTest } from "@/state/openForTest";
import { showPanel, useWindow } from "@/state/window";
import { isDark } from "@/view/looks";
import { isAllOf } from "@/view/Parts";
import { useView } from "@/view/view";

import { isFound } from "./finding";
import { DeleteMaterial } from "./DeleteMaterial";
import { MaterialPopup } from "./MaterialPopup";
import { MaterialsPanel } from "./MaterialsPanel";
import { AT_FIRST } from "./sorting";
import { pickMaterial, useMaterials } from "./state";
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
  base: "plastic",
  color: "#c0392b",
};

const renderPanel = () =>
  render(
    <>
      <MaterialsPanel />
      <MaterialPopup />
      <DeleteMaterial />
    </>,
  );
const table = () => within(screen.getByRole("grid", { name: "Materials" }));
const row = (name: string) => table().getByRole("row", { name });
/** The names of the rows, from the top. */
const rows = () =>
  table()
    .getAllByRole("row")
    .slice(1)
    .map((it) => it.ariaLabel);
const head = (name: string) => table().getByRole("button", { name });
/** Clicks a line in the menu of a row. */
const choose = async (from: string, name: string) => {
  fireEvent.contextMenu(row(from));
  fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(`^${name}`) }));
};
const parts = () => openFile()?.documents[0]?.parts;
const own = () => openFile()?.materials;
const button = (name: string) => screen.getByRole("button", { name });
const grid = () => screen.queryByRole("dialog", { name: "Materials" });
const bases = () => screen.queryByRole("dialog", { name: "Bases" });
/** Opens the picker for the selected parts, as the menus do. */
const openPicker = () => act(() => pickMaterial(10, 10));
/** Opens the picker, if it isn't, and finds a ball in it. */
function ball(name: string) {
  if (!grid()) openPicker();
  return within(grid()!).getByRole("button", { name });
}
/** What the selected parts have, as the picker marks it. */
const marked = () => {
  if (!grid()) openPicker();
  return within(grid()!)
    .queryAllByRole("button", { pressed: true })
    .map((it) => it.textContent);
};
const search = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Search materials" });
const type = (value: string) => fireEvent.change(search(), { target: { value } });
/** The names of all balls in the picker, by the heading above them. */
const listed = () =>
  Object.fromEntries(
    within(grid()!)
      .getAllByRole("region")
      .map((group) => [
        group.ariaLabel,
        within(group)
          .getAllByRole("button")
          .map((it) => it.textContent),
      ]),
  );
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
const nameField = (name = "Red plastic") =>
  screen.getByLabelText<HTMLInputElement>(`Name of ${name}`);
const colorOf = (section: string) =>
  screen.getByLabelText<HTMLInputElement>(`${section} color of Red plastic`);
const baseField = (name = "Red plastic") =>
  screen.getByRole("button", { name: new RegExp(`^Base of ${name}: `) });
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
  useMaterials.setState({ sort: AT_FIRST, typed: "", naming: undefined, doomed: undefined });
  showPanel("materials");
  useView.setState({ shading: "simple", light: "studio" });
});
afterEach(cleanup);

test("a material goes on every selected part in one step", () => {
  renderPanel();
  pick("base");
  pick("arm", true);
  expect(marked()).toEqual([]); // They differ.

  fireEvent.click(ball("Cast iron"));
  expect(grid()).toBeNull();
  expect(parts()).toEqual([
    { ...base, material: "cast iron" },
    { ...arm, material: "cast iron" },
    leg,
  ]);
  expect(marked()).toEqual(["Cast iron"]);
  act(() => void undo());
  expect(parts()).toEqual([base, arm, leg]);

  fireEvent.click(ball("Red plastic"));
  expect(parts()?.map(({ material }) => material)).toEqual(["red", "red", "red"]);
});

test("the materials are in groups, and the custom ones come first", () => {
  renderPanel();
  pick("base");
  expect(ball("Plain").ariaPressed).toBe("true");
  expect(Object.keys(listed())).toEqual([
    "Custom",
    "Painted",
    "Metal",
    "Wood",
    "Plastic",
    "Acrylic and glass",
    "Cloth and leather",
    "Rubber, stone and ceramic",
  ]);
  expect(listed()).toMatchObject({
    Custom: ["Red plastic"],
    Painted: ["Plain", "Matte paint", "Glossy paint", "Metallic paint"],
  });
  expect(Object.values(listed()).flat()).toHaveLength(BUILT_IN.length + 1);
  expect(screen.queryByRole("button", { name: "None" })).toBeNull();
});

test("a search finds materials by name, kind and look, and Enter picks the first", async () => {
  renderPanel();
  pick("base");
  openPicker();
  await waitFor(() => expect(document.activeElement).toBe(search()));
  type("oak");
  expect(listed()).toEqual({ Wood: ["Oak", "Oiled oak", "Varnished oak"] });
  type("varnish");
  expect(listed()).toEqual({
    Wood: ["Varnished spruce", "Varnished maple", "Varnished oak", "Varnished walnut"],
  });
  type("  Shiny METAL ");
  expect(Object.keys(listed())).toEqual(["Painted", "Metal"]);
  expect(listed()["Painted"]).toEqual(["Metallic paint"]);
  expect(listed()["Metal"]).toContain("Chrome");
  expect(listed()["Metal"]).not.toContain("Cast iron");
  type("turned");
  expect(listed()).toEqual({ Metal: ["Machined brass", "Machined copper", "Machined gold"] });
  type("red"); // One of your own, by its name.
  expect(listed()).toMatchObject({ Custom: ["Red plastic"] });
  type("nothing like it");
  expect(screen.getByText("No material fits that.")).toBeDefined();
  press("Enter");
  expect(parts()?.[0]?.material).toBe("plain");
  type("walnut");
  press("Enter");
  expect(parts()?.[0]?.material).toBe("walnut");
  expect(grid()).toBeNull();
  openPicker(); // It starts afresh.
  expect(search().value).toBe("");
});

test("every built-in material is found by its own name", () => {
  const file = withParts([]);
  for (const material of BUILT_IN) expect(isFound(file, material, material)).toBe(true);
});

test("the arrow keys go through the groups, and Esc changes nothing", async () => {
  renderPanel();
  pick("arm");
  const before = openFile();
  openPicker();
  await waitFor(() => expect(document.activeElement).toBe(search()));
  press("ArrowDown"); // To the one that the part has.
  expect(document.activeElement).toBe(ball("Red plastic"));
  press("ArrowDown");
  expect(document.activeElement).toBe(ball("Plain"));
  press("ArrowRight");
  press("ArrowRight");
  press("ArrowRight");
  expect(document.activeElement).toBe(ball("Metallic paint"));
  press("ArrowRight");
  expect(document.activeElement).toBe(ball("Steel"));
  press("ArrowDown");
  expect(document.activeElement).toBe(ball("Aluminum"));
  press("ArrowUp");
  press("ArrowUp");
  press("ArrowUp");
  expect(document.activeElement).toBe(ball("Red plastic"));
  press("ArrowUp"); // Above all of them is the search.
  expect(document.activeElement).toBe(search());
  press("ArrowDown");
  press("s"); // A letter goes on searching.
  expect(document.activeElement).toBe(search());
  press("Escape");
  await waitFor(() => expect(grid()).toBeNull());
  expect(openFile()).toBe(before);
});

test("the button of a base has the focus again after the keyboard, but not after the mouse", async () => {
  renderPanel();
  fireEvent.click(baseField());
  fireEvent.click(within(bases()!).getByRole("button", { name: "Brass" }), { detail: 1 });
  await waitFor(() => expect(bases()).toBeNull());
  expect(document.activeElement).toBe(document.body);
  fireEvent.click(baseField());
  fireEvent.click(within(bases()!).getByRole("button", { name: "Steel" }), { detail: 0 }); // As the browser does for Enter and Space.
  await waitFor(() => expect(document.activeElement).toBe(baseField()));
});

test("picking the one that a part has is nothing to undo", () => {
  renderPanel();
  pick("arm");
  const before = openFile();
  fireEvent.click(ball("Red plastic"));
  expect(grid()).toBeNull();
  expect(openFile()).toBe(before);
});

test("Custom material makes one for the selected parts, and shows it", () => {
  renderPanel();
  pick("base");
  pick("arm", true);
  openPicker();
  fireEvent.click(button("Custom material"));
  expect(grid()).toBeNull();
  const made = { id: "custom-material", name: "Custom material", base: "plain" };
  const { color } = lookOf(null, "plain");
  expect(own()).toEqual([red, { ...made, color }]);
  expect(parts()?.map(({ material }) => material)).toEqual([made.id, made.id, "red"]);
  expect(nameField("Custom material").value).toBe("Custom material");
  expect(baseField("Custom material").textContent).toBe("Plain");
  expect(rows()[0]).toBe("Custom material");
  expect(within(row("Custom material")).getByRole("button", { name: "2 parts" })).toBeDefined();
  act(() => void undo()); // All of it is one step.
  expect(own()).toEqual([red]);
  expect(parts()).toEqual([base, arm, leg]);
});

test("another base changes every part that has it, and keeps the colors", () => {
  renderPanel();
  pick("arm");
  expect(baseField().textContent).toBe("Plastic");
  fireEvent.click(baseField());
  const picker = within(screen.getByRole("dialog", { name: "Bases" }));
  // Only those that are built in can be one.
  expect(picker.queryByRole("button", { name: "Red plastic" })).toBeNull();
  expect(picker.queryByRole("button", { name: "Custom material" })).toBeNull();
  expect(picker.getByRole("button", { name: "Plastic" }).ariaPressed).toBe("true");
  fireEvent.click(picker.getByRole("button", { name: "Varnished spruce" }));
  expect(own()).toEqual([{ ...red, base: "varnished spruce" }]);
  expect(parts()).toEqual([base, arm, leg]);
  const { color, coat } = lookOf(openFile(), "red");
  expect(color).toBe("#c0392b");
  expect(coat.amount).toBe(1);
  act(() => void undo());
  expect(own()).toEqual([red]);
});

test("the color for Simple is that of Realistic until it is set", async () => {
  renderPanel();
  pick("arm");
  give("Realistic", "#aa0000");
  expect(colorOf("Simple").value).toBe("#aa0000");
  give("Simple", "#00aa00");
  expect(own()).toEqual([{ ...red, color: "#aa0000", shaded_color: "#00aa00" }]);
  expect(colorOf("Realistic").value).toBe("#aa0000");
  await choose("Red plastic", "Same color for Simple");
  expect(own()).toEqual([{ ...red, color: "#aa0000" }]);
});

test("a color shows on every part that has it while it is picked, and is saved once", () => {
  renderPanel();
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
  expect(own()).toEqual([{ ...red, color: "#bb0000" }]);
  expect(useTrying.getState().edit).toBeUndefined();
  act(() => void undo());
  expect(own()).toEqual([red]);
});

test("a click beside the color window keeps the color", () => {
  renderPanel();
  pick("arm");
  const input = colorOf("Simple");
  fireEvent.input(input, { target: { value: "#aa0000" } });
  // The order that Chrome has them in.
  fireEvent.blur(input);
  act(() => void input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(own()).toEqual([{ ...red, shaded_color: "#aa0000" }]);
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

test("a separate copy is for the selected part only", async () => {
  renderPanel();
  pick("arm");
  await choose("Red plastic", "Make a separate copy");
  expect(own()).toEqual([red, { ...red, id: "red-plastic-2", name: "Red plastic 2" }]);
  expect(parts()?.map(({ material }) => material)).toEqual(["plain", "red-plastic-2", "red"]);
  expect(rows()[0]).toBe("Red plastic 2");
});

test("one that is built in has nothing to change, but can be copied to customize", async () => {
  renderPanel();
  pick("base");
  const brass = within(row("Brass"));
  for (const role of ["textbox", "slider"]) expect(brass.queryByRole(role)).toBeNull();
  expect(brass.queryByRole("button", { name: /^Base/ })).toBeNull();
  await choose("Brass", "Copy to customize");
  const { color } = lookOf(null, "brass");
  expect(own()).toEqual([red, { id: "brass-2", name: "Brass 2", base: "brass", color }]);
  expect(parts()).toEqual([base, arm, leg]); // Parts only get it when you say so.
  await waitFor(() => expect(document.activeElement).toBe(nameField("Brass 2")));
});

test("one of your own can get another name, but not an empty one", () => {
  renderPanel();
  pick("arm");
  const call = (value: string) => {
    fireEvent.change(nameField(), { target: { value } });
    fireEvent.blur(nameField());
  };
  call("  ");
  expect(nameField().value).toBe("Red plastic");
  expect(own()).toEqual([red]);
  fireEvent.change(nameField(), { target: { value: "Gone" } });
  fireEvent.keyDown(nameField(), { key: "Escape" });
  expect(own()).toEqual([red]);
  call(" Rubber ");
  expect(own()).toEqual([{ ...red, name: "Rubber" }]);
  expect(marked()).toEqual(["Rubber"]);
});

test("deleting one names its parts, and puts them on the plain one", async () => {
  renderPanel();
  pick("arm");
  await choose("Red plastic", "Delete");
  const question = within(screen.getByRole("dialog", { name: "Delete Red plastic?" }));
  expect(question.getAllByRole("listitem").map((it) => it.textContent)).toEqual(["Arm", "Leg"]);
  fireEvent.click(question.getByRole("button", { name: "Keep it" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(own()).toEqual([red]);

  await choose("Red plastic", "Delete");
  fireEvent.keyDown(button("Delete"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(own()).toEqual([red]);

  await choose("Red plastic", "Delete");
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
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(grid()).toBeNull();
});

test("a copy has the material of its original until it gets another one", () => {
  openForTest(addInsert(withParts([red], arm), "d", { original: "arm" }));
  renderPanel();
  pick("arm-2");
  expect(button("2 parts")).toBeDefined();
  expect(marked()).toEqual(["As original"]); // And not Red plastic too.
  fireEvent.click(ball("Brass"));
  expect(marked()).toEqual(["Brass"]);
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
  expect(marked()).toEqual([]);
  await waitFor(() => expect(document.activeElement).toBe(search()));
  press("ArrowDown"); // None is marked, so to the first.
  expect(document.activeElement).toBe(ball("As original"));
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

test("a part with a material that is gone looks plain, and can get another one", () => {
  openForTest(withParts([], arm));
  renderPanel();
  pick("arm");
  expect(lookOf(openFile(), "red")).toEqual(lookOf(null, "plain"));
  fireEvent.click(ball("Brass"));
  expect(parts()).toEqual([{ ...arm, material: "brass" }]);
});

test("picking a light changes neither the mode nor the file", () => {
  const before = openFile();
  act(() => useView.setState({ shading: "realistic" }));
  runCommand(commandOf("workshop"));
  expect(useView.getState()).toMatchObject({ shading: "realistic", light: "workshop" });
  expect(commandOf("workshop").isOn?.()).toBe(true);
  expect(commandOf("studio").isOn?.()).toBe(false);
  expect(openFile()).toBe(before);
});

/** The heads that say that they are sorted by. */
const sortedBy = () =>
  table()
    .getAllByRole("columnheader")
    .filter((it) => it.ariaSort);
const find = (value: string) =>
  fireEvent.change(screen.getByLabelText("Search the table"), { target: { value } });
const apply = (name: string) => within(row(name)).queryByRole("button", { name: /^Apply to/ });

test("only the row that you are at has a button, and it puts the material on the selected parts", () => {
  renderPanel();
  expect(screen.getByText("Select parts first, to give them a material.")).toBeDefined();
  fireEvent.pointerEnter(row("Brass"));
  expect(apply("Brass")).toBeNull();

  pick("base");
  act(() => select({ kind: "face", part: "arm", name: "top" }, true)); // It stands for its part.
  expect(screen.getByText("2 parts selected")).toBeDefined();
  expect(apply("Brass")?.textContent).toBe("Apply to 2 parts");
  expect(apply("Steel")).toBeNull();
  fireEvent.click(apply("Brass")!);
  expect(parts()?.map(({ material }) => material)).toEqual(["brass", "brass", "red"]);
  expect(apply("Brass")?.ariaDisabled).toBe("true"); // They have it now.

  fireEvent.pointerLeave(row("Brass"));
  fireEvent.click(row("Steel"));
  fireEvent.pointerEnter(row("Oak"));
  expect(apply("Steel")).not.toBeNull();
  expect(apply("Oak")).not.toBeNull();
  act(() => row("Chrome").focus());
  expect(apply("Chrome")).not.toBeNull();
});

test("no row moves until a head is clicked or the tab is opened again", () => {
  renderPanel();
  const before = rows();
  expect(before.slice(0, 2)).toEqual(["Red plastic", "Plain"]);
  pick("arm");
  pick("leg", true);
  fireEvent.click(row("Steel"));
  fireEvent.click(apply("Steel")!);
  expect(rows()).toEqual(before);
  fireEvent.click(button("New material"));
  expect(rows()).toEqual(["Custom material", ...before]);

  act(() => showPanel("history"));
  expect(screen.queryByRole("grid")).toBeNull();
  act(() => showPanel("materials"));
  expect(rows()[0]).toBe("Steel");

  expect(sortedBy().map((it) => it.textContent)).toEqual(["Used by"]);
  fireEvent.click(head("Material"));
  expect(rows()[0]).toBe("Acrylic");
  expect(sortedBy().map((it) => it.ariaSort)).toEqual(["ascending"]);
  fireEvent.click(head("Material"));
  expect(rows().at(-1)).toBe("Acrylic");
  expect(sortedBy().map((it) => it.ariaSort)).toEqual(["descending"]);
});

test("the search of the table finds families too", () => {
  renderPanel();
  find("custom");
  expect(rows()).toEqual(["Red plastic"]);
  find("wood oiled");
  expect(rows()).toEqual(["Oiled maple", "Oiled oak", "Oiled walnut"]);
  find("nothing like it");
  expect(screen.getByText("No material fits that.")).toBeDefined();
});

test("the number of parts selects them", () => {
  renderPanel();
  fireEvent.click(within(row("Red plastic")).getByRole("button", { name: "2 parts" }));
  expect(useSelection.getState().selected.map(({ part }) => part)).toEqual(["arm", "leg"]);
  expect(within(row("Steel")).queryByRole("button", { name: /part/ })).toBeNull();
});

test("the table works with the keyboard", async () => {
  renderPanel();
  pick("base");
  act(() => row("Red plastic").focus());
  press("ArrowDown");
  expect(document.activeElement).toBe(row("Plain"));
  press("Delete"); // Never the selected part.
  expect(useWindow.getState().notice).toContain("Plain is built in");
  expect(parts()).toEqual([base, arm, leg]);
  press("End");
  expect(document.activeElement?.ariaLabel).toBe(rows().at(-1));
  press("Home");
  press("Enter");
  expect(parts()?.[0]?.material).toBe("red");
  press("F2");
  await waitFor(() => expect(document.activeElement).toBe(nameField()));
  fireEvent.change(nameField(), { target: { value: "Ruby" } });
  press("Enter");
  expect(own()?.[0]?.name).toBe("Ruby");
  expect(document.activeElement).toBe(row("Ruby"));
  press("Delete");
  expect(screen.getByRole("dialog", { name: "Delete Ruby?" })).toBeDefined();
  fireEvent.click(button("Keep it"));
  await waitFor(() => expect(document.activeElement).toBe(row("Ruby")));
});

test("after Del, the next row has the keyboard, so another one isn't for the view", async () => {
  openForTest(withParts([red, { ...red, id: "blue", name: "Blue" }], base));
  renderPanel();
  act(() => row("Red plastic").focus());
  const next = rows()[rows().indexOf("Red plastic") + 1]!;
  press("Delete");
  expect(own()?.map(({ name }) => name)).toEqual(["Blue"]);
  await waitFor(() => expect(document.activeElement).toBe(row(next)));
});

test("a menu in the view doesn't come back once its part is no longer selected", () => {
  renderPanel();
  render(<ThingMenu />);
  act(() => showThingMenu({ kind: "face", part: "arm", name: "top" }, 10, 10));
  expect(screen.getByRole("menu")).toBeDefined();
  act(() => select(null));
  act(() => select({ kind: "face", part: "leg", name: "top" }));
  expect(screen.queryByRole("menu")).toBeNull();
  act(() => useMaterials.setState({ picking: { x: 1, y: 1 } }));
  act(() => select(null));
  expect(useMaterials.getState().picking).toBeUndefined();
});

test("the menu in the view has the material, for all that is selected", async () => {
  renderPanel();
  render(<ThingMenu />);
  pick("base");
  const face = { kind: "face", part: "arm", name: "top" } as const;
  act(() => select(face, true));
  act(() => showThingMenu(face, 10, 10)); // It is selected already, so the others stay.
  fireEvent.click(await screen.findByRole("menuitem", { name: /^Material/ }));
  await waitFor(() => expect(grid()).not.toBeNull());
  fireEvent.click(ball("Brass"));
  expect(parts()?.map(({ material }) => material)).toEqual(["brass", "brass", "red"]);

  act(() => showThingMenu({ kind: "edge", part: "leg", name: "e" }, 10, 10));
  expect(useSelection.getState().selected).toEqual([{ kind: "edge", part: "leg", name: "e" }]);
  act(() => select(null));
});

test("the menu of a face hides its whole part", async () => {
  render(<ThingMenu />);
  act(() => showThingMenu({ kind: "face", part: "arm", name: "top" }, 10, 10));
  expect(screen.getByText("Face of Arm")).toBeDefined();
  fireEvent.click(await screen.findByRole("menuitem", { name: /^Hide ?V$/ }));
  expect(areHidden([{ kind: "part", part: "arm", name: "" }])).toBe(true);
  act(() => useHiding.setState(useHiding.getInitialState()));
});

test("a part and a copy that follows another one have the same material", () => {
  openForTest(addInsert(withParts([red], arm, leg), "d", { original: "arm" }));
  renderPanel();
  pick("leg");
  pick("arm-2", true);
  expect(marked()).toEqual(["Red plastic"]);
});

test("dark parts are known", () => {
  const DARK = [
    "blackened steel",
    "walnut",
    "oiled walnut",
    "varnished walnut",
    "plastic",
    "carbon fiber",
    "velvet",
    "leather",
    "rubber",
  ];
  expect(BUILT_IN.filter((material) => isDark(lookOf(null, material).shaded))).toEqual(DARK);
});

test("a step that made all of a part counts as the part, so its material can be seen", () => {
  const solid = solidForTest("plate");
  const step = { kind: "step" as const, part: "plate", name: "plate" };
  expect(isAllOf(step, solid)).toBe(true);
  expect(isAllOf({ ...step, name: "other" }, solid)).toBe(false);
  expect(isAllOf({ ...step, part: "other" }, solid)).toBe(false);
  expect(isAllOf({ kind: "part", part: "plate", name: "" }, solid)).toBe(true);
});
