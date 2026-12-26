import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import type { Variable } from "@/format";
import { useServer } from "@/server/store";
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
import {
  say,
  setPanel,
  startingWindow,
  startRename,
  startVariable,
  useWindow,
} from "@/state/window";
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

const user = userEvent.setup();
const documents = () => openFile()?.documents ?? [];
const variables = () => openFile()?.variables.map(({ name, value }) => `${name} = ${value}`);
const openVariables = (...list: Variable[]) =>
  openForTest({ ...newFile("Document 1"), variables: list });

test("a grey tool can still be focused, and says why", async () => {
  const tool = screen.getByRole("button", { name: "Extrude" });
  expect(tool).toHaveProperty("ariaDisabled", "true");

  act(() => tool.focus());

  expect(document.activeElement).toBe(tool);
  expect(await screen.findAllByText("Extrude isn't built yet.")).not.toHaveLength(0);
});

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
  act(() => useWindow.setState({ draft: { name: "", value: "", note: "" } }));

  await user.type(screen.getByLabelText("Name"), "h7");

  expect(useWindow.getState().draft?.name).toBe("h7");
  expect(useView.getState().pose).toEqual(HOME);
});

test("Esc keeps a finished variable, and leaves an unfinished one open", async () => {
  act(() => useWindow.setState({ draft: { name: "", value: "", note: "" } }));

  await user.type(screen.getByLabelText("Name"), "wall{Escape}");
  expect(useWindow.getState().draft?.name).toBe("wall");
  expect(screen.getByText("Type a number or a formula.", { selector: "output *" })).toBeDefined();

  await user.type(screen.getByLabelText(/^Value/), "3{Escape}");
  expect(useWindow.getState().draft).toBeUndefined();
  expect(variables()).toEqual(["wall = 3"]);
});

test("the variables grid keeps text it can't use, and says what's wrong", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 });
    useWindow.setState({ open: { tools: true, model: true, variables: true } });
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
  act(() => screen.getByRole("menuitem", { name: "File" }).focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: /Rename document/ });
  await user.keyboard("Rename{Enter}");

  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByLabelText("New name for Document 1")),
  );
});

test("Esc gives the focus back to the menu's button", async () => {
  const file = screen.getByRole("menuitem", { name: "File" });
  act(() => file.focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: /Rename document/ });
  await user.keyboard("{Escape}");

  await waitFor(() => expect(document.activeElement).toBe(file));
});

test("renaming a variable leaves the next cell ready for typing", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 });
    useWindow.setState({ open: { tools: true, model: true, variables: true } });
  });
  await user.clear(screen.getByLabelText("Name"));
  await user.keyboard("side{Tab}");

  expect(document.activeElement).toBe(screen.getByLabelText("Value of side"));
  await user.keyboard("7{Enter}");
  expect(variables()).toEqual(["side = 7"]);

  act(() => undo());
  expect(screen.getByLabelText("Value of side")).toHaveProperty("value", "3");
});

const fold = (isOpen: boolean) => act(() => setPanel("variables", isOpen));

test("folding a panel keeps text that couldn't be used", async () => {
  act(() => openVariables({ name: "wall", value: 3 }));
  fold(true);
  await user.clear(screen.getByLabelText("Name"));
  await user.keyboard("2 walls{Enter}");

  fold(false);
  fold(true);

  expect(screen.getByLabelText("Name")).toHaveProperty("value", "2 walls");
});

test("a complaint goes away once it no longer holds", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 }, { name: "gap", value: 1 });
    setPanel("variables", true);
  });
  const name = screen.getAllByLabelText("Name")[0]!;
  await user.clear(name);
  await user.keyboard("gap{Enter}");
  const complaint = screen.getByText("There's already a variable called gap.");
  expect(name.getAttribute("aria-describedby")).toBe(complaint.id);

  act(() => void deleteVariable(openFile()!.variables[1]!));
  expect(screen.queryByText("There's already a variable called gap.")).toBeNull();
});

test("a grey OK says what is missing", async () => {
  act(() => startVariable());
  await user.keyboard("wall{Enter}");

  expect(screen.getByText("Type a number or a formula.", { selector: "output *" })).toBeDefined();
  expect(newVariable()).not.toBeNull();
});

test("one Esc is enough while the mouse rests on OK", async () => {
  act(() => startVariable());
  await user.hover(screen.getByRole("button", { name: "OK" }));
  await screen.findByText("Enter");

  await user.keyboard("{Escape}");
  expect(screen.queryByText("Enter")).toBeNull();
  expect(newVariable()).toBeNull();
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
  for (const name of ["Model", "Variables", "New variable"]) {
    await user.click(screen.getAllByRole("button", { name })[0]!);
    expect(document.activeElement?.tagName).not.toBe("BUTTON");
  }
});

const isAsked = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

test("leaving asks first when something would be lost", () => {
  act(() => startVariable());
  expect(isAsked()).toBe(false);

  act(() => useWindow.setState({ draft: { name: "wall", value: "", note: "" } }));
  expect(isAsked()).toBe(true);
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

const news = () => screen.getByRole("region", { name: "News" }).textContent;

test("typing is kept when another program changes the file, and undo brings back what was there", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 }, { name: "gap", value: 1 });
    setPanel("variables", true);
  });
  const value = screen.getByLabelText("Value of wall");
  await user.clear(value);
  await user.keyboard("5");

  const before = openFile()!;
  const file = { ...before, variables: [{ name: "wall", value: 4 }] };
  act(() => useServer.setState({ file, notice: { kind: "replaced" } }));
  expect(news()).toContain("Another program changed this file");
  expect(value).toHaveProperty("value", "5");
  await user.keyboard("{Enter}");
  expect(variables()).toEqual(["wall = 5"]);

  expect(news()).toBe("");

  act(() => undo());
  expect(variables()).toEqual(["wall = 4"]);
  act(() => undo());
  expect(variables()).toEqual(["wall = 3", "gap = 1"]);
  expect(news()).toBe("");
});

test("every kind of news is shown, and can be closed", async () => {
  const problems = [{ where: "variables/wall", message: "is missing." }];
  const name = "plate.ecad.json";
  const kinds = [
    [{ kind: "kept-copy", original: name, copy: "plate (kept copy).ecad.json" }, "both versions"],
    [{ kind: "broken", problems }, "variables/wall: is missing."],
    [{ kind: "removed" }, "deleted or renamed"],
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

test("a file is picked from a list, or made with a name of its own", async () => {
  const asked: unknown[] = [];
  const { open, create } = useServer.getState();
  act(() =>
    useServer.setState({
      files: ["bracket.ecad.json", "plate.ecad.json"],
      open: (name) => asked.push(name),
      create: (name, file) => asked.push([name, file.documents[0]?.name]),
    }),
  );
  act(() => useWindow.setState({ fileDialog: "open" }));
  await user.type(screen.getByPlaceholderText("Search files"), "plat{Enter}");

  act(() => useWindow.setState({ fileDialog: "new" }));
  await user.type(screen.getByLabelText("File name"), "Plate{Enter}");
  expect(screen.getAllByText("There's already a file with this name.")).not.toHaveLength(0);
  await user.keyboard(" 2{Enter}");

  expect(asked).toEqual(["plate.ecad.json", ["Plate 2.ecad.json", "Plate 2"]]);
  act(() => useServer.setState({ open, create }));
});

test("without a file, tools that need one say so", () => {
  act(() => useServer.setState({ name: null, file: null }));

  expect(screen.getAllByText("No file open")).not.toHaveLength(0);
  expect(screen.queryByRole("button", { name: /Current document/ })).toBeNull();
});

test("after the file window closes, shortcuts reach the view", async () => {
  act(() => screen.getByRole("menuitem", { name: "File" }).focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: /New file/ });
  await user.keyboard("New file{Enter}");
  await user.type(await screen.findByLabelText("File name"), "{Escape}");
  await waitFor(() => expect(screen.queryByLabelText("File name")).toBeNull());

  expect(document.activeElement).toBe(document.body);
});

test("the Undo in the news works while a field has the focus, and leaves what is typed", async () => {
  act(() => {
    openVariables({ name: "wall", value: 3 });
    setPanel("variables", true);
  });
  const value = screen.getByLabelText("Value of wall");
  await user.clear(value);
  await user.keyboard("5");
  const file = { ...openFile()!, variables: [{ name: "wall", value: 4 }] };
  act(() => useServer.setState({ file, notice: { kind: "replaced" } }));

  // Not `user.click`: without a layout, the divider between the panels takes the focus first.
  const button = within(screen.getByRole("region", { name: "News" })).getByText("Undo");
  expect(fireEvent.mouseDown(button)).toBe(false); // So the browser leaves the focus alone.
  fireEvent.click(button);

  expect(variables()).toEqual(["wall = 3"]);
  expect(document.activeElement).toBe(value);
  expect(value).toHaveProperty("value", "5");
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
    setPanel("variables", true);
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
    setPanel("variables", true);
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
    setPanel("variables", true);
  });
  await user.clear(screen.getByLabelText("Value of wall"));
  await user.keyboard("60.0{Enter}");

  expect(canUndo()).toBe(false);
  expect(screen.getByLabelText("Value of wall")).toHaveProperty("value", "60");
});

test("it still says that the file isn't saved after the news is closed", async () => {
  act(() => useServer.setState({ saved: false, stuck: true, notice: { kind: "removed" } }));
  await user.click(screen.getByRole("button", { name: "Close this message" }));

  expect(screen.getByText("(not saved)")).toBeDefined();
});

test("says when another file has to wait", () => {
  act(() => useServer.setState({ saved: false, stuck: true, opening: "plate.ecad.json" }));
  expect(news()).toBe("plate opens once this file is saved.");

  act(() => useServer.setState({ stuck: false }));
  expect(news()).toBe("");
});

test("deleting a variable says how many sizes still use it", async () => {
  act(() => {
    openVariables(
      { name: "wall", value: 3 },
      { name: "gap", value: "wall * wall" },
      { name: "sum", value: "wall + gap" },
    );
    setPanel("variables", true);
  });
  await user.click(screen.getByRole("button", { name: "Delete sum" }));
  expect(footer()).toBe("Deleted sum. Ctrl+Z brings it back.");
  await user.click(screen.getByRole("button", { name: "Delete wall" }));
  expect(footer()).toBe("Deleted wall, but 1 size still uses it. Ctrl+Z brings it back.");
});

test("a half-filled variable goes away when another file opens", () => {
  act(() => useWindow.setState({ draft: { name: "wall", value: "", note: "" } }));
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
