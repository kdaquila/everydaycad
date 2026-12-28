import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { cancelExtrude, startExtrude } from "@/extrude/mode";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, Note } from "@/format";
import { hover, select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import type { NotePlace, Place, Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { changeIds, newFile, removeNote as withoutNote } from "@/state/edits";
import { currentDocument, openFile, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { usePlane } from "@/plane/state";
import { startPlacing } from "@/plane/mode";
import { isPickingAgain, startPickAgain } from "@/model/pickAgain";
import { changeNote as edited } from "@/state/edits";
import { isShown, showPanel, startingWindow, startVariable, useWindow } from "@/state/window";
import { lensOf } from "@/view/lens";
import { axes, HOME, turn } from "@/view/orbit";
import { useView } from "@/view/view";

import { editNote, finishNote, type } from "./mode";
import { isInside, placeCard } from "./placeCard";
import {
  ASIDE,
  type Flag,
  GLIDE,
  glide,
  type Stand,
  standAside,
  wayInView,
  wayOut,
} from "./standAside";
import { useNotes } from "./state";

const user = userEvent.setup();
const [WIDTH, HEIGHT] = [800, 600];

const CORNER = "plate/l1 & plate/l2 & plate/top";

const note = (id: string, more: Partial<Note> = {}): Note => ({
  id,
  text: `About ${id}`,
  spot: {
    part: "plate",
    kind: "face",
    on: "plate/top",
    measured_from: "plate/l1 & plate/l2 & plate/top",
    offset: [-5, 5, 0],
    facing: [0, 0, 1],
  },
  ...more,
});

function build(notes: NotePlace[] = [], problems: Problem[] = []) {
  const solid = solidForTest();
  solid.faces[0]!.plane = { at: [0, 0, 10], x: [1, 0, 0], y: [0, 1, 0] };
  useServer.setState({
    solids: {
      name: "test.ecad.json",
      revision: "",
      parts: [solid],
      sketches: [],
      notes,
      problems,
    },
  });
}

/** A cube in a file with these notes. Each is in the view, unless it is one of the lost. */
function open(notes: Note[] = [], lost: string[] = []) {
  const { documents, ...rest } = newFile("Document 1");
  const parts = [{ id: "plate", name: "Plate" }];
  const file: EcadFile = {
    ...rest,
    documents: [{ ...documents[0]!, parts, ...(notes.length && { notes }) }],
  };
  act(() => {
    openForTest(file);
    build(
      notes.filter(({ id }) => !lost.includes(id)).map(({ id }) => ({ id, at: [5, 5, 10] })),
      lost.map((id) => ({
        where: `documents/document-1/notes/${id}/spot`,
        message: "The face it was on is gone. Pin the note again.",
      })),
    );
  });
}

const view = () => screen.getByRole("region", { name: "3D view" });
const nextFrame = () => act(() => new Promise((done) => requestAnimationFrame(() => done(null))));

async function click(...at: Place) {
  const { x, y } = new Vector3(...at).project(lensOf(view()).camera);
  const mouse = { clientX: ((x + 1) / 2) * WIDTH, clientY: ((1 - y) / 2) * HEIGHT };
  fireEvent.pointerDown(view(), { ...mouse, button: 0, buttons: 1 });
  fireEvent.pointerUp(view(), { ...mouse, button: 0 });
  fireEvent.click(view(), mouse);
  if (document.activeElement instanceof HTMLElement && !useNotes.getState().draft)
    document.activeElement.blur();
  await nextFrame();
}

const notesNow = () => currentDocument()?.notes;
const said = () => useWindow.getState().notice;
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note" });
const listed = () => within(screen.getByRole("list")).getAllByRole("listitem");
const pin = (name: RegExp) =>
  within(screen.getByRole("region", { name: "Notes in the view" })).queryByRole("button", { name });
const agent = (text: string) =>
  act(() => useServer.setState({ file: edited(openFile()!, "document-1", "a", { text }) }));
const lookOf = (name: RegExp) => pin(name)!.parentElement!.className;
const press = (name: string | RegExp) => user.click(screen.getByRole("button", { name }));
const pinAt = (name: RegExp) => pin(name)!.parentElement!;
/** A click with the mouse, all the way from pressing it. */
function clickOn(element: HTMLElement) {
  // Without a layout, the dividers between the panels are at 0, 0 and would take it there.
  const mouse = { clientX: 400, clientY: 300 };
  fireEvent.pointerDown(element, { ...mouse, button: 0, buttons: 1 });
  if (fireEvent.mouseDown(element, mouse)) act(() => element.focus());
  fireEvent.pointerUp(element, mouse);
  fireEvent.mouseUp(element, mouse);
  fireEvent.click(element, { ...mouse, detail: 1 });
}
const inView = () => within(screen.getByRole("region", { name: "Notes in the view" }));
const card = () => inView().queryByRole("group", { name: /^Note/ });
const onCard = (name: string) => within(card()!).getByRole("button", { name });
const showList = () => act(() => showPanel("notes"));

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: WIDTH / HEIGHT });
  useNotes.setState(useNotes.getInitialState(), true);
  select(null);
  open();
  render(<App />);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.overView) return new DOMRect();
    return this.tagName === "SECTION" ? new DOMRect(0, 0, WIDTH, HEIGHT) : new DOMRect();
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("T puts a note right where a face was clicked, and Enter keeps it", async () => {
  await click(7, 4, 10);
  await user.keyboard("t");
  expect(document.activeElement).toBe(field());
  await user.keyboard("rounder here{Enter}");

  const [made] = notesNow() ?? [];
  expect(made).toMatchObject({
    id: "rounder-here",
    text: "rounder here",
    spot: { ...note("").spot, offset: [expect.closeTo(-3, 2), expect.closeTo(4, 2), 0] },
  });
  expect(made).not.toHaveProperty("by");
  // The engine hasn't built it yet, but it was clicked right there.
  expect(pin(/^Note 1: rounder here/)).not.toBeNull();
  act(() => build());
  expect(pin(/^Note 1/)).toBeNull();
  expect(isShown("notes")).toBe(true);
  expect(listed()).toHaveLength(1);
  act(() => void undo());
  expect(notesNow()).toBeUndefined();
});

test("without a click it asks for one, and another click moves it", async () => {
  runCommand(commandOf("note"));
  await nextFrame();
  await user.type(field(), "sharp{Enter}");
  expect(said()).toBe("Click a face, edge or corner.");
  expect(notesNow()).toBeUndefined();
  await click(5, 5, 10);
  await click(10, 0, 10);
  expect(document.activeElement).toBe(field());
  await user.keyboard("er{Enter}");
  expect(notesNow()).toEqual([
    {
      id: "sharper",
      text: "sharper",
      spot: { part: "plate", kind: "corner", on: "plate/l1 & plate/l2 & plate/top" },
    },
  ]);
});

test("a note on an edge is kept as how far along it is", async () => {
  await click(6, 0, 10);
  await user.keyboard("t");
  await user.keyboard("nick{Enter}");
  expect(notesNow()?.[0]?.spot).toEqual({
    part: "plate",
    kind: "edge",
    on: "plate/l1 & plate/top",
    measured_from: "plate/l1 & plate/l2 & plate/top",
    offset: [expect.closeTo(4, 1)],
  });
});

test("Shift+Enter starts a new line, Esc keeps what was typed, and Cancel doesn't", async () => {
  await click(5, 5, 10);
  await user.keyboard("t");
  await user.keyboard("one{Shift>}{Enter}{/Shift}two{Escape}");
  expect(notesNow()?.[0]?.text).toBe("one\ntwo");
  await click(5, 5, 10);
  await user.keyboard("t");
  await user.keyboard("three");
  await press("Cancel");
  expect(notesNow()).toHaveLength(1);
  await user.keyboard("t{Escape}");
  expect(useNotes.getState().draft).toBeUndefined();
});

test("a face that nothing tells apart from another is refused", async () => {
  act(() => {
    const { solids } = useServer.getState();
    solids!.parts[0]!.faces[0]!.name = "plate/top (1 of 2)";
  });
  runCommand(commandOf("note"));
  await click(5, 5, 10);
  expect(said()).toContain("Another face looks just like this one");
  expect(useNotes.getState().draft?.spot).toBeUndefined();
});

test("the list says who wrote a note and what it is on, and what is done goes last", async () => {
  open([note("a"), note("b", { by: "Claude" })]);
  act(() => showPanel("notes"));
  expect(listed()[1]?.textContent).toContain("Top of Plate, from Claude");
  await press("Done: About a");
  expect(notesNow()?.[0]).toEqual(note("a", { done: true }));
  expect(listed()[0]?.textContent).toContain("1About b");
  expect(pin(/About a/)).toBeNull();
  await press("Open again: About a");
  expect(notesNow()?.[0]).toEqual(note("a"));
});

test("changing the words leaves the rest of the note alone", async () => {
  open([note("a", { by: "Claude" })]);
  act(() => showPanel("notes"));
  fireEvent.doubleClick(pin(/About a/)!);
  // Not `user.type`, as that clicks behind the words first.
  await user.keyboard(" again{Enter}");
  expect(notesNow()).toEqual([note("a", { by: "Claude", text: "About a again" })]);
});

test("a deleted note can be brought back", async () => {
  open([note("a")]);
  act(() => showPanel("notes"));
  fireEvent.click(screen.getByRole("button", { name: "Delete: About a" }));
  expect(notesNow()).toBeUndefined();
  expect(said()).toBe("Deleted the note. Ctrl+Z brings it back.");
  act(() => void undo());
  expect(notesNow()).toEqual([note("a")]);
});

test("a note that lost its spot says so, has no pin, and can be pinned again", async () => {
  open([note("a"), note("b")], ["b"]);
  act(() => showPanel("notes"));
  expect(screen.getByRole("tab", { name: "Notes (2, 1 lost)" })).toBeDefined();
  expect(screen.getAllByText(/The face it was on is gone/)).toHaveLength(1);
  expect(pin(/About b/)).toBeNull();
  await press("Pin again: About b");
  expect(screen.getByRole("button", { name: "OK" }).ariaDisabled).toBe("true");
  await click(8, 5, 10);
  await user.keyboard("{Enter}");
  expect(notesNow()?.[1]).toMatchObject({ id: "b", text: "About b" });
  expect(notesNow()?.[1]?.spot.offset?.[0]).toBeCloseTo(-2, 1);
});

test("a pin behind the part is faint once the view is still", async () => {
  open([note("a")]);
  await act(() => new Promise((done) => setTimeout(done, 150)));
  expect(lookOf(/About a/)).not.toContain("opacity");
  act(() => build([{ id: "a", at: [5, 5, 8] }]));
  await vi.waitFor(() => expect(lookOf(/About a/)).toContain("opacity"));
});

test("clicking a pin opens the note but doesn't select what it is on, and Esc closes it", async () => {
  open([note("a")]);
  const found = pin(/^Note 1: About a/)!;
  expect(card()).toBeNull();
  clickOn(found);
  expect(card()?.textContent).toContain("About a");
  expect(useSelection.getState().selected).toEqual([]);
  const { distance } = useView.getState().pose;
  fireEvent.wheel(found, { deltaY: -100, clientX: 400, clientY: 300 });
  expect(useView.getState().pose.distance).toBeLessThan(distance);
  await user.keyboard("{Escape}");
  expect(card()).toBeNull();
});

test("a note that goes away while it is open closes the panel, and new ids don't", async () => {
  open([note("a")]);
  fireEvent.doubleClick(pin(/About a/)!);
  await user.keyboard("!");
  const ids = [{ where: ["documents", "document-1", "notes", "a"], id: "a-2" }];
  act(() => useServer.setState({ file: changeIds(openFile()!, ids), newIds: ids }));
  expect(field().value).toBe("About a!");
  expect(useNotes.getState().draft?.id).toBe("a-2");
  act(() => useServer.setState({ file: withoutNote(openFile()!, "document-1", "a-2") }));
  expect(useNotes.getState().draft).toBeUndefined();
});

test("a rebuild that takes away what was picked asks for another spot", async () => {
  await click(5, 5, 10);
  await user.keyboard("t");
  await user.keyboard("hm");
  act(() => {
    const solids = useServer.getState().solids!;
    const [part] = solids.parts;
    const faces = part!.faces.map((face) => ({ ...face, name: "x/y", names: ["x/y"] }));
    useServer.setState({ solids: { ...solids, parts: [{ ...part!, faces }] } });
  });
  await user.keyboard("{Enter}");
  expect(said()).toBe("Click a face, edge or corner.");
  expect(field().value).toBe("hm");
});

test("only one tool is open at a time", async () => {
  await click(5, 5, 10);
  await user.keyboard("t");
  expect(commandOf("sketch").whyNot?.()).toBe("Finish the note first.");
  expect(commandOf("plane").whyNot?.()).toBe("Finish the note first.");
  await user.keyboard("{Escape}");
  runCommand(commandOf("plane"));
  expect(commandOf("note").whyNot?.()).toBe("Finish the plane first.");
});

test("a note takes the mouse over from picking a lost face again", async () => {
  const where = "documents/document-1/steps/s/on";
  const choices = [{ kind: "face" as const, part: "plate", name: "plate/top" }];
  act(() => build([], [{ where, message: "gone", choices }]));
  act(() => startPickAgain(where));
  await user.keyboard("t");
  expect(isPickingAgain()).toBe(false);
  await click(7, 4, 10);
  expect(useNotes.getState().draft?.spot?.on).toBe("plate/top");
});

test.each(["pen", "rectangle", "circle"] as const)("the %s doesn't throw a note away", (tool) => {
  open([note("a")]);
  act(() => editNote("a"));
  act(() => type("Not saved yet"));
  act(() => runCommand(commandOf(tool)));
  expect(said()).toBe("Open a sketch first.");
  expect(field().value).toBe("Not saved yet");
  expect(currentDocument()?.steps).toEqual([]);
});

test("a new sketch doesn't leave a plane open behind it", () => {
  open();
  act(() => startPlacing("plane"));
  expect(commandOf("sketch").whyNot?.()).toBe("Finish the plane first.");
});

test("a note takes the place of a new variable that is still empty", () => {
  open();
  act(() => startVariable());
  act(() => runCommand(commandOf("note")));
  expect(useWindow.getState().draft).toBeUndefined();
  expect(field()).toBeDefined();
});

test("there are no pins in the way of the Extrude panel", () => {
  open([note("a")]);
  expect(pin(/About a/)).not.toBeNull();
  act(startExtrude);
  expect(pin(/About a/)).toBeNull();
  act(cancelExtrude);
  expect(pin(/About a/)).not.toBeNull();
});

test("there are no pins in the way of the plane tool", () => {
  open([note("a")]);
  act(() => startPlacing("plane"));
  expect(usePlane.getState().draft).toBeDefined();
  expect(pin(/About a/)).toBeNull();
});

test("the words can be changed before the engine is done, and when the spot is gone", async () => {
  open([note("a"), note("b")], ["b"]);
  act(() => build([]));
  act(() => editNote("a"));
  await user.type(field(), "!{Enter}");
  open([note("a"), note("b")], ["b"]);
  act(() => editNote("b"));
  expect(screen.getByText(/That spot is gone/)).toBeDefined();
  await user.type(field(), "!{Escape}");
  expect(notesNow()).toEqual([note("a"), note("b", { text: "About b!" })]);
  expect(useNotes.getState().draft).toBeUndefined();
});

test("a part that is missing for one rebuild doesn't lose the spot that was picked", async () => {
  await click(5, 5, 10);
  await user.keyboard("t");
  await user.keyboard("hm");
  const good = useServer.getState().solids!;
  act(() => useServer.setState({ solids: { ...good, parts: [] } }));
  await user.keyboard("{Enter}");
  expect(said()).toBe("Click a face, edge or corner.");
  act(() => useServer.setState({ solids: { ...good } }));
  await user.keyboard("{Enter}");
  expect(notesNow()?.[0]).toMatchObject({ text: "hm", spot: { on: "plate/top" } });
});

test("what an agent changes in an open note is taken over, unless you changed it too", async () => {
  open([note("a")]);
  act(() => editNote("a"));
  agent("3 mm, not 5");
  expect(field().value).toBe("3 mm, not 5");
  await user.type(field(), "!");
  agent("4 mm");
  expect(field().value).toBe("3 mm, not 5!");
  expect(screen.getByText(/It now says “4 mm”/)).toBeDefined();
  await user.keyboard("{Enter}");
  expect(notesNow()?.[0]?.text).toBe("3 mm, not 5!");
});

test("spaces around the words in a file aren't a change", () => {
  open([note("a", { text: "hello \n" })]);
  act(() => editNote("a"));
  act(() => finishNote());
  expect(notesNow()?.[0]?.text).toBe("hello \n");
});

test("pointing at a pin shows just the words, and they stay on the way to them", async () => {
  open([note("a", { by: "Claude" })]);
  fireEvent.pointerEnter(pinAt(/About a/));
  expect(card()).toBeNull();
  const words = inView().getByRole("button", { name: "Change the words" });
  fireEvent.pointerLeave(pinAt(/About a/));
  fireEvent.pointerEnter(pinAt(/About a/));
  await act(() => new Promise((done) => setTimeout(done, 300)));
  clickOn(words);
  await user.keyboard(" again{Enter}");
  expect(notesNow()).toEqual([note("a", { by: "Claude", text: "About a again" })]);
  fireEvent.pointerLeave(pinAt(/About a/));
  await act(() => new Promise((done) => setTimeout(done, 300)));
  // It was opened, so it doesn't go with the mouse. It still says who wrote it.
  expect(card()?.textContent).toContain("From Claude");
});

test("an open note can be marked done, opened again and deleted", () => {
  open([note("a"), note("b")]);
  clickOn(pin(/About a/)!);
  clickOn(onCard("Done"));
  expect(notesNow()?.[0]?.done).toBe(true);
  clickOn(onCard("Open again"));
  expect(notesNow()).toEqual([note("a"), note("b")]);
  clickOn(onCard("Delete"));
  expect(notesNow()).toEqual([note("b")]);
  expect(said()).toBe("Deleted the note. Ctrl+Z brings it back.");
  expect(card()).toBeNull();
});

test("a click anywhere else closes an open note, also on its own face", async () => {
  open([note("a")]);
  clickOn(pin(/About a/)!);
  await click(8, 8, 10);
  expect(card()).toBeNull();
  expect(useSelection.getState().selected).toHaveLength(1);
  clickOn(pin(/About a/)!);
  await click(500, 500, 0);
  expect(card()).toBeNull();
  clickOn(pin(/About a/)!);
  clickOn(screen.getByText("test", { selector: "span" }));
  expect(card()).toBeNull();
});

test("a click on a row opens the note at its pin, also one that is done", () => {
  open([note("a"), note("b", { done: true })]);
  showList();
  clickOn(within(listed()[1]!).getAllByRole("button")[0]!);
  expect(card()?.textContent).toContain("About b");
  clickOn(within(listed()[0]!).getAllByRole("button")[0]!);
  expect(card()?.textContent).toContain("About a");
});

test("a click elsewhere keeps what was typed at the pin, and doesn't move it", async () => {
  open([note("a")]);
  fireEvent.doubleClick(pin(/About a/)!);
  await user.keyboard("!");
  await click(8, 8, 10);
  expect(notesNow()).toEqual([note("a", { text: "About a!" })]);
  expect(useNotes.getState()).toMatchObject({ draft: undefined, selected: undefined });
  fireEvent.doubleClick(pin(/About a/)!);
  await user.keyboard("?");
  clickOn(screen.getByRole("button", { name: "Undo" }));
  // It was kept first, so that is what Undo takes back.
  expect(notesNow()).toEqual([note("a", { text: "About a!" })]);
});

test("a click on another pin keeps what was typed, and opens that one", async () => {
  open([note("a"), note("b")]);
  fireEvent.doubleClick(pin(/About a/)!);
  await user.keyboard("!");
  clickOn(pin(/About b/)!);
  expect(notesNow()?.[0]?.text).toBe("About a!");
  expect(card()?.textContent).toContain("About b");
});

test("a note without words can't be left, and Cancel brings them back", async () => {
  open([note("a")]);
  fireEvent.doubleClick(pin(/About a/)!);
  await user.clear(field());
  expect(inView().getByText("Type what to say.", { selector: "p" })).toBeDefined();
  await click(8, 8, 10);
  expect(field().value).toBe("");
  clickOn(screen.getByRole("button", { name: "Cancel" }));
  expect(notesNow()).toEqual([note("a")]);
  expect(card()?.textContent).toContain("About a");
});

test("turning the view goes on with the words", async () => {
  open([note("a")]);
  fireEvent.doubleClick(pin(/About a/)!);
  await user.keyboard("!");
  // Not prevented, it would take the keyboard away.
  expect(fireEvent.mouseDown(view())).toBe(false);
  fireEvent.pointerDown(view(), { clientX: 400, clientY: 300, button: 0, buttons: 1 });
  Element.prototype.setPointerCapture = () => {};
  fireEvent.pointerMove(view(), { clientX: 440, clientY: 300, buttons: 1 });
  fireEvent.pointerUp(view());
  fireEvent.click(view(), { clientX: 440, clientY: 300 });
  expect(useView.getState().pose).not.toEqual(HOME);
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe("About a!");
});

test("moving goes on in the panel with what was typed", async () => {
  open([note("a", { by: "Claude" })]);
  clickOn(pin(/About a/)!);
  clickOn(onCard("Change"));
  await user.keyboard("!");
  clickOn(screen.getByRole("button", { name: "Move" }));
  expect(screen.getByText("Click somewhere else to move it.")).toBeDefined();
  await click(8, 5, 10);
  await user.keyboard("{Enter}");
  expect(notesNow()?.[0]).toMatchObject({ text: "About a!", by: "Claude" });
  expect(notesNow()?.[0]?.spot.offset?.[0]).toBeCloseTo(-2, 1);
});

test("the keyboard opens, changes and closes a note, and stays at its pin", async () => {
  open([note("a")]);
  act(() => pin(/About a/)!.focus());
  await user.keyboard("{Enter}{Tab}");
  expect(document.activeElement).toBe(onCard("Change"));
  await user.keyboard("{Enter}!{Escape}");
  expect(notesNow()?.[0]?.text).toBe("About a!");
  expect(document.activeElement).toBe(pin(/About a/));
  await user.keyboard("{Escape}");
  expect(card()).toBeNull();
  expect(document.activeElement).toBe(pin(/About a/));
  expect(inView().queryByRole("button", { name: "Change the words" })).toBeNull();
});

test("an agent changing the words shows beside the pin too", async () => {
  open([note("a")]);
  fireEvent.doubleClick(pin(/About a/)!);
  await user.keyboard("!");
  agent("4 mm");
  expect(inView().getByText(/It now says “4 mm”/)).toBeDefined();
  // Only a clear choice replaces them.
  await click(8, 8, 10);
  expect(said()).toContain("Choose ✓ for your words");
  expect(notesNow()?.[0]?.text).toBe("4 mm");
  expect(field().value).toBe("About a!");
  act(() => field().focus());
  await user.keyboard("{Enter}");
  expect(notesNow()?.[0]?.text).toBe("About a!");
});

test("a spot that goes away while typing at its pin leaves the words in the panel", async () => {
  open([note("a")]);
  fireEvent.doubleClick(pin(/About a/)!);
  await user.keyboard("!");
  const where = "documents/document-1/notes/a/spot";
  act(() => build([], [{ where, message: "The face it was on is gone." }]));
  expect(screen.getByText(/That spot is gone/)).toBeDefined();
  await user.keyboard("?{Enter}");
  expect(notesNow()?.[0]?.text).toBe("About a!?");
});

test("the wheel scrolls a long note, and zooms the view everywhere else", () => {
  open([note("a")]);
  clickOn(pin(/About a/)!);
  const words = onCard("Change the words");
  const { distance } = useView.getState().pose;
  vi.spyOn(words.parentElement!, "scrollHeight", "get").mockReturnValue(500);
  expect(fireEvent.wheel(words, { deltaY: -100 })).toBe(true);
  expect(useView.getState().pose.distance).toBe(distance);
  fireEvent.wheel(onCard("Done"), { deltaY: -100 });
  expect(useView.getState().pose.distance).toBeLessThan(distance);
});

test("a card goes where there is room beside its pin", () => {
  const size = { width: 240, height: 100 };
  const room = { width: 800, height: 600 };
  expect(placeCard({ left: 100, top: 100 }, size, room)).toEqual({ left: 12, top: 12 });
  expect(placeCard({ left: 790, top: 590 }, size, room)).toEqual({ left: -252, top: -112 });
  // Past the edge of the view, or in one that is too small, it stays inside.
  expect(placeCard({ left: 900, top: -50 }, size, room)).toEqual({ left: -348, top: 58 });
  expect(placeCard({ left: 150, top: 50 }, size, { width: 300, height: 120 })).toEqual({
    left: -98,
    top: -38,
  });
  expect(isInside({ left: 900, top: 50 }, room)).toBe(false);
});

test("a corner with a note can be clicked, and the two are never selected together", async () => {
  open([note("a", { spot: { part: "plate", kind: "corner", on: CORNER } })]);
  act(() => build([{ id: "a", at: [10, 0, 10] }]));
  await click(10, 0, 10);
  expect(useSelection.getState().selected).toEqual([
    { kind: "corner", part: "plate", name: CORNER },
  ]);
  expect(card()).toBeNull();
  clickOn(pin(/About a/)!);
  expect(card()).not.toBeNull();
  expect(useSelection.getState().selected).toEqual([]);
  await click(10, 0, 10);
  expect(useSelection.getState().selected).toHaveLength(1);
  expect(card()).toBeNull();
});

test("saving puts the words in the file, and typing goes on", async () => {
  open([note("a")]);
  fireEvent.doubleClick(pin(/About a/)!);
  await user.keyboard("! {Control>}s{/Control}");
  expect(notesNow()?.[0]?.text).toBe("About a!");
  await user.keyboard("?");
  expect(field().value).toBe("About a! ?");
  expect(document.activeElement).toBe(field());
  await user.clear(field());
  await user.keyboard("{Control>}s{/Control}");
  expect(said()).toBe("Type what to say.");
  expect(notesNow()?.[0]?.text).toBe("About a!");
});

test("a press beside the field leaves the keyboard with the words", () => {
  open([note("a", { by: "Claude" })]);
  fireEvent.doubleClick(pin(/About a/)!);
  expect(fireEvent.mouseDown(inView().getByText("From Claude"))).toBe(false);
  expect(fireEvent.mouseDown(pin(/^Note 1/)!)).toBe(false);
  expect(fireEvent.mouseDown(field())).toBe(true);
});

test("after deleting with the keyboard, it is at the next pin", async () => {
  open([note("a"), note("b")]);
  act(() => pin(/About a/)!.focus());
  await user.keyboard("{Enter}");
  act(() => onCard("Delete").focus());
  await user.keyboard("{Enter}");
  expect(notesNow()).toEqual([note("b")]);
  expect(document.activeElement).toBe(pin(/About b/));
});

const VIEW = { width: 800, height: 600 };
/** A flag at a corner of the cube, or somewhere else on it. */
const flagAt = (id: string, at: Place, pose = HOME, spot = { left: 400, top: 300 }): Flag => ({
  id,
  at,
  spot,
  way: wayInView(wayOut(at, solidForTest()), axes(pose)),
});
const between = (a: Flag["spot"], b: Flag["spot"]) => Math.hypot(a.left - b.left, a.top - b.top);

test("a pin stands beside its spot, away from the part, and doesn't jump while it turns", () => {
  const spot = { left: 400, top: 300 };
  const right = standAside([flagAt("a", [10, 0, 10])], VIEW).get("a")!;
  expect(between(right, spot)).toBeCloseTo(ASIDE);
  // From the front, this corner is on the right, at the top.
  const front = { ...HOME, yaw: -Math.PI / 2, pitch: 0 };
  const pinned = standAside([flagAt("a", [10, 0, 10], front)], VIEW).get("a")!;
  expect(pinned.left).toBeGreaterThan(spot.left + 10);
  expect(pinned.top).toBeLessThan(spot.top - 10);

  // It changes sides here, as this is the middle of a side that comes to point straight at you.
  let stand: Stand | undefined;
  const moves: number[] = [];
  for (let pitch = -0.5; pitch < 0.5; pitch += 0.02) {
    const { left, top } = standAside([flagAt("a", [5, 0, 5], { ...front, pitch })], VIEW).get("a")!;
    const next = glide(stand, left - spot.left, top - spot.top);
    if (stand) moves.push(Math.hypot(next.x - stand.x, next.y - stand.y));
    stand = next;
  }
  expect(Math.max(...moves)).toBeCloseTo(GLIDE);

  const DEGREE = Math.PI / 180;
  let pose = HOME;
  let before = standAside([flagAt("a", [10, 0, 10], pose)], VIEW).get("a")!;
  for (let step = 0; step < 360; step++) {
    pose = turn(pose, DEGREE, 0);
    const now = standAside([flagAt("a", [10, 0, 10], pose)], VIEW).get("a")!;
    expect(between(now, before)).toBeLessThan(3);
    before = now;
  }
});

test("pins of notes on the same spot or close together stay apart", () => {
  const same = Array.from({ length: 8 }, (_, index) => flagAt(`${index}`, [10, 0, 10]));
  const near = flagAt("near", [10, 0, 9], HOME, { left: 403, top: 304 });
  const pins = [...standAside([...same, near], VIEW).values()];
  const gaps = pins.flatMap((a, index) => pins.slice(index + 1).map((b) => between(a, b)));
  // Wide enough for one with a single digit, however many there are.
  expect(Math.min(...gaps)).toBeGreaterThan(21);
  for (const each of pins) expect(between(each, near.spot)).toBeGreaterThan(17);
});

test.each([
  [2, 2],
  [798, 2],
  [2, 598],
  [798, 598],
  [400, 5],
  [795, 300],
])("a pin at %i, %i is in the view, and not on its spot", (left, top) => {
  const pinned = standAside([flagAt("a", [10, 0, 10], HOME, { left, top })], VIEW).get("a")!;
  expect(pinned.left).toBeGreaterThanOrEqual(14);
  expect(pinned.left).toBeLessThanOrEqual(786);
  expect(pinned.top).toBeGreaterThanOrEqual(14);
  expect(pinned.top).toBeLessThanOrEqual(586);
  expect(between(pinned, { left, top })).toBeGreaterThan(16);
});

/** The buttons over a narrow view, where they take three rows, and the view cube under them. */
const NARROW = { width: 320, height: 400 };
const BUTTONS = [
  { left: 60, right: 312, top: 8, bottom: 36 },
  { left: 140, right: 312, top: 44, bottom: 72 },
  { left: 160, right: 312, top: 80, bottom: 108 },
  { left: 180, right: 312, top: 116, bottom: 248 },
];
const isUnder = ({ left, top }: Flag["spot"]) =>
  BUTTONS.some(
    (it) =>
      left > it.left - 10 && left < it.right + 10 && top > it.top - 10 && top < it.bottom + 10,
  );

test("no pin is under the buttons over the view, or on its own spot", () => {
  for (let left = 0; left <= NARROW.width; left += 10) {
    for (let top = 0; top <= NARROW.height; top += 10) {
      const spot = { left, top };
      const pinned = standAside([flagAt("a", [10, 0, 10], HOME, spot)], NARROW, BUTTONS).get("a")!;
      expect(isUnder(pinned), `${left}, ${top}`).toBe(false);
      expect(between(pinned, spot), `${left}, ${top}`).toBeGreaterThan(16);
    }
  }
});

test("pins that push each other don't end up under the buttons", () => {
  const flags = Array.from({ length: 6 }, (_, index) =>
    flagAt(`${index}`, [10, 0, 10], HOME, { left: 150, top: 118 }),
  );
  const pins = [...standAside(flags, NARROW, BUTTONS).values()];
  expect(pins.filter(isUnder)).toEqual([]);
  const gaps = pins.flatMap((a, index) => pins.slice(index + 1).map((b) => between(a, b)));
  expect(Math.min(...gaps)).toBeGreaterThan(21);
});

test("a pin goes beside the buttons that are over it in the window", () => {
  open([note("a")]);
  const { x, y } = new Vector3(5, 5, 10).project(lensOf(view()).camera);
  const spot = { left: ((x + 1) / 2) * WIDTH, top: ((1 - y) / 2) * HEIGHT };
  const box = new DOMRect(spot.left - 100, 0, 200, spot.top);
  cleanup();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.overView) return this.closest("[role=toolbar]") ? box : new DOMRect();
    return this.tagName === "SECTION" ? new DOMRect(0, 0, WIDTH, HEIGHT) : new DOMRect();
  });
  render(<App />);
  expect(Number.parseFloat(pinAt(/About a/).style.top)).toBeGreaterThan(box.bottom + 10);
});

test("pins that are crowded together still leave every spot free", () => {
  const flags = Array.from({ length: 12 }, (_, index) =>
    flagAt(`${index}`, [10, 0, index / 2], HOME, {
      left: 400 + ((index * 37) % 80),
      top: 300 + ((index * 53) % 80),
    }),
  );
  const pins = standAside(flags, VIEW);
  for (const { id, spot } of flags) expect(between(pins.get(id)!, spot)).toBeGreaterThan(12);
});

test("Esc after Move goes back to the open note, also with the mouse on the part", async () => {
  open([note("a")]);
  clickOn(pin(/About a/)!);
  clickOn(onCard("Move"));
  act(() => hover({ kind: "face", part: "plate", name: "plate/top" }));
  await user.keyboard("{Escape}");
  expect(card()).not.toBeNull();
  expect(useSelection.getState().selected).toEqual([]);
});

test("a click on a pin leaves the panels alone, as the note opens right there", () => {
  open([note("a")]);
  act(() => showPanel("history"));
  clickOn(pin(/About a/)!);
  expect(card()).not.toBeNull();
  expect(isShown("history")).toBe(true);
  act(() => showPanel("notes"));
  expect(listed()[0]?.querySelector("[aria-current=true]")).not.toBeNull();
});

test("the tab says that a note is lost, also while another one is in front", () => {
  open([note("a"), note("b")], ["b"]);
  expect(screen.getByRole("tab", { name: "Notes (2, 1 lost)" }).ariaSelected).toBe("false");
});
