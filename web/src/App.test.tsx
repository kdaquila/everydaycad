import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import {
  currentDocument,
  deleteVariable,
  emptyFile,
  newDocument,
  undo,
  useFile,
} from "@/state/file";
import { useServer } from "@/server/store";
import { say, setPanel, startingWindow, startVariable, useWindow } from "@/state/window";
import { HOME } from "@/view/orbit";
import { isOrthographic, useView } from "@/view/view";

import { App } from "./App";

beforeEach(() => {
  useFile.setState(emptyFile());
  useWindow.setState(startingWindow(1366));
  useView.setState({ pose: HOME, orthographic: false, facing: false });
  render(<App />);
});
afterEach(cleanup);

const user = userEvent.setup();
const variables = () => useFile.getState().variables.map(({ name, value }) => `${name} = ${value}`);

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

  expect(useFile.getState().documents).toHaveLength(2);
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
    useFile.setState({ variables: [{ name: "wall", value: 3 }] });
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

  expect(useFile.getState().documents[0]?.name).toBe("Bracket");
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
    useFile.setState({ variables: [{ name: "wall", value: 3 }] });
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
  act(() => useFile.setState({ variables: [{ name: "wall", value: 3 }] }));
  fold(true);
  await user.clear(screen.getByLabelText("Name"));
  await user.keyboard("2 walls{Enter}");

  fold(false);
  fold(true);

  expect(screen.getByLabelText("Name")).toHaveProperty("value", "2 walls");
});

test("a complaint goes away once it no longer holds", async () => {
  act(() => {
    useFile.setState({
      variables: [
        { name: "wall", value: 3 },
        { name: "gap", value: 1 },
      ],
    });
    setPanel("variables", true);
  });
  const name = screen.getAllByLabelText("Name")[0]!;
  await user.clear(name);
  await user.keyboard("gap{Enter}");
  const complaint = screen.getByText("There's already a variable called gap.");
  expect(name.getAttribute("aria-describedby")).toBe(complaint.id);

  act(() => deleteVariable("gap"));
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

  expect(currentDocument(useFile.getState())?.name).toBe("Document 2");
  expect(useFile.getState().documents).toHaveLength(1);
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
