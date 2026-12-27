import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { cancelExtrude, startExtrude } from "@/extrude/mode";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, Note } from "@/format";
import { select, useSelection } from "@/model/selection";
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
import {
  choosePanel,
  isShown,
  setPlace,
  showPanel,
  startingWindow,
  startVariable,
  useWindow,
} from "@/state/window";
import { lensOf } from "@/view/lens";
import { HOME } from "@/view/orbit";
import { useView } from "@/view/view";

import { editNote, finishNote, type } from "./mode";
import { useNotes } from "./state";

const user = userEvent.setup();
const [WIDTH, HEIGHT] = [800, 600];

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
const pickFrom = async (text: string, action: string) => {
  // Not `user.click`: without a layout, the divider between the panels takes it.
  act(() => screen.getByRole("button", { name: `Options for ${text}` }).focus());
  await user.keyboard("{Enter}");
  const item = await screen.findByRole("menuitem", { name: action });
  act(() => item.focus());
  await user.keyboard("{Enter}");
};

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
  await pickFrom("About a", "Delete");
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

test("clicking a pin shows what it says and lights up the face, and Esc lets go", async () => {
  open([note("a")]);
  const found = pin(/^Note 1: About a/)!;
  expect(screen.queryByText("About a", { selector: "span.absolute" })).toBeNull();
  fireEvent.click(found);
  expect(screen.getByText("About a", { selector: "span.absolute" })).toBeDefined();
  expect(useSelection.getState().selected).toEqual([
    { kind: "face", part: "plate", name: "plate/top" },
  ]);
  const { distance } = useView.getState().pose;
  fireEvent.wheel(found, { deltaY: -100, clientX: 400, clientY: 300 });
  expect(useView.getState().pose.distance).toBeLessThan(distance);
  await user.keyboard("{Escape}");
  expect(useNotes.getState().selected).toBeUndefined();
});

test("a note that goes away while it is open closes the panel, and new ids don't", async () => {
  open([note("a")]);
  fireEvent.doubleClick(pin(/About a/)!);
  await user.type(field(), "!");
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
  expect(said()).toBe("Finish the note first.");
  expect(field().value).toBe("Not saved yet");
  expect(currentDocument()?.steps).toEqual([]);
});

test("the pen doesn't leave a plane open behind it", () => {
  open();
  act(() => startPlacing("plane"));
  expect(commandOf("pen").whyNot?.()).toBe("Finish the plane first.");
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

test("a click on a pin brings Notes to the front, wherever that is", async () => {
  open([note("a")]);
  act(() => showPanel("history"));
  fireEvent.click(pin(/About a/)!);
  expect(isShown("notes")).toBe(true);
  expect(listed()[0]?.querySelector("[aria-current=true]")).not.toBeNull();

  // It doesn't unfold anything, but it is what shows after that.
  act(() => showPanel("history"));
  act(() => setPlace("bottom", false));
  fireEvent.click(pin(/About a/)!);
  expect(useWindow.getState()).toMatchObject({ open: { bottom: false }, front: "notes" });

  act(() => choosePanel("left", "notes"));
  fireEvent.click(pin(/About a/)!);
  expect(useWindow.getState()).toMatchObject({ shows: { left: "notes" }, front: "tools" });
});

test("the tab says that a note is lost, also while another one is in front", () => {
  open([note("a"), note("b")], ["b"]);
  expect(screen.getByRole("tab", { name: "Notes (2, 1 lost)" }).ariaSelected).toBe("false");
});
