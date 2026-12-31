import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { browser } from "@/leaving/folders";
import { useServer } from "@/server/store";
import { newFile } from "@/state/edits";
import { openForTest } from "@/state/openForTest";
import { RECENT, recentFiles, rememberFiles } from "@/state/recent";
import { startingWindow, useWindow } from "@/state/window";

const { open, rename, leave } = useServer.getState();
const user = userEvent.setup({ delay: null });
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
  useServer.setState({ open, rename, leave });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

  act(() => useServer.setState({ folderName: "pump" }));
  expect(document.title).toBe("test - pump - EverydayCAD");

  act(() => useServer.setState({ name: null, file: null, folderName: null }));

  expect(document.title).toBe("EverydayCAD");
  expect(screen.getByRole("button", { name: "Opening…" })).toBeDefined();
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

/** Another file, as if it was opened. */
const openAs = (name: string) => act(() => useServer.setState({ name, file: newFile(name) }));

test("lists the files that were open before, with their folders", async () => {
  const opened: string[] = [];
  act(() =>
    useServer.setState({
      files: files("test", "a", "b"),
      folderName: "here",
      open: (name) => void opened.push(name),
    }),
  );
  for (const name of files("a", "gone", "b")) openAs(name);
  act(() => useServer.setState({ folder: "another", folderName: "there" }));
  for (const name of files("a", "test")) openAs(name);
  act(() => useServer.setState({ folder: "folder", folderName: "here" }));
  for (const name of files("test")) openAs(name);

  await openMenu("File: test, in the folder here");
  const own = ["Rename file…", "Open file…", "New draft", "Open from another folder…"];
  expect(await lines()).toEqual([
    ...own,
    "test, in there",
    "a, in there",
    "b, in here",
    "a, in here",
  ]);

  const line = screen
    .getAllByRole("menuitem")
    .find(({ textContent }) => textContent === "a, in here");
  if (line) await user.click(line);
  expect(opened).toEqual(files("a"));
});

test("a file with a new name is only listed under that, and damage is left out", () => {
  act(() => useServer.setState({ files: files("test", "b"), folderName: "here" }));
  openAs("a.ecad.json");
  act(() => useServer.setState({ name: "b.ecad.json" }));
  openAs("test.ecad.json");
  act(() => useServer.setState({ folder: "another" }));
  expect(recentFiles().map(({ name }) => name)).toEqual(files("test", "b"));

  for (const damaged of ["{", "7", '[1,["another",["a"]],{"name":3},null]']) {
    localStorage.setItem(RECENT, damaged);
    expect(recentFiles()).toEqual([]);
  }
});

test("after Save as, the file from before is still in the list", () => {
  act(() => useServer.setState({ files: files("test"), folderName: "here" }));
  openAs("a.ecad.json");
  // The page doesn't know yet what is in the folder of the copy.
  act(() => useServer.setState({ name: "b.ecad.json", files: null }));
  act(() => useServer.setState({ files: files("a", "b") }));
  expect(recentFiles().map(({ name }) => name)).toEqual(files("a"));
});

const ELSEWHERE = { kind: "opens", folder: { id: "1a2b", name: "there" }, file: "lid.ecad.json" };
/** What the server says next, and where the page went. */
function answers(...replies: object[]) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (address: string, sent?: { body?: string }) => {
    asked.push([address, sent?.body].filter(Boolean).join(" "));
    return Response.json(replies.shift());
  });
  const went = vi.spyOn(browser, "load").mockReturnValue();
  return { asked, went };
}

/** Opens a file in another folder, by its path. */
async function openElsewhere(path = "/there/lid.ecad.json") {
  await openMenu("File: test");
  await user.click(screen.getByRole("menuitem", { name: "Open from another folder…" }));
  await user.type(await screen.findByRole("combobox"), `${path}{Enter}`);
}
const PLACES = { usual: [], recent: [] };

const startVariable = () =>
  act(() => useWindow.setState({ draft: { name: "wall", value: "", description: "" } }));

test("goes to a file in another folder, once this one is saved and nothing is unfinished", async () => {
  const { asked, went } = answers(PLACES, ELSEWHERE, PLACES, ELSEWHERE);
  const saved: (() => void)[] = [];
  act(() => useServer.setState({ leave: (_, go) => void saved.push(go) }));
  startVariable();
  await openElsewhere();
  await user.click(await screen.findByRole("button", { name: "Stay here" }));
  expect(saved).toEqual([]);
  expect(useWindow.getState().draft?.name).toBe("wall");

  await openElsewhere();
  await user.click(await screen.findByRole("button", { name: "Throw it away" }));
  // Something new was started while the file was still being saved.
  startVariable();
  act(() => saved.shift()?.());
  expect(went).not.toHaveBeenCalled();
  await user.click(await screen.findByRole("button", { name: "Throw it away" }));
  act(() => saved.shift()?.());
  expect(went).toHaveBeenCalledExactlyOnceWith("/?folder=1a2b#file=lid.ecad.json");
  const lid = "/folders/open /there/lid.ecad.json";
  expect(asked).toEqual(["/folders/places", lid, "/folders/places", lid]);
});

test("stays here when that can't be opened, and says why", async () => {
  openAs("lid.ecad.json");
  act(() => useServer.setState({ folder: "another" }));
  openAs("test.ecad.json");
  const { asked, went } = answers(
    { kind: "refused", problem: "It is gone.", isGone: true },
    PLACES,
    { ...ELSEWHERE, folder: { id: "another", name: "here" }, file: "test.ecad.json" },
  );
  await openMenu("File: test");
  await user.click(screen.getByRole("menuitem", { name: "lid" }));
  expect(await screen.findByText("It is gone.")).toBeDefined();
  expect(asked).toEqual(["/folders/folder?file=lid.ecad.json"]);
  expect(recentFiles()).toEqual([]);

  await openElsewhere();
  expect(await screen.findByText("test is open already.")).toBeDefined();
  expect(went).not.toHaveBeenCalled();
});
