import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { emptyFile, useFile } from "@/state/file";
import { startingWindow, useWindow } from "@/state/window";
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
  expect(screen.getByText("Type a number or a formula.", { selector: "output" })).toBeDefined();

  await user.type(screen.getByLabelText(/^Value/), "3{Escape}");
  expect(useWindow.getState().draft).toBeUndefined();
  expect(variables()).toEqual(["wall = 3"]);
});

test("the variables grid keeps text it can't use, and says what's wrong", async () => {
  act(() => {
    useFile.setState({ variables: [{ id: "1", name: "wall", value: "3", note: "" }] });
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
