import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { searchCommands } from "@/commands/search";
import type { EcadFile, Fillet, Step } from "@/format";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { clickAsInChrome } from "@/pieces/clickForTest";
import type { Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { changeIds, changeVariable, withNewIds } from "@/state/edits";
import { openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { aimAt, useLit } from "./lit";
import { type Trouble, useLook } from "./look";
import { chooseEdge, editBlend } from "./mode";
import { isBlending, useBlend } from "./state";

const TOP = "plate/l1 & plate/top";
const BOTTOM = "plate/l1 & plate/bottom";

const base: EcadFile = {
  version: 2,
  variables: [{ name: "soft", value: 1 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "plate", name: "Plate" },
        { id: "lid", name: "Lid" },
      ],
      steps: [
        {
          id: "outline",
          name: "Outline",
          kind: "sketch",
          on: "XY",
          points: [{ id: "p1", at: [0, 0] }],
          shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
          constraints: [],
          dimensions: [],
        },
        {
          id: "plate",
          name: "Slab",
          kind: "extrude",
          part: "plate",
          operation: "new",
          sketch: "outline",
          extent: { kind: "distance", distance: 10 },
        },
      ],
      joints: [],
    },
  ],
};
const rim: Fillet = {
  id: "rim",
  name: "Rim",
  kind: "fillet",
  part: "plate",
  description: "Soft to hold",
  groups: [
    { edges: [TOP], radius: 1 },
    { edges: [BOTTOM], radius: "soft / 2" },
  ],
};
const withStep = (...steps: Step[]): EcadFile => ({
  ...base,
  documents: base.documents.map((each) => ({ ...each, steps: [...each.steps, ...steps] })),
});
const solidsWith = (problems: Problem[] = []): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [solidForTest("plate"), solidForTest("lid")],
  sketches: [],
  problems,
});

let looked: EcadFile[];
let answer: Solids | string | null;

const panel = (name = "Fillet / Chamfer") => screen.queryByRole("form", { name });
const draft = () => useBlend.getState().draft!;
const steps = () => openFile()!.documents[0]!.steps;
const last = () => steps().at(-1);
const notice = () => useWindow.getState().notice;
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const run = (id: Parameters<typeof commandOf>[0]) => act(() => runCommand(commandOf(id)));
const boxes = (name: string) =>
  screen.getAllByRole<HTMLInputElement>("textbox", { name: new RegExp(`^${name}`) });
const type = (name: string, value: string, at = 0) =>
  fireEvent.change(boxes(name)[at]!, { target: { value } });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const asked = () =>
  within(panel()!).queryAllByText("Click an edge to round it.", { selector: "p" });
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));
const edge = (name: string, part = "plate") => act(() => chooseEdge({ kind: "edge", part, name }));

function open(file: EcadFile, problems: Problem[] = []) {
  act(() => {
    openForTest(file);
    useServer.setState({ solids: solidsWith(problems) });
  });
}

const change = (file: EcadFile) => act(() => useServer.setState({ file }));

beforeEach(() => {
  useBlend.setState(useBlend.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  useWindow.setState(startingWindow(1366));
  looked = [];
  answer = solidsWith();
  openForTest(base);
  useServer.setState({
    solids: solidsWith(),
    showPreview: (file) => {
      looked.push(file);
      return Promise.resolve(answer);
    },
  });
  render(<App />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("F rounds the edges that are clicked, as soon as the view shows it", async () => {
  press("f");
  expect(panel()).not.toBeNull();
  expect(asked()).toHaveLength(1);
  expect(button("Click edges in the model")).toHaveProperty("ariaPressed", "true");
  expect(looked).toHaveLength(0);

  edge(TOP);
  type("Radius", "soft * 3");
  await settle();
  expect(last()).toMatchObject({ kind: "fillet" });
  expect(usePreview.getState().preview?.step).toBe("fillet-1");
  expect(screen.getByText("Top of Slab")).not.toBeNull();

  fireEvent.click(button("Close"));
  expect(last()).toEqual({
    id: "fillet-1",
    name: "Fillet 1",
    kind: "fillet",
    part: "plate",
    groups: [{ edges: [TOP], radius: "soft * 3" }],
  });
  expect(isBlending()).toBe(false);
  expect(useSelection.getState().selected).toEqual([
    { kind: "step", part: "plate", name: "fillet-1" },
  ]);
  act(() => void undo());
  expect(openFile()).toEqual(base);
});

const looking = () => screen.queryByText("This doesn't work so far. Looking for the reason…");

test("the next edge doesn't wait for the reason why the last one fails", async () => {
  const waiting: { failing?: () => void; reply: (solids: Solids) => void }[] = [];
  useServer.setState({
    showPreview: (file, _, failing) => {
      looked.push(file);
      return new Promise((reply) => waiting.push({ failing, reply }));
    },
  });
  press("f");
  edge(TOP);
  await settle();
  expect(looking()).toBeNull();
  act(() => waiting[0]!.failing!());
  expect(looking()?.closest("li")?.textContent).toContain("Top of Slab");
  expect(looked).toHaveLength(1);

  edge(BOTTOM);
  // That was about the other one.
  expect(looking()).toBeNull();
  await settle();
  expect(looked).toHaveLength(2);
  // News of the older one changes nothing any more, and one that is picked by then goes first.
  act(() => waiting[0]!.failing!());
  expect(looked).toHaveLength(2);
  edge(BOTTOM);
  await settle();
  expect(looked).toHaveLength(2);
  act(() => waiting[1]!.failing!());
  expect(looked).toHaveLength(3);
  // With the reason there, nothing is looked for any more.
  act(() => waiting[2]!.failing!());
  expect(looking()).not.toBeNull();
  await act(async () => waiting[2]!.reply(solidsWith()));
  expect(looking()).toBeNull();
});

test("while edges are picked quickly, one that takes a while is still shown", async () => {
  const replies: ((solids: Solids) => void)[] = [];
  useServer.setState({
    showPreview: (file) => {
      looked.push(file);
      return new Promise((reply) => replies.push(reply));
    },
  });
  press("f");
  edge(TOP);
  await act(() => new Promise((done) => setTimeout(done, 400)));
  edge(BOTTOM);
  await settle();
  expect(looked).toHaveLength(1);
  await act(async () => replies[0]!(solidsWith()));
  expect(usePreview.getState().preview?.file).toBe(looked[0]);
  expect(looked).toHaveLength(2);
});

test("a click on the number selects it, also after the view took the keyboard away", () => {
  run("fillet");
  edge(TOP);
  const field = boxes("Radius")[0]!;
  const chosen = () => field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0);
  expect(document.activeElement).toBe(field);
  expect(chosen()).toBe(field.value);
  // As a click in the view does. The field keeps its selection.
  act(() => field.blur());
  edge(BOTTOM);
  clickAsInChrome(field);
  expect(chosen()).toBe(field.value);
  // The next one places the cursor.
  clickAsInChrome(field);
  expect(chosen()).toBe("");
});

test("the panel says what is missing, and Enter leaves it open", () => {
  press("f");
  expect(asked()).toHaveLength(1);
  press("Enter");
  expect(isBlending()).toBe(true);
  expect(notice()).toBe("Click an edge to round it.");
  edge(TOP);
  expect(isBlending()).toBe(true);
  expect(asked()).toHaveLength(0);
});

test("one tool does both, and is found by either name", () => {
  for (const typed of ["fillet", "chamfer"])
    expect(searchCommands(typed)[0]).toMatchObject({ id: "fillet", name: "Fillet / Chamfer" });
});

test("a chamfer starts with the edges that are selected", async () => {
  act(() => select({ kind: "edge", part: "plate", name: TOP }));
  run("fillet");
  fireEvent.click(button("Chamfer"));
  type("Distance", "1.5");
  press("Enter");
  expect(last()).toMatchObject({
    kind: "chamfer",
    name: "Chamfer 1",
    groups: [{ edges: [TOP], distance: 1.5 }],
  });
});

test("switching keeps the edges and their sizes, and the next one is a fillet again", () => {
  press("f");
  edge(TOP);
  type("Radius", "soft * 3");
  fireEvent.click(button("+ Another size"));
  edge(BOTTOM);
  fireEvent.click(button("Chamfer"));
  expect(button("Chamfer")).toHaveProperty("ariaPressed", "true");
  expect(boxes("Distance").map(({ value }) => value)).toEqual(["soft * 3", "soft * 3"]);
  press("Enter");
  expect(last()).toEqual({
    id: "chamfer-1",
    name: "Chamfer 1",
    kind: "chamfer",
    part: "plate",
    groups: [
      { edges: [TOP], distance: "soft * 3" },
      { edges: [BOTTOM], distance: "soft * 3" },
    ],
  });
  press("f");
  expect(button("Fillet")).toHaveProperty("ariaPressed", "true");
});

test("an old one opens on its own kind, and stays that", () => {
  const { groups, ...others } = rim;
  const [{ edges }] = groups;
  const bevel: Step = { ...others, kind: "chamfer", groups: [{ edges, distance: 1 }] };
  for (const [step, own, other] of [
    [rim, "Fillet", "Chamfer"],
    [bevel, "Chamfer", "Fillet"],
  ] as const) {
    const file = withStep(step);
    open(file);
    act(() => editBlend("rim"));
    expect(button(own)).toHaveProperty("ariaPressed", "true");
    expect(button(other)).toHaveProperty("ariaDisabled", "true");
    expect(panel("Rim")?.textContent).toContain("Only a new one can be switched.");
    fireEvent.click(button(other));
    expect(notice()).toContain("Only a new one can be switched.");
    expect(draft()).toMatchObject({ kind: step.kind, isTouched: false });
    press("Escape");
    expect(openFile()).toBe(file);
  }
});

test("what was said about rounding goes away with the switch", () => {
  press("f");
  act(() => chooseEdge({ kind: "face", part: "plate", name: "plate/top" }));
  expect(notice()).toBe("Click an edge to round it.");
  fireEvent.click(button("Chamfer"));
  expect(notice()).toBe("");
  expect(panel()?.textContent).not.toContain("Only a new one");
});

test("clicking an edge again leaves it out, also by an older name", () => {
  run("fillet");
  edge(TOP);
  edge("plate/top & plate/l1");
  expect(draft().groups).toEqual([{ edges: [], size: "2" }]);
  edge(BOTTOM);
  // It has only words, not what scripts call it.
  const row = button("Remove Bottom of Slab").parentElement!;
  expect(row.textContent).toBe("Bottom of Slab✕");
  fireEvent.click(button("Remove Bottom of Slab"));
  expect(draft().groups).toEqual([{ edges: [], size: "2" }]);
});

test("several sizes, each with its own edges", () => {
  run("fillet");
  edge(TOP);
  fireEvent.click(button("+ Another size"));
  expect(boxes("Radius")).toHaveLength(2);
  edge(BOTTOM);
  type("Radius", "3", 1);
  expect(draft().groups).toEqual([
    { edges: [TOP], size: "2" },
    { edges: [BOTTOM], size: "3" },
  ]);
  edge(TOP); // Goes over to the size that is being picked for.
  press("Enter");
  expect(last()).toMatchObject({ groups: [{ edges: [BOTTOM, TOP], radius: 3 }] });
});

test("only edges of one part, that a name can tell apart", () => {
  run("fillet");
  act(() => chooseEdge({ kind: "face", part: "plate", name: "plate/top" }));
  expect(notice()).toBe("Click an edge to round it.");
  edge("plate/l1 & plate/top (1 of 2)");
  expect(notice()).toContain("looks just like this");
  edge(TOP);
  edge("lid/l1 & lid/top", "lid");
  expect(notice()).toBe("That is an edge of another part. This fillet is for Plate.");
  expect(draft().groups[0]!.edges).toEqual([TOP]);
});

test("Esc and the X keep what was done, and one without edges was never made", () => {
  run("fillet");
  press("Escape");
  expect(isBlending()).toBe(false);
  run("fillet");
  edge(TOP);
  press("Escape");
  expect(last()?.kind).toBe("fillet");
  run("fillet");
  edge(BOTTOM);
  fireEvent.click(button("Close"));
  expect(steps()).toHaveLength(4);
});

test("the mouse can go right from the view onto a row, and that lights up", () => {
  run("fillet");
  edge(TOP);
  edge("plate/l2 & plate/top");
  const view = screen.getByRole("region", { name: "3D view" });
  fireEvent.click(group());
  const first = button("Remove Top of Slab, Edge 1");
  // A browser sends these two, in this order.
  fireEvent(view, new PointerEvent("pointerout", { bubbles: true, relatedTarget: first }));
  fireEvent(view, new PointerEvent("pointerleave", { relatedTarget: first }));
  expect(useSelection.getState().hovered).toMatchObject({ kind: "edge", name: TOP });
});

/** Another edge between the same two things, so it has the same words as `TOP`. */
const TOP_TOO = "plate/l2 & plate/top";
const group = () => button(/^Top of Slab\s?, 2 edges$/);
const isOpen = () => group().getAttribute("aria-expanded") === "true";
const isMarked = (row: Element) => row.className.includes("outline-hovered");

test("the size comes first, also with several", () => {
  run("fillet");
  edge(TOP);
  fireEvent.click(button("+ Another size"));
  edge(BOTTOM);
  for (const size of screen.getAllByRole("group", { name: /^Size/ })) {
    const list = within(size).getByRole("list", { name: "Edges" });
    const field = within(size).getByRole("textbox", { name: /^Radius/ });
    expect(field.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  }
});

test("edges with the same words are one row, which unfolds with the keyboard", async () => {
  const user = userEvent.setup();
  run("fillet");
  edge(TOP);
  edge(BOTTOM);
  expect(screen.queryByRole("button", { expanded: false, name: /Slab/ })).toBeNull();
  edge(TOP_TOO);
  expect(within(panel()!).getAllByRole("listitem")).toHaveLength(2);
  expect(isOpen()).toBe(false);
  expect(group().textContent).toContain("Top of Slab ×2");

  act(() => group().focus());
  expect(useLit.getState().inPanel).toEqual([TOP, TOP_TOO]);
  await user.keyboard("{Enter}");
  expect(isBlending()).toBe(true);
  expect(isOpen()).toBe(true);
  // Past the button that removes all of them.
  await user.tab();
  await user.tab();
  expect(useLit.getState().inPanel).toEqual([]);
  expect(document.activeElement).toBe(button("Remove Top of Slab, Edge 1"));
  expect(useSelection.getState().hovered?.name).toBe(TOP);
  await user.keyboard("{Enter}");
  // What is left has the words for itself.
  expect(draft().groups[0]!.edges).toEqual([BOTTOM, TOP_TOO]);
  expect(button("Remove Top of Slab").parentElement!.textContent).toBe("Top of Slab✕");
});

test("a group can be removed as a whole, and only from its own size", () => {
  run("fillet");
  for (const name of [TOP, BOTTOM, TOP_TOO]) edge(name);
  fireEvent.pointerEnter(group().parentElement!);
  // A click leaves the keyboard with the view, and the mouse is still on the row.
  act(() => group().focus());
  act(() => group().blur());
  expect(useLit.getState().inPanel).toEqual([TOP, TOP_TOO]);
  fireEvent.click(button("Remove all 2: Top of Slab"));
  expect(draft().groups).toEqual([{ edges: [BOTTOM], size: "2" }]);
  expect(useLit.getState().inPanel).toEqual([]);
});

test("what a group lit up goes out along with its row", () => {
  run("fillet");
  for (const name of [TOP, TOP_TOO]) edge(name);
  fireEvent.pointerEnter(group().parentElement!);
  expect(useLit.getState().inPanel).toEqual([TOP, TOP_TOO]);
  // The mouse doesn't leave a row that is gone.
  edge(TOP_TOO);
  expect(useLit.getState().inPanel).toEqual([]);
});

test("the group with the keyboard stays lit when the mouse passes by", () => {
  run("fillet");
  const others = [BOTTOM, "plate/l2 & plate/bottom"];
  for (const name of [TOP, TOP_TOO, ...others]) edge(name);
  act(() => group().focus());
  const own = group().parentElement!;
  const other = button(/^Bottom of Slab\s?, 2 edges$/).parentElement!;
  for (const [row, lit] of [
    [own, [TOP, TOP_TOO]],
    [other, others],
  ] as const) {
    fireEvent.pointerEnter(row);
    expect(useLit.getState().inPanel).toEqual(lit);
    fireEvent.pointerLeave(row);
    expect(useLit.getState().inPanel).toEqual([TOP, TOP_TOO]);
  }
  act(() => group().blur());
  expect(useLit.getState().inPanel).toEqual([]);
});

/** As if the engine had said this about what the panel has now. */
const show = (troubles: Trouble[]) =>
  act(() => {
    const { wanted } = useLook.getState();
    useLook.setState({ look: { file: wanted!.file, troubles, breaks: [] } });
  });

test("a group unfolds by itself for a message, and can be folded again", async () => {
  run("fillet");
  const where = "documents/d/steps/fillet-1/groups/item 1/edges/item 2";
  edge(TOP);
  answer = solidsWith([{ where, message: "Smooth already" }]);
  edge(TOP_TOO);
  expect(isOpen()).toBe(false);
  await settle();
  expect(isOpen()).toBe(true);
  expect(screen.getByText("Smooth already").closest("li")?.textContent).toContain("Edge 2");
  fireEvent.click(group());
  expect(isOpen()).toBe(false);
  expect(group().parentElement!.className).toContain("bg-error");
  const [trouble] = useLook.getState().look!.troubles;
  show([]);
  expect(isOpen()).toBe(false);
  expect(group().parentElement!.className).not.toContain("bg-error");
  show([trouble!]);
  expect(isOpen()).toBe(true);
  // Or it would jump with every key that is typed.
  show([]);
  expect(isOpen()).toBe(true);
});

test("a group unfolds for a lost edge and while the reason is looked for", async () => {
  const lost: Fillet = { ...rim, groups: [{ edges: [TOP, TOP_TOO], radius: 1 }] };
  const problems: Problem[] = [
    {
      where: "documents/d/steps/rim/groups/item 1/edges/item 2",
      message: `There is no edge "${TOP_TOO}" at this point.`,
      choices: [{ kind: "edge", part: "plate", name: BOTTOM }],
    },
  ];
  open(withStep(lost), problems);
  act(() => editBlend("rim"));
  expect(isOpen()).toBe(true);
  press("Escape");

  open(base);
  let failing: (() => void) | undefined;
  useServer.setState({
    showPreview: (_, __, fails) => {
      failing = fails;
      return new Promise(() => {});
    },
  });
  run("fillet");
  edge(TOP);
  edge(TOP_TOO);
  await settle();
  expect(isOpen()).toBe(false);
  act(() => failing!()); // That was about the first one alone.
  act(() => failing!());
  expect(isOpen()).toBe(true);
  expect(looking()?.closest("li")?.textContent).toContain("Edge 2");
});

test("the mouse on a picked edge in the view lights up its row, or its group", () => {
  run("fillet");
  for (const name of [TOP, BOTTOM, TOP_TOO]) edge(name);
  const row = button("Remove Bottom of Slab").parentElement!;
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  // The view has another name for it.
  act(() => aimAt("plate/bottom & plate/l1"));
  expect(isMarked(row)).toBe(true);
  expect(scroll.mock.contexts).toEqual([row.closest("li")]);
  act(() => aimAt(TOP_TOO));
  expect([isMarked(row), isMarked(group().parentElement!)]).toEqual([false, true]);
  expect(scroll.mock.contexts.at(-1)).toBe(group().parentElement);
  fireEvent.click(group());
  expect(isMarked(group().parentElement!)).toBe(false);
  expect(isMarked(button("Remove Top of Slab, Edge 2").parentElement!)).toBe(true);
  expect(isMarked(button("Remove Top of Slab, Edge 1").parentElement!)).toBe(false);
  act(() => aimAt(undefined));
  expect(isMarked(button("Remove Top of Slab, Edge 2").parentElement!)).toBe(false);
  scroll.mockRestore();
});

test("what a message lit up goes out along with the message", async () => {
  const where = "documents/d/steps/fillet-1/groups/item 1/radius";
  run("fillet");
  answer = solidsWith([{ where, message: `"${TOP}" can't be rounded by 90 mm.` }]);
  type("Radius", "90");
  edge(TOP);
  await settle();
  fireEvent.pointerEnter(screen.getByText("Top of Slab", { selector: "p span" }));
  expect(useSelection.getState().hovered?.name).toBe(TOP);
  type("Radius", "3");
  await settle();
  expect(screen.queryByText("Top of Slab", { selector: "p span" })).toBeNull();
  expect(useSelection.getState().hovered).toBeNull();
});

test("a size that can't be is said under its edge, and turns the field red", async () => {
  const where = "documents/d/steps/fillet-1/groups/item 1/radius";
  const about = "documents/d/steps/fillet-1/groups/item 1/edges/item 2";
  const message = `"${TOP}" can't be rounded by 90 mm. It works up to about 9.9 mm.`;
  run("fillet");
  type("Radius", "0");
  expect(screen.getByText("It has to be more than 0.")).not.toBeNull();
  answer = solidsWith([{ where, message, about }]);
  type("Radius", "90");
  edge(BOTTOM);
  edge(TOP);
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  await settle();
  const scrolledTo = [...scroll.mock.contexts];
  scroll.mockRestore();
  const field = boxes("Radius")[0]!;
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(field.getAttribute("aria-describedby")).toBeNull();
  const [, row] = within(panel()!).getAllByRole("listitem");
  expect(scrolledTo).toEqual([row]);
  const said = row!.querySelector("p")!;
  expect(said.textContent).toBe(message.replace(TOP, "Top of Slab"));
  // Pointing at a name in it lights that up in the view.
  const name = within(said).getByText("Top of Slab");
  fireEvent.pointerEnter(name);
  expect(useSelection.getState().hovered).toMatchObject({
    kind: "edge",
    name: "plate/l1 & plate/top",
  });
  fireEvent.pointerLeave(name);
  expect(useSelection.getState().hovered).toBeNull();
  press("Enter");
  expect(isBlending()).toBe(true);
  expect(notice()).toBe(message);
  expect(openFile()).toBe(base);
});

test("a problem goes to the right size when an empty one is before it", async () => {
  answer = solidsWith([
    { where: "documents/d/steps/fillet-1/groups/item 1/edges/item 1", message: "Smooth already" },
  ]);
  run("fillet");
  edge(TOP);
  fireEvent.click(button("+ Another size"));
  edge(BOTTOM);
  fireEvent.click(button("Remove Top of Slab"));
  await settle();
  const [, second] = screen.getAllByRole("group", { name: /^Size/ });
  expect(second?.textContent).toContain("Smooth already");
});

test("changing one picks from what was there before it", async () => {
  open(withStep(rim));
  act(() => editBlend("rim"));
  await settle();
  await settle();
  expect(panel("Rim")).not.toBeNull();
  // First the solids from before, and then what the panel says.
  expect(looked[0]!.documents[0]!.steps.map(({ id }) => id)).toEqual(["outline", "plate"]);
  expect(usePreview.getState().preview?.step).toBe("rim");
  edge(BOTTOM);
  type("Radius", "4");
  press("Enter");
  expect(last()).toEqual({ ...rim, groups: [{ edges: [TOP, BOTTOM], radius: 4 }] });
});

test("a corner that isn't smooth has a quiet note in the panel", async () => {
  const message = "There is a crease where this meets other edges.";
  open(withStep(rim));
  act(() => editBlend("rim"));
  await settle();
  expect(panel("Rim")?.textContent).not.toContain(message);
  const notes = [{ where: "documents/d/steps/rim", message }];
  act(() => useServer.setState({ solids: { ...solidsWith(), notes } }));
  expect(panel("Rim")?.textContent).toContain(message);
  // It is about that step only.
  const others = [{ where: "documents/d/steps/plate", message }];
  act(() => useServer.setState({ solids: { ...solidsWith(), notes: others } }));
  expect(panel("Rim")?.textContent).not.toContain(message);
});

test("nothing changes when nothing was changed", async () => {
  open(withStep(rim));
  const before = openFile();
  act(() => editBlend("rim"));
  await settle();
  press("Escape");
  expect(openFile()).toBe(before);
  act(() => editBlend("rim"));
  fireEvent.click(button("Close"));
  expect(openFile()).toEqual(before);
});

test("a lost edge is flagged, and can be picked again from the list or the view", async () => {
  const lost: Fillet = { ...rim, groups: [{ edges: [TOP, "plate/p9"], radius: 1 }] };
  const problems: Problem[] = [
    {
      where: "documents/d/steps/rim/groups/item 1/edges/item 2",
      message: 'There is no edge "plate/p9" at this point.',
      choices: [{ kind: "edge", part: "plate", name: BOTTOM }],
    },
  ];
  answer = solidsWith(problems);
  open(withStep(lost), problems);
  act(() => editBlend("rim"));
  expect(draft().replacing).toEqual({ group: 0, edge: 1 });
  await settle();
  await settle();
  expect(panel("Rim")?.textContent).toContain(
    'The edge "Corner of Slab" isn\'t there at this point.',
  );
  answer = solidsWith();
  const list = screen.getByRole("group", { name: "Edges to pick from" });
  fireEvent.click(list.querySelector("button")!);
  await settle();
  expect(draft().groups[0]!.edges).toEqual([TOP, BOTTOM]);
  press("Enter");
  expect(last()).toMatchObject({ groups: [{ edges: [TOP, BOTTOM], radius: 1 }] });
});

test("it follows a renamed variable, new ids and changes by others", () => {
  open(withStep(rim));
  act(() => editBlend("rim"));
  change(changeVariable(openFile()!, openFile()!.variables[0]!, { name: "round_by" }));
  expect(draft().groups[1]!.size).toBe("round_by / 2");

  const ids = [{ where: ["documents", "d", "steps", "plate"], id: "slab" }];
  act(() => useServer.setState({ file: changeIds(openFile()!, ids), newIds: ids }));
  expect(draft().groups[0]!.edges).toEqual(["slab/l1 & slab/top"]);

  // What a corner or a side is named after goes from old to new, as the engine does it.
  const shape = { where: ["documents", "d", "steps", "outline", "shapes", "l4"], id: "l10" };
  const name = "rim/corner(plate/l3+plate/l4+plate/top) & rim/side(plate/l4+plate/top)";
  const file = withStep(rim);
  expect(withNewIds({ on: name }, file.documents[0]!, [shape])).toEqual({
    on: "rim/corner(plate/l10+plate/l3+plate/top) & rim/side(plate/l10+plate/top)",
  });
  const onWidth = { on: "rim/side(plate/l4+plate/ledge(w1))" };
  expect(withNewIds(onWidth, file.documents[0]!, [shape])).toEqual({
    on: "rim/side(plate/l10+plate/ledge(w1))",
  });
  const turned = { on: "rim/side(plate/ledge(w1)+plate/l4)" };
  const last9 = { ...shape, id: "o9" };
  expect(withNewIds(turned, file.documents[0]!, [last9]).on).toBe(
    "rim/side(plate/ledge(w1)+plate/o9)",
  );

  const [document] = openFile()!.documents;
  const theirs = document!.steps.map((step) =>
    step.kind === "fillet" ? { ...step, groups: [rim.groups[0]] satisfies Fillet["groups"] } : step,
  );
  change({ ...openFile()!, documents: [{ ...document!, steps: theirs }] });
  expect(draft().groups).toEqual([{ edges: [TOP], size: "1" }]);
  change({ ...openFile()!, documents: [{ ...document!, steps: theirs.slice(0, 2) }] });
  expect(isBlending()).toBe(false);
});
