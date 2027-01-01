import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { onKeyDown } from "@/commands/shortcuts";
import { commandOf, runCommand } from "@/commands/commands";
import { useDeleting } from "@/deleting/state";
import type { Combine, EcadDocument, EcadFile, Step } from "@/format";
import { putMarker } from "@/hiding/marker";
import { useHiding } from "@/hiding/state";
import { nextProblem } from "@/list/actions";
import { findRow, isLit, namesForTest, rowForTest } from "@/list/rowForTest";
import { useList } from "@/list/state";
import { select, useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { currentDocument } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { isShown, showPanel, startingWindow, useWindow } from "@/state/window";
import { PartsList } from "@/window/PartsList";

import { filtered, type Filter, itemsOf } from "./rows";
import { StepsPanel } from "./StepsPanel";

const idOf = (name: string) => name.toLowerCase();
const sketch = (name: string, on = "XY"): Step => ({
  id: idOf(name),
  name,
  kind: "sketch",
  on,
  points: [],
  shapes: [],
  constraints: [],
  dimensions: [],
});
const extrude = (name: string, part: string, from: string): Step => ({
  id: idOf(name),
  name,
  kind: "extrude",
  part,
  operation: "new",
  sketch: idOf(from),
  extent: { kind: "distance", distance: 10 },
});
const combine = (name: string, part: string, other: string, more = {}): Combine => ({
  id: idOf(name),
  name,
  kind: "combine",
  part,
  operation: "join",
  others: [{ part: other }],
  ...more,
});
const home: EcadDocument = {
  id: "d",
  name: "D",
  parts: ["Base", "Peg", "Pin", "Lid"].map((name) => ({ id: idOf(name), name })),
  steps: [
    sketch("Outline"),
    extrude("Slab", "base", "Outline"),
    { id: "shelf", name: "Shelf", kind: "plane", place: { kind: "lean", on: "slab/top" } },
    sketch("Ring", "shelf/plane"),
    extrude("Rod", "peg", "Ring"),
    sketch("Dot"),
    extrude("Needle", "pin", "Dot"),
    combine("Inner", "peg", "pin"),
    combine("Outer", "base", "peg"),
    sketch("Cover"),
    extrude("Plate", "lid", "Cover"),
  ],
  joints: [],
};
const fileWith = (steps = home.steps): EcadFile => ({
  version: 2,
  variables: [],
  documents: [{ ...home, steps }],
});
const grouped = (names: Record<string, string>) =>
  home.steps.map((step) => {
    const group = names[step.id];
    return group ? { ...step, group } : step;
  });
const open = (steps?: Step[]) => act(() => openForTest(fileWith(steps)));
const all = home.steps.map(({ name }) => name);

beforeEach(() => {
  useHiding.setState(useHiding.getInitialState(), true);
  useDeleting.setState(useDeleting.getInitialState(), true);
  useList.setState(useList.getInitialState(), true);
  useSketch.setState(useSketch.getInitialState(), true);
  useWindow.setState(startingWindow(1400));
  openForTest(fileWith());
  useServer.setState({
    solids: { name: "test.ecad.json", revision: "1", parts: [], sketches: [], problems: [] },
  });
  select(null);
  render(
    <>
      <PartsList />
      <StepsPanel />
    </>,
  );
  window.addEventListener("keydown", onKeyDown);
});
afterEach(() => {
  window.removeEventListener("keydown", onKeyDown);
  cleanup();
  vi.restoreAllMocks();
});

const isGrey = (name: string) => tile(name).className.includes("opacity-50");
const namesOfGroups = () => currentDocument()?.steps.flatMap(({ group }) => group ?? []);
const tile = (name: string) => rowForTest("steps", name);
const row = (name: string) => rowForTest("outline", name);
const tiles = () => namesForTest("steps");
const chosen = () => useSelection.getState().selected.map(({ name, part }) => name || part);
const press = (key: string, more: KeyboardEventInit = {}) =>
  act(() => {
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }),
    );
  });
const start = (name: string) => {
  fireEvent.click(tile(name));
  tile(name).focus();
};
const show = (...wheres: string[]) => {
  const problems = wheres.map((where) => ({ where, message: "No size." }));
  act(() => useServer.setState({ solids: { ...useServer.getState().solids!, problems } }));
};

test("every step is there in the order of the file, with the part that it shapes", () => {
  expect(tiles()).toEqual(all);
  expect(tile("Slab").textContent).toBe("SlabBase");
  expect(tile("Needle").textContent).toBe("NeedlePin");
  expect(tile("Ring").textContent).toBe("Ring");
  expect(tile("Shelf").textContent).toBe("Shelf");
});

const parts = () => namesForTest("outline").filter((name) => /^(Base|Peg|Pin|Lid)$/.test(name));

test("a part that a combine used up is only in the steps, unless it is kept", () => {
  expect(parts()).toEqual(["Base", "Lid"]);
  open(
    home.steps.map((it) =>
      it.id === "outer" ? combine("Outer", "base", "peg", { keep: true }) : it,
    ),
  );
  expect(parts()).toEqual(["Base", "Peg", "Lid"]);
  // In a file by hand they can use each other, and then none of them is in another.
  open([...home.steps, combine("Back", "pin", "base")]);
  expect(parts()).toEqual(["Base", "Peg", "Pin", "Lid"]);
});

const names = (filter: Filter) =>
  filtered(fileWith(), home, filter).flatMap((item) => (item.kind === "group" ? [] : item.name));

test("the filter shows a kind, or a part with what it needs of others", () => {
  expect(names("all")).toEqual(all);
  expect(names("sketches")).toEqual(["Outline", "Ring", "Dot", "Cover"]);
  expect(names("construction")).toEqual(["Shelf"]);
  expect(names("part lid")).toEqual(["Cover", "Plate"]);
  // The peg is drawn on a plane on the base, and has the pin in it.
  expect(names("part peg")).toEqual([
    "Outline",
    "Slab",
    "Shelf",
    "Ring",
    "Rod",
    "Dot",
    "Needle",
    "Inner",
  ]);
  expect(names("part gone")).toEqual(all);
});

test("the filter is chosen above the steps, or from the menu of a part", () => {
  fireEvent.click(screen.getByRole("button", { name: "Steps that show: All steps" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Construction/ }));
  expect(tiles()).toEqual(["Shelf"]);
  act(() => useWindow.setState({ front: "history" }));
  fireEvent.contextMenu(row("Lid"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Show its steps" }));
  expect(tiles()).toEqual(["Cover", "Plate"]);
  expect(isShown("steps")).toBe(true);
  expect(screen.getByRole("button", { name: "Steps that show: Lid" })).toBeTruthy();
});

test("what is selected, renamed or deleted in one list is so in both", () => {
  fireEvent.click(tile("Ring"));
  expect(row("Ring").getAttribute("aria-current")).toBe("true");
  fireEvent.click(row("Shelf"));
  expect(tile("Shelf").getAttribute("aria-current")).toBe("true");
  tile("Shelf").focus();
  press("F2");
  // Only one of them has the field.
  const field = screen.getByRole("textbox", { name: "New name for Shelf" });
  fireEvent.change(field, { target: { value: "Ledge" } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(row("Ledge") && tile("Ledge")).toBeTruthy();
  fireEvent.click(tile("Plate"));
  press("Delete");
  act(() => useDeleting.getState().deletion && press("Enter"));
  expect(findRow("steps", "Plate")).toBeUndefined();
});

test("what is selected in one list is scrolled to in the other, and keeps the keyboard", () => {
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  row("Cover").focus();
  fireEvent.click(row("Cover"));
  expect(scroll.mock.contexts).toContain(tile("Cover").closest("[data-whole]"));
  expect(document.activeElement).toBe(row("Cover"));
  scroll.mockRestore();
});

test("a part that is selected lights up its steps, and a step its part", () => {
  fireEvent.click(row("Lid"));
  expect(isLit(tile("Plate"))).toBe(true);
  expect(isLit(tile("Slab"))).toBe(false);
  // The pin is in the peg, and that is in the base.
  fireEvent.click(tile("Needle"));
  expect(isLit(row("Base"))).toBe(true);
  expect(isLit(row("Lid"))).toBe(false);
});

test("at the bottom, left and right go through the steps, and up and down fold a group", () => {
  open(grouped({ ring: "Peg", rod: "Peg" }));
  start("Shelf");
  press("ArrowRight");
  expect(chosen()).toEqual(["ring", "rod"]);
  press("ArrowRight");
  expect(chosen()).toEqual(["ring"]);
  expect(document.activeElement).toBe(tile("Ring"));
  press("ArrowRight", { shiftKey: true });
  expect(chosen()).toEqual(["ring", "rod"]);
  press("ArrowUp");
  press("ArrowUp");
  expect(findRow("steps", "Ring")).toBeUndefined();
  expect(document.activeElement).toBe(tile("Peg"));
  press("ArrowRight");
  expect(chosen()).toEqual(["dot"]);
  press("ArrowLeft");
  press("ArrowDown");
  expect(tile("Ring")).toBeTruthy();
  press("End");
  expect(chosen()).toEqual(["plate"]);
  press("Home");
  expect(chosen()).toEqual(["outline"]);
});

test("steps of a group that aren't next to each other stay where they are", () => {
  open(grouped({ slab: "Deep", shelf: "Deep", rod: "Deep" }));
  const groups = itemsOf(currentDocument()!).filter(({ kind }) => kind === "group");
  expect(groups.map((it) => it.kind === "group" && it.steps.map(({ id }) => id))).toEqual([
    ["slab", "shelf"],
    ["rod"],
  ]);
  expect(tiles().slice(0, 7)).toEqual(["Outline", "Deep", "Slab", "Shelf", "Ring", "Deep", "Rod"]);
  // They fold on their own.
  fireEvent.click(screen.getAllByRole("button", { name: "Fold Deep" })[0]!);
  expect(tiles().slice(0, 5)).toEqual(["Outline", "Deep", "Ring", "Deep", "Rod"]);
});

test("others join the group of a step beside them, also in front of it", () => {
  open(grouped({ ring: "Peg", rod: "Peg" }));
  act(() => useList.setState({ folded: new Set(["group ring"]) }));
  fireEvent.click(tile("Shelf"));
  fireEvent.click(tile("Peg"), { shiftKey: true });
  press("g", { ctrlKey: true });
  expect(currentDocument()?.steps.filter(({ group }) => group === "Peg")).toHaveLength(3);
  // It goes by its first step, which is another one now, and is still folded.
  expect([...useList.getState().folded]).toEqual(["group ring", "group shelf"]);
  expect(tiles()).not.toContain("Shelf");
});

test("with the name of the group beside it, two groups become one", () => {
  open(grouped({ ring: "Peg", rod: "Peg", dot: "Pin", needle: "Pin" }));
  fireEvent.doubleClick(tile("Pin"));
  const field = screen.getByRole("textbox", { name: "New name for Pin" });
  fireEvent.change(field, { target: { value: "Peg" } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(tiles().filter((name) => name === "Peg")).toHaveLength(1);
  expect(useWindow.getState().notice).toBe(
    "There was a group Peg right beside it, so these are in it now.",
  );
});

test("a folded group stands out for what is in it, and counts its problems", () => {
  open(grouped({ ring: "Peg", rod: "Peg" }));
  act(() => useList.setState({ folded: new Set(["group ring"]) }));
  show("documents/d/steps/ring", "documents/d/steps/rod");
  expect(tile("Peg").textContent).toBe("2Peg2 steps");
  act(() => select({ kind: "step", part: "peg", name: "rod" }));
  expect(isLit(tile("Peg"))).toBe(true);
  act(() => nextProblem());
  expect(tile("Ring")).toBeTruthy();
});

test("a problem is on its step, and the part that it ended up in only has a mark", () => {
  show("documents/d/steps/needle");
  const region = tile("Needle").closest(String.raw`.group\/row`)!;
  expect(region.textContent).toContain("No size.");
  expect(row("Base").textContent).toBe("Base!, Needle needs a look. The Steps panel says why.");
  expect(row("Lid").textContent).toBe("Lid");
  // A part that isn't listed says it above the list.
  show("parts/pin");
  expect(screen.getByRole("region", { name: "Other problems" }).textContent).toBe("PinNo size.");
});

const eyes = (list: string) =>
  [...document.querySelectorAll(`[data-list=${list}] [aria-label]`)].flatMap(
    (each) => /^(?:Hide|Show) (.*)$/.exec(each.getAttribute("aria-label")!)?.[1] ?? [],
  );

test("steps have no eyes, and sketches and construction have theirs in the Outline", () => {
  expect(eyes("steps")).toEqual([]);
  expect(eyes("outline")).toEqual([
    "Origin",
    "Parts",
    "Base",
    "Lid",
    "Sketches",
    "Outline",
    "Ring",
    "Dot",
    "Cover",
    "Construction",
    "Shelf",
  ]);
});

test("the command opens the panel wherever it is, and folds it again", () => {
  const command = commandOf("steps");
  expect(isShown("steps")).toBe(true);
  act(() => runCommand(command));
  expect(isShown("steps")).toBe(false);
  act(() => showPanel("variables"));
  act(() => runCommand(command));
  expect(isShown("steps")).toBe(true);
});

test("a group stays whole when it is renamed or dissolved while the filter hides some of it", () => {
  open(grouped({ ring: "Peg", rod: "Peg" }));
  act(() => useList.setState({ filter: "sketches" }));
  fireEvent.click(tile("Peg"));
  act(() => runCommand(commandOf("rename")));
  const field = screen.getByLabelText("New name for Peg");
  fireEvent.change(field, { target: { value: "Foot" } });
  fireEvent.blur(field);
  expect(namesOfGroups()).toEqual(["Foot", "Foot"]);

  fireEvent.click(tile("Foot"));
  act(() => runCommand(commandOf("ungroup")));
  expect(namesOfGroups()).toEqual([]);
});

test("a step that the filter hides can be renamed, and then all steps show", () => {
  open();
  fireEvent.click(tile("Slab"));
  act(() => useList.setState({ filter: "sketches" }));
  act(() => runCommand(commandOf("rename")));
  expect(screen.getByLabelText("New name for Slab")).toBeDefined();
  expect(useList.getState().filter).toBe("all");
});

test("it goes to the end for a new last step, but not for one that comes back in the middle", () => {
  open();
  const box = tile("Slab").closest(".overflow-auto")!;
  Object.defineProperty(box, "scrollWidth", { value: 900, configurable: true });
  open(home.steps.filter(({ id }) => id !== "slab"));
  box.scrollLeft = 100;
  fireEvent.scroll(box);
  open(home.steps);
  expect(box.scrollLeft).toBe(100);
  open([...home.steps, sketch("Late")]);
  expect(box.scrollLeft).toBe(900);
});

test("selecting a part goes to its first step, unless one of them is in sight", () => {
  const scrolled: string[] = [];
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function scrollIntoView(
    this: Element,
  ) {
    if (this.matches("[data-list=steps] *")) scrolled.push(this.textContent ?? "");
  });
  const box = tile("Slab").closest(".overflow-auto")!;
  box.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
  const spot = (name: string, left: number) => {
    tile(name).closest("[data-whole]")!.getBoundingClientRect = () => new DOMRect(left, 0, 50, 50);
  };
  for (const name of tiles()) spot(name, 500);
  fireEvent.click(row("Lid"));
  expect(scrolled).toEqual([expect.stringContaining("Plate")]);

  act(() => select(null));
  spot("Plate", 20);
  fireEvent.click(row("Lid"));
  expect(scrolled).toHaveLength(1);
});

// The marker

const marker = () => screen.getByRole("slider", { name: "Steps that show" });
const at = () => Number(marker().getAttribute("aria-valuenow"));
const grey = () => tiles().filter(isGrey);
const nameOf = (each?: Element) => each?.querySelector(".truncate")?.textContent;
/** What is right before and right after it in the list. */
const around = () => {
  const list = [
    ...document.querySelectorAll('[data-list=steps] [data-row], [data-list=steps] [role="slider"]'),
  ];
  const place = list.indexOf(marker());
  return [nameOf(list[place - 1]), nameOf(list[place + 1])];
};
const pressAt = (key: string) => {
  act(() => marker().focus());
  press(key);
};
/** Each tile is 100 pixels wide, one after the other. */
const layOut = () =>
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const index = [...document.querySelectorAll("[data-list=steps] [data-whole]")].indexOf(this);
    return index < 0
      ? new DOMRect(-5000, -5000, 10_000, 10_000)
      : new DOMRect(index * 100, 0, 100, 100);
  });
const mouse = (kind: string, place: number) =>
  act(() => {
    const more = { bubbles: true, cancelable: true, clientX: place, pointerId: 1 };
    (kind === "pointerdown" ? marker() : window).dispatchEvent(new PointerEvent(kind, more));
  });

test("the keys move the marker, and all steps after it are grey", () => {
  expect([at(), grey()]).toEqual([all.length, []]);
  expect(marker().getAttribute("aria-valuetext")).toBe("At the end, all steps");
  pressAt("ArrowLeft");
  press("ArrowUp");
  expect(marker().getAttribute("aria-valuetext")).toBe("After Outer, 9 of 11 steps");
  expect(around()).toEqual(["Outer", "Cover"]);
  // Of all parts, and also what shapes none.
  expect(grey()).toEqual(["Cover", "Plate"]);
  expect(document.activeElement).toBe(marker());
  press("Home");
  expect(marker().getAttribute("aria-valuetext")).toBe("Before all steps, 0 of 11 steps");
  expect(grey()).toEqual(all);
  press("ArrowRight");
  press("ArrowDown");
  expect([at(), around()]).toEqual([2, ["Slab", "Shelf"]]);
  press("End");
  expect(useHiding.getState().markers.size).toBe(0);
  // The keys were for the marker, not for the steps.
  expect(chosen()).toEqual([]);
});

test("only the keys put a ring around it, as it would hide the shape", () => {
  layOut();
  const hasRing = () => !marker().classList.contains("outline-none");
  act(() => marker().focus());
  expect(hasRing()).toBe(true);
  mouse("pointerdown", 1100);
  mouse("pointermove", 420);
  mouse("pointerup", 420);
  expect([document.activeElement === marker(), hasRing()]).toEqual([true, false]);
  press("ArrowLeft");
  expect(hasRing()).toBe(true);
  // Someone who leaves it after the mouse can come back with the Tab key.
  mouse("pointerdown", 300);
  mouse("pointerup", 300);
  expect(hasRing()).toBe(false);
  act(() => marker().blur());
  act(() => marker().focus());
  expect(hasRing()).toBe(true);
});

test("the mouse drags it", () => {
  layOut();
  mouse("pointerdown", 1100);
  mouse("pointermove", 420);
  expect([at(), around()]).toEqual([4, ["Ring", "Rod"]]);
  mouse("pointermove", 180);
  expect(at()).toBe(2);
  mouse("pointerup", 180);
  // It was let go.
  mouse("pointermove", 900);
  expect(at()).toBe(2);
  // Escape puts it back, and nothing else.
  select({ kind: "part", part: "base", name: "" });
  mouse("pointerdown", 200);
  mouse("pointermove", 5000);
  expect(at()).toBe(all.length);
  press("Escape");
  expect(at()).toBe(2);
  expect(chosen()).toEqual(["base"]);
  mouse("pointermove", 900);
  expect(at()).toBe(2);
});

test("it goes into a group, and after one that is folded", () => {
  open(grouped({ dot: "Middle", needle: "Middle", inner: "Middle" }));
  act(() => useHiding.setState({ markers: new Map() }));
  pressAt("End");
  for (let turn = 0; turn < 4; turn++) press("ArrowLeft");
  expect([at(), around()]).toEqual([7, ["Needle", "Inner"]]);
  // It is another element in there, and keeps the keyboard.
  expect(document.activeElement).toBe(marker());
  expect(isGrey("Middle")).toBe(false);
  press("ArrowLeft");
  press("ArrowLeft");
  expect([at(), around()]).toEqual([5, ["Rod", "Middle"]]);
  expect(isGrey("Middle")).toBe(true);
  press("ArrowRight");
  act(() => screen.getByRole("button", { name: "Fold Middle" }).click());
  expect([at(), around()]).toEqual([6, ["Middle", "Outer"]]);
  expect(tile("Middle").textContent).toContain("1 of 3 steps");
  expect(isGrey("Middle")).toBe(false);
  // From here, it goes over the group as a whole.
  press("ArrowRight");
  expect(at()).toBe(8);
  press("ArrowLeft");
  expect(at()).toBe(5);
});

test("each place of it is somewhere else, also with a filter and a group", () => {
  open(grouped({ cover: "Top", plate: "Top" }));
  act(() => useList.setState({ filter: "sketches" }));
  act(() => useHiding.setState({ markers: new Map() }));
  const places = [around()];
  pressAt("ArrowLeft");
  while (at() > 0) {
    places.push(around());
    press("ArrowLeft");
  }
  // Before the first one, and after each of the four sketches.
  expect(new Set(places.map(String)).size).toBe(places.length);
  press("ArrowRight");
  expect(around()).toEqual(["Outline", "Ring"]);
});

test("with a filter, it goes right after the step that shows before it", () => {
  act(() => useList.setState({ filter: "sketches" }));
  pressAt("ArrowLeft");
  expect([at(), around()]).toEqual([6, ["Dot", "Cover"]]);
  act(() => useList.setState({ filter: "all" }));
  expect(around()).toEqual(["Dot", "Needle"]);
  // A place that the filter doesn't show is between those that it does.
  act(() => putMarker("plate"));
  act(() => useList.setState({ filter: "construction" }));
  expect(around()).toEqual(["Shelf", undefined]);
});

test("once it was gone from the list, it doesn't take the keyboard any more", () => {
  open(home.steps.filter(({ id }) => id !== "shelf"));
  pressAt("ArrowLeft");
  act(() => useList.setState({ filter: "construction" }));
  expect(screen.queryByRole("slider")).toBeNull();
  act(() => useList.setState({ filter: "all" }));
  expect(document.activeElement).not.toBe(marker());
});

test("the menu of a step puts it there, and back at the end", () => {
  fireEvent.contextMenu(tile("Ring"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Show up to here" }));
  expect(around()).toEqual(["Ring", "Rod"]);
  fireEvent.contextMenu(tile("Plate"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Show all steps" }));
  expect(at()).toBe(all.length);
});

test("an open tool works with all steps, so the marker waits", () => {
  act(() => putMarker("rod"));
  act(() => useSketch.setState({ isPicking: true }));
  expect([at(), isGrey("Plate")]).toEqual([all.length, false]);
  pressAt("ArrowLeft");
  expect(useWindow.getState().notice).toMatch(/works with all steps/);
  layOut();
  mouse("pointerdown", 1100);
  mouse("pointermove", 300);
  expect(at()).toBe(all.length);
  act(() => useSketch.setState({ isPicking: false }));
  expect(around()).toEqual(["Ring", "Rod"]);
});

test("a hidden part doesn't make its steps grey", () => {
  act(() => useHiding.setState({ hidden: new Set(["lid"]) }));
  expect(grey()).toEqual([]);
});
