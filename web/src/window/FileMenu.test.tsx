import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { useServer } from "@/server/store";
import { openForTest } from "@/state/openForTest";
import { RECENT, recentFiles, rememberFiles } from "@/state/recent";
import { startingWindow, useWindow } from "@/state/window";

const { open, rename } = useServer.getState();
const user = userEvent.setup();
let forget: () => void;

beforeEach(() => {
  localStorage.clear();
  openForTest();
  useWindow.setState(startingWindow(1366));
  forget = rememberFiles();
  render(<App />);
});
afterEach(() => {
  cleanup();
  forget();
  useServer.setState({ open, rename });
});

const files = (...names: string[]) => names.map((name) => `${name}.ecad.json`);
const lines = async () =>
  (await screen.findAllByRole("menuitem"))
    .filter((line) => !line.closest("[role=menubar]"))
    .map((line) => line.textContent);

/** Opens the menu with the keyboard, as someone would who has no mouse. */
async function openMenu(name: string) {
  act(() => screen.getByRole("button", { name }).focus());
  await user.keyboard("{Enter}");
  await screen.findByRole("menuitem", { name: "Open file…" });
}

async function startRename() {
  await openMenu("File: test");
  await user.click(screen.getByRole("menuitem", { name: "Rename file…" }));
  return screen.findByLabelText("File name");
}

test("says which file is open, in the browser's tab too", () => {
  expect(document.title).toBe("test - EverydayCAD");
  expect(screen.getByText("Saved")).toBeDefined();

  act(() => useServer.setState({ name: null, file: null }));

  expect(document.title).toBe("EverydayCAD");
  expect(screen.getByRole("button", { name: "No file open" })).toBeDefined();
  expect(screen.queryByText("Saved")).toBeNull();
});

test("only says that a file isn't saved when something is in the way", () => {
  act(() => useServer.setState({ saved: false }));
  expect(screen.getByText("Saved")).toBeDefined();

  act(() => useServer.setState({ stuck: true }));
  expect(screen.getByText("Not saved")).toBeDefined();

  act(() => useServer.setState({ stuck: false, connection: "lost" }));
  expect(screen.getByText("Not saved")).toBeDefined();
});

test("renames the file, and says why a name can't be used", async () => {
  const asked: string[] = [];
  let answer: string | undefined = "A file that is gone had this name.";
  act(() =>
    useServer.setState({
      files: files("test", "lid"),
      rename: async (to) => {
        asked.push(to);
        return answer;
      },
    }),
  );
  const field = await startRename();
  expect(field).toHaveProperty("value", "test"); // Without the ending.

  await user.clear(field);
  await user.type(field, "LID{Enter}");
  expect(screen.getByText(/already a file/, { selector: "form *" })).toBeDefined();
  await user.clear(field);
  await user.type(field, "a/b{Enter}");
  expect(screen.getByText(/Leave out/, { selector: "form *" })).toBeDefined();
  expect(asked).toEqual([]);

  await user.clear(field);
  await user.type(field, "arm{Enter}");
  expect(await screen.findByText("A file that is gone had this name.")).toBeDefined();
  answer = undefined;
  await user.keyboard("{Enter}"); // It can be tried again.
  await waitFor(() => expect(screen.queryByLabelText("File name")).toBeNull());
  expect(asked).toEqual(files("arm", "arm"));
});

test("still says why a name can't be used after its window was closed", async () => {
  let answer!: (why: string) => void;
  const asked = new Promise<string>((resolve) => {
    answer = resolve;
  });
  act(() => useServer.setState({ rename: () => asked }));
  const field = await startRename();
  await user.clear(field);
  await user.type(field, "arm{Enter}{Escape}");
  await waitFor(() => expect(screen.queryByLabelText("File name")).toBeNull());

  await act(async () => answer("There's already a file with this name."));
  expect(await screen.findByText("There's already a file with this name.")).toBeDefined();
});

test("only the capitals of a name can change, and the same name is no change", async () => {
  const asked = vi.fn<typeof rename>(async () => undefined);
  act(() => useServer.setState({ files: files("test"), rename: asked }));
  await user.type(await startRename(), "{Enter}");
  await waitFor(() => expect(screen.queryByLabelText("File name")).toBeNull());
  expect(asked).not.toHaveBeenCalled();

  const field = await startRename();
  await user.clear(field);
  await user.type(field, "Test{Enter}");
  expect(asked).toHaveBeenCalledWith("Test.ecad.json");
});

test("a file that can't be saved can't be renamed, and says so", async () => {
  act(() => useServer.setState({ saved: false, stuck: true }));
  await openMenu("File: test");
  const line = screen.getByRole("menuitem", { name: "Rename file…" });

  expect(line).toHaveProperty("ariaDisabled", "true");
  await user.click(line);
  expect(useWindow.getState().fileDialog).toBeUndefined();
});

test("lists the files that were open before, if they are still there", async () => {
  const opened: string[] = [];
  act(() => {
    useServer.setState({ files: files("test", "a", "b"), open: (name) => void opened.push(name) });
    for (const name of files("a", "gone", "b", "test")) useServer.setState({ name });
  });
  await openMenu("File: test");
  expect(await lines()).toEqual(["Rename file…", "Open file…", "New file…", "b", "a"]);

  await user.click(screen.getByRole("menuitem", { name: "a" }));
  expect(opened).toEqual(files("a"));
});

test("keeps recent files apart for each folder, and copes with damage", () => {
  act(() => useServer.setState({ files: files("a", "test"), name: "a.ecad.json" }));
  act(() => useServer.setState({ name: "test.ecad.json" }));
  expect(recentFiles()).toEqual(files("a"));

  act(() => useServer.setState({ folder: "another" }));
  expect(recentFiles()).toEqual([]);

  for (const damaged of ["{", "7", '[1,["another"],["another",[3]]]']) {
    localStorage.setItem(RECENT, damaged);
    expect(recentFiles()).toEqual([]);
  }
});
