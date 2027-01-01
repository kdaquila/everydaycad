import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { EcadFile, Variable } from "@/format";
import type { Author, PastVersion } from "@/server/messages";
import { type Notice, type OutsideNews, useServer } from "@/server/store";
import { select } from "@/model/selection";
import { newFile } from "@/state/edits";
import {
  canUndo,
  currentDocument,
  deleteVariable,
  newDocument,
  openFile,
  undo,
} from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { say, setPlace, showPanel, startingWindow, startRename, useWindow } from "@/state/window";
import { startVariable, type, useNewVariable } from "@/variables/newVariable";
import { HOME } from "@/view/orbit";
import { isOrthographic, useView } from "@/view/view";

import { App } from "./App";

beforeEach(() => {
  openForTest();
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false });
  render(<App />);
});
afterEach(cleanup);

const user = userEvent.setup({ delay: null });
const documents = () => openFile()?.documents ?? [];
const variables = () => openFile()?.variables.map(({ name, value }) => `${name} = ${value}`);
const openVariables = (...list: Variable[]) =>
  openForTest({ ...newFile("Document 1"), variables: list });

test("the top bar and the browser tab show the same logo", () => {
  const page = new DOMParser().parseFromString(readFileSync("index.html", "utf8"), "text/html");
  const icon = page.querySelector("link[rel=icon]")?.getAttribute("href");

  expect(icon).toBe("/src/logo.svg");
  expect(document.querySelector("header img")?.getAttribute("src")).toBe(`${icon}?no-inline`);
});

const panels = () => screen.getAllByRole("region").map((it) => it.ariaLabel);

test("selecting something in the 3D view opens no panel", () => {
  const file = newFile("D");
  const parts = [{ id: "arm", name: "Arm", material: "plain" }];
  act(() => openForTest({ ...file, documents: file.documents.map((it) => ({ ...it, parts })) }));
  const before = panels();
  for (const kind of ["part", "face", "edge", "corner"] as const) {
    act(() => select({ kind, part: "arm", name: kind === "part" ? "" : "one" }));
    expect(panels()).toEqual(before);
  }
  act(() => select(null));
});

/** The top bar, and the words of what shows in it. */
const topBar = () => screen.getByRole("banner");
const inOrder = (...elements: Element[]) =>
  elements.every((each, index) => {
    const next = elements[index + 1];
    return !next || each.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING;
  });

test("the top bar has the app's name, the menus, the file and the search, and no more", () => {
  const bar = within(topBar());
  const app = bar.getByText("Everyday");
  expect(app.textContent).toBe("EverydayCAD");
  expect(app.closest("button")).toBeNull();
  const menus = bar.getAllByRole("menuitem");
  const names = ["File", "Edit", "View", "Create", "Modify", "Assemble"];
  expect(menus.map(({ textContent }) => textContent)).toEqual(names);
  const buttons = bar.getAllByRole("button");
  expect(buttons.map(({ ariaLabel }) => ariaLabel)).toEqual(["File: test", "Search actions"]);
  expect(buttons[1]!.textContent).toBe("Search");
  expect(inOrder(app, ...menus, ...buttons)).toBe(true);
});

test("Search at the top and Undo in the Edit menu work with the keyboard", async () => {
  act(() => openVariables({ name: "wall", value: 3 }));
  act(() => void deleteVariable({ name: "wall", value: 3 }));
  act(() => screen.getByRole("menuitem", { name: "Edit" }).focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: /^Undo/ });
  await user.keyboard("Undo{Enter}");
  expect(variables()).toEqual(["wall = 3"]);

  act(() => screen.getByRole("button", { name: "Search actions" }).focus());
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("dialog")).toBeDefined();
});

test("with little room the app's name goes first, then the folder, then the word Search", async () => {
  /** How wide all of it is, and how much goes with each part. */
  const parts = { "no-wordmark": 100, "no-folder": 60, "no-words": 50 };
  let room = 1000;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => 1000);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function width(
    this: HTMLElement,
  ) {
    if (!this.matches("[data-file-name]")) return 0;
    const gone = (topBar().dataset.room ?? "").split(" ");
    const less = Object.entries(parts).filter(([name]) => gone.includes(name));
    return 2000 - room - less.reduce((sum, [, size]) => sum + size, 0);
  });
  const seen: string[] = [];
  for (const [index, now] of [1000, 950, 850, 800, 100, 1000].entries()) {
    room = now;
    act(() => useServer.setState({ folderName: `folder ${index}`, name: `a${index}.ecad.json` }));
    await act(async () => {});
    seen.push(topBar().dataset.room ?? "");
  }
  vi.restoreAllMocks();
  const all = "no-wordmark no-folder no-words";
  expect(seen).toEqual(["", "no-wordmark", "no-wordmark no-folder", all, all, ""]);
});

test("what is in the View menu over the view has the same drawing in the one at the top", async () => {
  await user.click(screen.getByRole("button", { name: "View" }));
  const menu = within(await screen.findByRole("dialog", { name: "View" }));
  const drawings = [...menu.getAllByRole("checkbox"), ...menu.getAllByRole("button")].map(
    (line) => [line.ariaLabel, line.querySelector("svg")?.innerHTML] as const,
  );
  expect(drawings.length).toBeGreaterThan(5);
  await user.keyboard("{Escape}");

  act(() => screen.getByRole("menuitem", { name: "View" }).focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: /^Zoom to fit/ });
  const lines = screen.getAllByRole("menuitem");
  const drawingOf = (name: string | null) =>
    lines.find((each) => each.querySelector("span")?.textContent === name)?.querySelector("svg")
      ?.innerHTML;
  for (const [name, drawing] of drawings) expect(drawingOf(name)).toBe(drawing);

  // The ways to draw the parts can be told from each other.
  const ways = ["Transparency", "Edges", "Wireframe", "Simple shading", "Realistic shading"];
  const theirs = ways.map(drawingOf);
  expect(theirs).not.toContain(undefined);
  expect(new Set(theirs).size).toBe(ways.length);
});

test.each(["Dimension", "Pen"])(
  "a grey tool like %s can still be focused, and says why",
  async (name) => {
    const tool = screen.getByRole("button", { name });
    expect(tool).toHaveProperty("ariaDisabled", "true");

    act(() => tool.focus());

    expect(document.activeElement).toBe(tool);
    expect(await screen.findAllByText("Open a sketch first.")).not.toHaveLength(0);
  },
);

test("Space opens the search, and Enter runs what it finds", async () => {
  await user.keyboard(" ");
  await user.type(screen.getByPlaceholderText("Search actions"), "new doc{Enter}");

  expect(documents()).toHaveLength(2);
  expect(screen.queryByPlaceholderText("Search actions")).toBeNull();
});

test("the view follows the number pad, the view cube and Reset view", async () => {
  await user.keyboard("[Numpad7]");
  expect(useView.getState().pose.pitch).toBeCloseTo(Math.PI / 2);
  expect(isOrthographic(useView.getState())).toBe(true);

  await user.click(screen.getAllByRole("button", { name: "Top Front Right" })[0]!);
  expect(useView.getState().pose.yaw).toBeCloseTo(-Math.PI / 4);
  expect(isOrthographic(useView.getState())).toBe(false);

  await user.keyboard("h");
  expect(useView.getState().pose).toEqual(HOME);
});

test("shortcuts stay out of the way while typing", async () => {
  act(startVariable);

  await user.type(screen.getByLabelText("Name"), "h7");

  expect(useNewVariable.getState().draft?.name).toBe("h7");
  expect(useView.getState().pose).toEqual(HOME);
});

test("Esc keeps a variable that has all it needs, and makes nothing of a name alone", async () => {
  act(startVariable);

  await user.type(screen.getByLabelText("Name"), "wall{Escape}");
  expect(useNewVariable.getState().draft).toBeUndefined();
  expect(variables()).toEqual([]);

  act(startVariable);
  await user.type(screen.getByLabelText("Name"), "wall");
  await user.type(screen.getByLabelText(/^Value/), "3{Escape}");
  expect(useNewVariable.getState().draft).toBeUndefined();
  expect(variables()).toEqual(["wall = 3"]);
});

test("the variables grid keeps text it can't use, and says what's wrong", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 });
    showPanel("variables");
  });
  const name = screen.getByLabelText("Name");

  await user.clear(name);
  await user.keyboard("2 walls{Escape}");
  expect(name).toHaveProperty("value", "2 walls");
  expect(screen.getByText(/don't start with a digit/)).toBeDefined();
  expect(variables()).toEqual(["wall = 3"]);

  await user.clear(name);
  await user.keyboard("side{Escape}");
  expect(variables()).toEqual(["side = 3"]);
});

test("a document can be found and renamed in the dropdown", async () => {
  await user.click(screen.getByRole("button", { name: "Current document: Document 1" }));
  await user.type(screen.getByLabelText("Search documents"), "nothing");
  expect(screen.getByText("No document has that name.")).toBeDefined();

  await user.clear(screen.getByLabelText("Search documents"));
  await user.click(screen.getByRole("button", { name: "Options for Document 1" }));
  await user.click(await screen.findByRole("menuitem", { name: /Rename/ }));
  // The old name is selected, so typing replaces it.
  await screen.findByLabelText("New name for Document 1");
  await user.keyboard("Bracket{Escape}");

  expect(documents()[0]?.name).toBe("Bracket");
});

const newVariable = () => screen.queryByRole("form", { name: "New variable" });

test("a tool started from a menu by keyboard keeps the focus", async () => {
  act(() => screen.getByRole("menuitem", { name: "Modify" }).focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: /New variable/ });
  await user.keyboard("New variable{Enter}");

  await waitFor(() => expect(newVariable()?.contains(document.activeElement)).toBe(true));
});

test("Esc gives the focus back to the menu's button", async () => {
  const file = screen.getByRole("menuitem", { name: "File" });
  act(() => file.focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: /New draft/ });
  await user.keyboard("{Escape}");

  await waitFor(() => expect(document.activeElement).toBe(file));
});

test("renaming a variable leaves the next cell ready for typing", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 });
    showPanel("variables");
  });
  await user.clear(screen.getByLabelText("Name"));
  await user.keyboard("side{Tab}");

  expect(document.activeElement).toBe(screen.getByLabelText("Value of side"));
  await user.keyboard("7{Enter}");
  expect(variables()).toEqual(["side = 7"]);

  act(() => void undo());
  expect(screen.getByLabelText("Value of side")).toHaveProperty("value", "3");
});

const cell = (name: string) => screen.getByLabelText<HTMLInputElement>(`Description of ${name}`);

test("the description of a variable is typed beside its name", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 }, { name: "gap", value: 1, description: "Of\nair" });
    showPanel("variables");
  });
  // In a narrow panel, an empty one has no line of its own until you are in that variable.
  const isAside = (name: string) => cell(name).closest("td")!.classList.contains("@max-lg:hidden");
  expect([isAside("wall"), isAside("gap")]).toEqual([true, false]);
  expect(cell("gap").value).toBe("Of\nair");
  act(() => screen.getByLabelText("Value of wall").focus());
  expect(isAside("wall")).toBe(false);
  await user.keyboard("{Tab}Of the lid{Enter}");
  expect(openFile()?.variables).toEqual([
    { name: "wall", value: 3, description: "Of the lid" },
    { name: "gap", value: 1, description: "Of\nair" },
  ]);
  // It keeps its lines, and Shift+Enter makes another one.
  act(() => cell("gap").focus());
  cell("gap").setSelectionRange(6, 6);
  await user.keyboard("!{Shift>}{Enter}{/Shift}Wide{Enter}");
  expect(openFile()?.variables[1]?.description).toBe("Of\nair!\nWide");
});

const fold = (isOpen: boolean) => act(() => setPlace("bottom", isOpen));

test("folding a panel keeps text that couldn't be used", async () => {
  act(() => openVariables({ name: "wall", value: 3 }));
  act(() => showPanel("variables"));
  await user.clear(screen.getByLabelText("Name"));
  await user.keyboard("2 walls{Enter}");

  fold(false);
  fold(true);

  expect(screen.getByLabelText("Name")).toHaveProperty("value", "2 walls");
});

test("a complaint goes away once it no longer holds", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 }, { name: "gap", value: 1 });
    showPanel("variables");
  });
  const name = screen.getAllByLabelText("Name")[0]!;
  await user.clear(name);
  await user.keyboard("gap{Enter}");
  const complaint = screen.getByText("There's already a variable called gap.");
  expect(name.getAttribute("aria-describedby")).toBe(complaint.id);

  act(() => void deleteVariable(openFile()!.variables[1]!));
  expect(screen.queryByText("There's already a variable called gap.")).toBeNull();
});

test("Enter says what a new variable still needs", async () => {
  act(startVariable);
  await user.keyboard("wall{Enter}{Enter}"); // The first one leaves the field.

  expect(footer()).toBe("Type a number or a formula.");
  expect(newVariable()).not.toBeNull();
});

test("changing another document from its menu doesn't open it", async () => {
  act(() => newDocument());
  await user.click(screen.getByRole("button", { name: "Current document: Document 2" }));
  await user.click(screen.getByRole("button", { name: "Options for Document 1" }));
  await user.click(await screen.findByRole("menuitem", { name: /Delete/ }));

  expect(currentDocument()?.name).toBe("Document 2");
  expect(documents()).toHaveLength(1);
});

const footer = () => document.querySelector("output")?.textContent;

test("a hovered name covers a message, which lasts until the next action", async () => {
  act(() => say("Deleted wall."));
  act(() => useWindow.setState({ hovered: "Top" }));
  expect(footer()).toBe("Top");

  act(() => useWindow.setState({ hovered: "" }));
  expect(footer()).toBe("Deleted wall.");
  await user.keyboard("0");
  expect(footer()).toBe("");
});

test("a mouse click doesn't leave the keyboard on a button", async () => {
  act(() => showPanel("variables"));
  for (const name of ["Fold Outline", "New variable", "Fold Variables"]) {
    await user.click(screen.getAllByRole("button", { name })[0]!);
    expect(document.activeElement?.tagName).not.toBe("BUTTON");
  }
});

const isAsked = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

test("leaving saves a new variable, and asks while that is on its way", () => {
  act(startVariable);
  expect(isAsked()).toBe(false);

  act(() => type({ name: "wall", value: "3" }));
  act(() => void isAsked());
  expect(variables()).toEqual(["wall = 3"]);
});

test("leaving asks first while the open file isn't saved", () => {
  act(() => useServer.setState({ saved: false }));
  expect(isAsked()).toBe(true);

  act(() => useServer.setState({ saved: true }));
  expect(isAsked()).toBe(false);
});

test("without WebGL the view says so", () => {
  expect(screen.getByText(/can't show the 3D view/)).toBeDefined();
});

const claude: Author = { kind: "script", name: "Claude" };
const newsOf = (before: EcadFile, after: EcadFile): OutsideNews => ({
  kind: "news",
  by: [claude],
  note: "Thicker.",
  changes: ["Wall is 4 now."],
  before,
  after,
  earlier: 0,
});

const news = () => screen.getByRole("region", { name: "News" }).textContent;

test("a click on the value of a variable selects it, to type over", async () => {
  act(() => {
    openVariables({ name: "wall", value: 60 });
    showPanel("variables");
  });
  // Without sizes here, a whole click would go to the line between two panels.
  const value = screen.getByLabelText<HTMLInputElement>("Value of wall");
  act(() => value.focus());
  value.setSelectionRange(1, 1);
  fireEvent.mouseDown(value);
  fireEvent.click(value);
  await user.keyboard("90{Enter}");
  expect(variables()).toEqual(["wall = 90"]);
});

test("typing is kept when another program changes the file, and undo brings back what was there", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 }, { name: "gap", value: 1 });
    showPanel("variables");
  });
  const value = screen.getByLabelText("Value of wall");
  await user.clear(value);
  await user.keyboard("5");

  const before = openFile()!;
  const file = { ...before, variables: [{ name: "wall", value: 4 }] };
  act(() => useServer.setState({ file, notice: newsOf(before, file) }));
  expect(news()).toContain("Claude changed this file: “Thicker”. Wall is 4 now.");
  expect(value).toHaveProperty("value", "5");
  await user.keyboard("{Enter}");
  expect(variables()).toEqual(["wall = 5"]);

  expect(news()).toContain("Claude");

  act(() => void undo());
  expect(variables()).toEqual(["wall = 4"]);
  act(() => void undo());
  expect(variables()).toEqual(["wall = 3", "gap = 1"]);
  expect(news()).toBe("");
});

test("news floats over the view, and only unfolds when asked", async () => {
  const bar = screen.getByRole("region", { name: "News" });
  expect(screen.getByRole("main").contains(bar)).toBe(true);
  expect(topBar().contains(bar)).toBe(false);
  // Always there, so that screen readers notice what comes.
  expect(bar.querySelector("[aria-live=polite]")).not.toBeNull();
  const file = openFile()!;
  act(() => useServer.setState({ notice: newsOf(file, file) }));
  expect(within(bar).queryByText("History")).toBeNull();
  await user.click(within(bar).getByText("More"));
  expect(within(bar).getByText("History")).toBeDefined();
  await user.click(within(bar).getByRole("button", { name: "Close this message" }));
  expect(news()).toBe("");

  // What comes later is folded again.
  act(() => useServer.setState({ notice: newsOf(file, file) }));
  expect(within(bar).queryByText("History")).toBeNull();
  expect(within(bar).getByText("Undo")).toBeDefined();
});

const newsButton = (name: string) =>
  within(screen.getByRole("region", { name: "News" })).getByText(name);
const firstNews = () => screen.getByText("All 2").previousElementSibling?.textContent;

test("not being able to save comes before a clash", () => {
  const file = openFile()!;
  const clash = { mine: [], theirs: [], base: file, file, by: [claude], isUndoable: true };
  const failed: Notice = { kind: "failed", doing: "save", name: "plate.ecad.json", problems: [] };
  act(() => useServer.setState({ clashes: [clash], notice: failed }));
  expect(firstNews()).toContain("Couldn't save plate.");
  act(() => useServer.setState({ notice: newsOf(file, file) }));
  expect(firstNews()).toContain("You and Claude changed the same thing");
});

test("Esc folds the news first, and leaves everything else as it is", async () => {
  const file = openFile()!;
  act(() => useServer.setState({ notice: newsOf(file, file) }));
  const onKey = vi.fn<() => void>();
  document.addEventListener("keydown", onKey);
  await user.click(newsButton("More"));
  await user.keyboard("{Escape}");
  expect(screen.queryByText("Less")).toBeNull();
  expect(onKey).not.toHaveBeenCalled();
  expect(news()).toContain("Claude changed this file");
  await user.keyboard("{Escape}");
  expect(onKey).toHaveBeenCalled();
  document.removeEventListener("keydown", onKey);
});

test("Esc closes a dialog before the news behind it", async () => {
  const file = openFile()!;
  act(() => useServer.setState({ notice: newsOf(file, file) }));
  await user.click(newsButton("More"));
  act(() => useWindow.setState({ searching: true }));
  await screen.findByRole("dialog");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Less")).toBeDefined();
});

test("every kind of news is shown, and can be closed", async () => {
  const problems = [{ where: "variables/wall", place: "Variable wall", message: "is missing." }];
  const name = "plate.ecad.json";
  const kinds = [
    [{ kind: "kept-copy", original: name, copy: "plate (kept copy).ecad.json" }, "both versions"],
    [{ kind: "broken", problems }, "Variable wall (variables/wall): is missing."],
    [{ kind: "removed" }, "This file was deleted"],
    [{ kind: "no-folder", problem: "It is gone." }, "It is gone. What was open is still here"],
    [{ kind: "warning", text: "Careful." }, "Careful."],
    [{ kind: "failed", doing: "save", name, problems }, "Couldn't save plate."],
  ] as const;
  for (const [notice, text] of kinds) {
    act(() => useServer.setState({ notice }));
    expect(news()).toContain(text);
  }

  await user.click(screen.getByRole("button", { name: "Close this message" }));
  expect(news()).toBe("");

  act(() => useServer.setState({ connection: "lost" }));
  expect(news()).toContain("connection");
});

test("the news says why the engine didn't start", () => {
  const engineProblem = "The CAD libraries need libX11.so.6.";
  act(() => useServer.setState({ engine: "failed", engineProblem }));
  expect(news()).toContain(engineProblem);

  act(() => useServer.setState({ engine: "ready", engineProblem: undefined }));
  expect(news()).toBe("");
});

test("a file is picked from a list", async () => {
  const asked: unknown[] = [];
  const { open } = useServer.getState();
  act(() =>
    useServer.setState({
      files: ["bracket.ecad.json", "plate.ecad.json"],
      open: (name) => asked.push(name),
    }),
  );
  act(() => useWindow.setState({ fileDialog: "open" }));
  await user.type(screen.getByPlaceholderText("Search files"), "plat{Enter}");

  expect(asked).toEqual(["plate.ecad.json"]);
  act(() => useServer.setState({ open }));
});

test("until a file is there, the panels are empty", () => {
  act(() => useServer.setState({ name: null, file: null }));

  expect(screen.queryByText(/No file open/)).toBeNull();
  expect(screen.queryByRole("button", { name: /Current document/ })).toBeNull();
});

const isAsking = () => !fireEvent(window, new Event("beforeunload", { cancelable: true }));
test("closing the page asks first while a draft has work in it", () => {
  act(() => useServer.setState({ name: "draft:1", file: newFile("Document 1") }));
  expect(isAsking()).toBe(false);
  const file = { ...newFile("Document 1"), variables: [{ name: "wall", value: 3 }] };
  act(() => useServer.setState({ file })); // The server has it, so `saved` stays.
  expect(isAsking()).toBe(true);
  act(() => useServer.setState({ name: "lid.ecad.json" }));
  expect(isAsking()).toBe(false);
});

test("after the file window closes, shortcuts reach the view", async () => {
  act(() => screen.getByRole("menuitem", { name: "File" }).focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: /Rename file/ });
  await user.keyboard("Rename file{Enter}");
  await user.type(await screen.findByLabelText("File name"), "{Escape}");
  await waitFor(() => expect(screen.queryByLabelText("File name")).toBeNull());

  expect(document.activeElement).toBe(document.body);
});

test("the Undo in the news works while a field has the focus, and leaves what is typed", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 });
    showPanel("variables");
  });
  const value = screen.getByLabelText("Value of wall");
  await user.clear(value);
  await user.keyboard("5");
  const before = openFile()!;
  const file = { ...before, variables: [{ name: "wall", value: 4 }] };
  act(() => useServer.setState({ file, notice: newsOf(before, file) }));

  // Not `user.click`: without a layout, the divider between the panels takes the focus first.
  const button = within(screen.getByRole("region", { name: "News" })).getByText("Undo");
  expect(fireEvent.mouseDown(button)).toBe(false); // So the browser leaves the focus alone.
  fireEvent.click(button);

  expect(variables()).toEqual(["wall = 3"]);
  expect(document.activeElement).toBe(value);
  expect(value).toHaveProperty("value", "5");
  expect(news()).toBe("");
  expect(footer()).toBe("Undid what Claude changed. Ctrl+Y brings it back.");
});

test("the Undo in the news leaves what was done after it alone", () => {
  act(() => openVariables({ name: "wall", value: 3 }));
  const before = openFile()!;
  const after = { ...before, variables: [{ name: "wall", value: 4 }] };
  const applied: unknown[] = [];
  const { apply } = useServer.getState();
  act(() =>
    useServer.setState({
      file: after,
      notice: newsOf(before, after),
      apply: (difference) => applied.push(difference),
    }),
  );
  act(() => newDocument());
  fireEvent.click(newsButton("Undo"));

  expect(applied).toEqual([{ before: after, after: before, note: "Undid what Claude changed." }]);
  expect(documents()).toHaveLength(2);
  expect(news()).toBe("");
  act(() => useServer.setState({ apply }));
});

test("a clash shows both sides, and either can be used", () => {
  const applied: unknown[] = [];
  const { apply } = useServer.getState();
  const base = openFile()!;
  const file = { ...base, variables: [{ name: "wall", value: 5 }] };
  const sides = { mine: ["Wall is 5 now."], theirs: ["Wall is 4 now."] };
  const clash = { ...sides, base, file, by: [claude], isUndoable: true };
  act(() =>
    useServer.setState({ clashes: [clash], apply: (difference) => applied.push(difference) }),
  );
  expect(news()).toContain("You and Claude changed the same thing");
  expect(news()).toContain("Yours: Wall is 5 now. Theirs: Wall is 4 now.");
  fireEvent.click(newsButton("More"));
  fireEvent.click(screen.getByText("Keep theirs"));
  expect(news()).toBe("");
  expect(applied).toEqual([]);

  act(() => useServer.setState({ clashes: [clash] }));
  fireEvent.click(newsButton("More"));
  fireEvent.click(screen.getByText("Use mine"));
  expect(news()).toBe("");
  expect(applied).toEqual([{ before: base, after: file, note: "" }]);
  act(() => useServer.setState({ apply }));
});

test("after an update, the page asks to be loaded again once all is saved", () => {
  act(() => useServer.setState({ isOutdated: true, saved: false }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(news()).toContain("EverydayCAD was updated while this page was open.");

  act(() => useServer.setState({ saved: true }));
  const dialog = screen.getByRole("dialog", { name: "EverydayCAD was updated" });
  within(dialog).getByRole("button", { name: "Reload the page" });
  expect(dialog.textContent).not.toContain("history");

  const same = newFile("Document 1");
  const clash = { by: [claude], mine: [], theirs: [], file: same, base: same, isUndoable: false };
  act(() => useServer.setState({ clashes: [clash] }));
  expect(dialog.textContent).toContain("the file has their version. Yours is in the history.");
  act(() => useServer.setState({ isOutdated: false, clashes: [] }));
});

const hour = 60 * 60 * 1000;
const versions: PastVersion[] = [
  { id: "3", time: Date.now(), by: [claude], note: "Thicker.", changes: ["A.", "B."], now: true },
  { id: "2", time: Date.now(), by: [{ kind: "you" }], changes: ["C.", "D.", "E."], combined: true },
  { id: "1", time: Date.now() - 24 * hour, by: [], changes: [], called: "Start" },
];

/** Stands in for the server's part of the history. */
function withHistory() {
  const asked: unknown[] = [];
  const old = { ...newFile("Document 1"), variables: [{ name: "wall", value: 1 }] };
  const leftOut = "Gears is left out.";
  useServer.setState({
    listVersions: (count) => {
      asked.push(count);
      return Promise.resolve({
        kind: "versions",
        reply_to: 1,
        name: "test.ecad.json",
        more: true,
        versions,
      });
    },
    readVersion: (id) => Promise.resolve(id === "1" ? { file: old, leftOut } : null),
    nameVersion: (id, called) => {
      asked.push([id, called]);
      return Promise.resolve(true);
    },
  });
  return asked;
}

async function choose(version: RegExp, action: string) {
  // Not `user.click`: without a layout, the divider between the panels takes it.
  const button = screen.getByRole("button", { name: version });
  act(() => button.focus());
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("menuitem", { name: new RegExp(action) }));
}

test("the history says who changed what, and goes back to a version", async () => {
  const asked = withHistory();
  act(() => showPanel("history"));
  const today = await screen.findByRole("region", { name: "Today" });
  expect(today.textContent).toContain("ClaudeOpen nowThicker.");
  expect(today.textContent).toContain("C. And 2 more changes.");
  expect(screen.getByRole("region", { name: "Yesterday" }).textContent).toContain("Start");

  await user.click(within(today).getByText("You"));
  expect(today.textContent).toContain("C.D.E.");

  await choose(/^Options for Start/, "Go back");
  await waitFor(() => expect(variables()).toEqual(["wall = 1"]));
  expect(footer()).toContain("This is “Start”. Ctrl+Z undoes that.");
  expect(useServer.getState().notice).toEqual({ kind: "warning", text: "Gears is left out." });
  act(() => void undo());
  expect(variables()).toEqual([]);

  await choose(/^Options for You/, "Go back");
  await waitFor(() => expect(footer()).toContain("can't be read"));
  expect(variables()).toEqual([]);

  await user.click(screen.getByRole("button", { name: "Show older versions" }));
  expect(asked.at(-1)).toBe(100);
});

test("a version can be given a name", async () => {
  const asked = withHistory();
  act(() => showPanel("history"));
  await screen.findByRole("region", { name: "Today" });
  await choose(/^Options for Claude/, "Name this version");
  await screen.findByLabelText("Name of this version");
  await user.keyboard("Fits{Enter}");

  expect(asked).toContainEqual(["3", "Fits"]);
  await waitFor(() => expect(screen.queryByLabelText("Name of this version")).toBeNull());
  expect(asked.at(-1)).toBe(50); // The list is asked for again.
});

test("both sides of a combined version are shown next to the result", async () => {
  withHistory();
  const sides = ["Yours", "Claude's", "Both together"].map((title) => ({
    title,
    changes: [`${title} changes.`],
    problems: [],
    ...(title === "Yours" && { picture: "data:image/png;base64,AAAA" }),
  }));
  useServer.setState({
    showSides: () => Promise.resolve({ kind: "pictures", reply_to: 1, sides }),
  });
  act(() => showPanel("history"));
  await screen.findByRole("region", { name: "Today" });
  await choose(/^Options for You/, "See both versions");

  const dialog = await screen.findByRole("dialog", { name: "Both versions" });
  await waitFor(() => expect(within(dialog).getAllByRole("region")).toHaveLength(3));
  expect(within(dialog).getByRole("img").getAttribute("src")).toContain("AAAA");
  expect(dialog.textContent).toContain("There is nothing to draw.");
});

test("leaving a document's name alone doesn't undo another program's new name", async () => {
  act(() => startRename("document-1"));
  const field = await screen.findByLabelText("New name for Document 1");
  const renamed = { ...openFile()!, documents: [{ ...documents()[0]!, name: "Bracket" }] };
  act(() => useServer.setState({ file: renamed }));

  act(() => field.focus());
  await user.keyboard("{Escape}");

  expect(documents()[0]?.name).toBe("Bracket");
});

test("typing stays in its row when another program renames the variable", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 });
    showPanel("variables");
  });
  await user.clear(screen.getByLabelText("Value of wall"));
  await user.keyboard("5");
  const file = { ...openFile()!, variables: [{ name: "side", value: 3 }] };
  act(() => useServer.setState({ file }));

  await user.keyboard("{Enter}");
  expect(variables()).toEqual(["side = 5"]);
});

test("Ctrl+S and leaving keep what is typed in a cell", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 });
    showPanel("variables");
  });
  const value = screen.getByLabelText("Value of wall");
  await user.clear(value);
  await user.keyboard("5{Control>}s{/Control}");
  expect(variables()).toEqual(["wall = 5"]);
  expect(document.activeElement).toBe(value);

  act(() => useServer.setState({ saved: true }));
  await user.keyboard("6");
  expect(isAsked()).toBe(true);
  expect(variables()).toEqual(["wall = 56"]);

  act(() => useServer.setState({ saved: true }));
  await user.clear(value);
  expect(isAsked()).toBe(true); // An empty value can't be kept.
});

test("typing the same number another way isn't a change", async () => {
  act(() => {
    openVariables({ name: "wall", value: 60 });
    showPanel("variables");
  });
  await user.clear(screen.getByLabelText("Value of wall"));
  await user.keyboard("60.0{Enter}");

  expect(canUndo()).toBe(false);
  expect(screen.getByLabelText("Value of wall")).toHaveProperty("value", "60");
});

test("it still says that the file isn't saved after the news is closed", async () => {
  act(() => useServer.setState({ saved: false, stuck: true, notice: { kind: "removed" } }));
  await user.click(screen.getByRole("button", { name: "Close this message" }));

  expect(screen.getByText("Not saved")).toBeDefined();
});

test("says when another file has to wait", () => {
  act(() => useServer.setState({ saved: false, stuck: true, opening: "plate.ecad.json" }));
  expect(news()).toContain("plate opens once this file is saved.");

  act(() => useServer.setState({ opening: "test.ecad.json", isLeaving: true }));
  expect(news()).toContain("test opens once this file is saved.");

  act(() => useServer.setState({ stuck: false }));
  expect(news()).toBe("");
  act(() => useServer.setState({ isLeaving: false }));
});

test("deleting a variable says how many sizes still use it", async () => {
  act(() => {
    openVariables(
      { name: "wall", value: 3 },
      { name: "gap", value: "wall * wall" },
      { name: "sum", value: "wall + gap" },
    );
    showPanel("variables");
  });
  await user.click(screen.getByRole("button", { name: "Delete sum" }));
  expect(footer()).toBe("Deleted sum. Ctrl+Z brings it back.");
  await user.click(screen.getByRole("button", { name: "Delete wall" }));
  expect(footer()).toBe("Deleted wall, but 1 size still uses it. Ctrl+Z brings it back.");
});

test("a half-filled variable goes away when another file opens", () => {
  act(startVariable);
  act(() => type({ name: "wall" }));
  act(() => useServer.setState({ name: "other.ecad.json", file: newFile("Other") }));

  expect(newVariable()).toBeNull();
});

test("an empty folder is only called empty once the server has answered", () => {
  act(() => useServer.setState({ files: null }));
  act(() => useWindow.setState({ fileDialog: "open" }));
  expect(screen.getByText("Looking for files…")).toBeDefined();

  act(() => useServer.setState({ files: [] }));
  expect(screen.getByText("There are no files in this folder yet.")).toBeDefined();
});

/** What the view says when this comes from the server. */
const saysOf = (by: Author[], is_over = false, name = "test.ecad.json") => {
  const working = { [name]: { kind: "working", name, by, is_over } as const };
  act(() => useServer.setState({ working }));
  return screen.queryByText(/working on this file/)?.closest("p")?.textContent;
};

test("says that scripts work on the open file, and on no other", () => {
  expect(saysOf([{ kind: "script" }])).toBe("A script is working on this file");
  expect(saysOf([claude, { kind: "script", name: "Codex" }])).toBe(
    "Claude and Codex are working on this file",
  );
  expect(saysOf([claude], true)).toBe("Claude was just working on this file");
  expect(saysOf([], true)).toBeUndefined();
  expect(saysOf([claude], false, "other.ecad.json")).toBeUndefined();
});
