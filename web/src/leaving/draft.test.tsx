import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { putImport } from "@/importing/mode";
import { DRAFT } from "@/server/drafts";
import { useServer } from "@/server/store";
import { useImport } from "@/importing/state";
import { waitFor as waitForWork } from "@/sketch/adding";
import { newFile } from "@/state/edits";
import {
  addVariable,
  canUndo,
  hasUnsavedDraft,
  openFile,
  saveAs as makeCopy,
  undo,
} from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { showPanel, startingWindow, useWindow } from "@/state/window";

import { browser } from "./folders";
import { showFile } from "./moves";

/* A draft in the window: how it is saved, and that nothing takes its place without asking. Save as
 * uses the same window. */

const { open, change, leave, saveDraft, saveCopy } = useServer.getState();
const user = userEvent.setup({ delay: null });
const opened = vi.fn<(name: string) => void>();
/** What the server says to saving. Without a reason not to, the draft is a file after it. */
const saved = vi.fn<(path: string, to: string) => string | undefined>();
let folderAfter: string;
let fetched: string[];

beforeEach(() => {
  opened.mockReset();
  saved.mockReset();
  folderAfter = "folder";
  fetched = [];
  openForTest();
  useWindow.setState(startingWindow(1366));
  useServer.setState({
    name: `${DRAFT}1`,
    folderPath: "C:\\cad",
    files: ["lid.ecad.json"],
    open: opened,
    change: (file) => useServer.setState({ file }),
    leave: (_, go) => go(),
    saveDraft: async (path, to) => {
      const whyNot = saved(path, to);
      if (!whyNot) useServer.setState({ name: to, folder: folderAfter, folderPath: path });
      return whyNot;
    },
  });
  vi.stubGlobal("fetch", async (address: string) => {
    fetched.push(address);
    if (address.startsWith("/imports")) return new Response("It is empty.", { status: 400 });
    return Response.json(
      address === "/folders/places"
        ? { usual: [], recent: [] }
        : {
            kind: "lists",
            path: "C:\\cad",
            up: null,
            folders: ["old"],
            files: ["lid.ecad.json"],
            isCut: false,
          },
    );
  });
  vi.spyOn(browser, "load").mockReturnValue();
  render(<App />);
});
afterEach(() => {
  cleanup();
  useServer.setState({ open, change, leave, saveDraft, saveCopy });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const draw = () => act(() => addVariable({ name: "wall", value: 3 }));
const press = (name: string) => user.click(screen.getByRole("button", { name }));
const window = () => screen.queryByRole("dialog", { name: "Save draft" });
const asks = () => screen.queryByRole("dialog", { name: "The draft isn't saved" });
/** Fills in the window. The list of files comes a moment after it. */
async function saveAs(name: string) {
  const field = await screen.findByLabelText("File name");
  await screen.findByRole("option", { name: "old" });
  await user.clear(field);
  await user.type(field, `${name}{Enter}`);
}

test("saves with a name, in the folder that is shown, and undo goes on", async () => {
  expect(document.title).toBe("Unsaved draft - EverydayCAD");
  expect(screen.queryByText("Saved")).toBeNull();
  draw();
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("File name")));
  await saveAs("LID");
  expect(within(window()!).getByText("There's already a file with this name.")).toBeDefined();
  expect(saved).not.toHaveBeenCalled();

  // Another program can take the name after the list was made.
  saved.mockReturnValueOnce("There's already a file named box.");
  await saveAs("box");
  expect(await screen.findByText("There's already a file named box.")).toBeDefined();
  expect(hasUnsavedDraft()).toBe(true);

  await saveAs("box 2");
  await waitFor(() => expect(window()).toBeNull());
  expect(saved).toHaveBeenLastCalledWith("C:\\cad", "box 2.ecad.json");
  expect(screen.getByText("Saved")).toBeDefined();
  expect(canUndo()).toBe(true);
  act(() => void undo());
  expect(openFile()?.variables).toEqual([]);
});

test("an empty draft makes way without a question", async () => {
  await act(async () => showFile("lid.ecad.json"));
  expect(asks()).toBeNull();
  expect(opened).toHaveBeenCalledExactlyOnceWith("lid.ecad.json");
});

test("one with work in it asks before another file opens", async () => {
  draw();
  const stayed = vi.fn<() => void>();
  await act(async () => showFile("lid.ecad.json", stayed));
  await press("Stay here");
  expect(stayed).toHaveBeenCalledOnce();
  expect(opened).not.toHaveBeenCalled();
  expect(hasUnsavedDraft()).toBe(true);

  // Closing the window for saving is staying too.
  await act(async () => showFile("lid.ecad.json", stayed));
  await press("Save it first");
  await screen.findByLabelText("File name");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(stayed).toHaveBeenCalledTimes(2));
  expect(opened).not.toHaveBeenCalled();

  await act(async () => showFile("lid.ecad.json"));
  await press("Save it first");
  await saveAs("box");
  await waitFor(() => expect(opened).toHaveBeenCalledExactlyOnceWith("lid.ecad.json"));
});

test("a draft saved in another folder first still goes to the file that was picked", async () => {
  draw();
  folderAfter = "elsewhere";
  await act(async () => showFile("lid.ecad.json"));
  await press("Save it first");
  await saveAs("box");
  await waitFor(() =>
    expect(browser.load).toHaveBeenCalledExactlyOnceWith("/?folder=folder#file=lid.ecad.json"),
  );
  expect(opened).not.toHaveBeenCalled();
});

test("a new draft throws the old one away only when told to", async () => {
  draw();
  act(() => runCommand(commandOf("newFile")));
  expect(hasUnsavedDraft()).toBe(true);
  await press("Throw it away");
  await waitFor(() => expect(openFile()).toEqual(newFile("Document 1")));
  act(() => void undo());
  expect(hasUnsavedDraft()).toBe(true);
});

test("a draft that is thrown away comes back if the other file doesn't open", async () => {
  opened.mockImplementation((name) => useServer.setState({ opening: name }));
  draw();
  await act(async () => showFile("lid.ecad.json"));
  await press("Throw it away");
  await waitFor(() => expect(opened).toHaveBeenCalledOnce());
  expect(hasUnsavedDraft()).toBe(false);
  await act(async () => {
    useServer.setState({ opening: null });
    useServer.setState({
      notice: {
        kind: "failed",
        doing: "open",
        name: "lid.ecad.json",
        problems: [{ where: "", message: "Update EverydayCAD to open it." }],
      },
    });
  });
  expect(hasUnsavedDraft()).toBe(true);
  expect(screen.getByText(/your draft is back\. Update EverydayCAD to open it\./)).toBeDefined();
});

const says = () => screen.queryByRole("dialog", { name: "EverydayCAD was updated" })?.textContent;

test("after an update, a draft is only called safe while the server has it", () => {
  draw();
  act(() => useServer.setState({ isOutdated: true, saved: true, connection: "lost" }));
  expect(says()).toBeUndefined();
  expect(screen.getAllByText(/Leave this page open to keep it/)).not.toEqual([]);
  act(() => useServer.setState({ connection: "connected" }));
  expect(says()).toContain("Your draft will still be here.");
  act(() => useServer.setState({ isOutdated: false }));
});

test("a new draft says so when an older one with work in it opens instead", async () => {
  opened.mockImplementation((name) => useServer.setState({ opening: name }));
  act(() => useServer.setState({ name: "box.ecad.json" }));
  act(() => runCommand(commandOf("newFile")));
  expect(opened).toHaveBeenCalledExactlyOnceWith(DRAFT);
  const older = newFile("Document 1");
  older.variables.push({ name: "wall", value: 3 });
  act(() => {
    // The store looks whether something is held here, and wants nothing meanwhile.
    useServer.setState({ opening: null });
    useServer.setState({ opening: `${DRAFT}1` });
    useServer.setState({ name: `${DRAFT}1`, file: older });
  });
  expect(await screen.findByText(/This draft was still open/)).toBeDefined();
});

test("importing a STEP file offers to save the draft first, and then goes on", async () => {
  const file = new File(["solid"], "motor.step");
  act(() => void putImport(file));
  expect(await screen.findByText(/The file is kept in a folder beside yours/)).toBeDefined();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(window()).toBeNull());
  expect(fetched).not.toContain("/imports?name=motor.step&folder=folder");

  act(() => void putImport(file));
  await saveAs("box");
  await waitFor(() => expect(fetched).toContain("/imports?name=motor.step&folder=folder"));
  expect(await screen.findByText("It is empty.")).toBeDefined();
});

const SAVE_AS = "{Control>}{Shift>}s{/Shift}{/Control}";

test("Save as starts with the open file, refuses a name that is taken, and goes on in the copy", async () => {
  const copied = vi.fn<typeof saveCopy>(async (path, to) => {
    useServer.setState({ name: to, folder: "elsewhere", folderPath: path, files: null });
    return undefined;
  });
  act(() => useServer.setState({ name: "lid.ecad.json", saveCopy: copied }));
  draw();
  act(() => showPanel("variables"));
  // What is typed goes in the file first, without leaving the field.
  await user.clear(screen.getByLabelText("Value of wall"));
  await user.keyboard(`7${SAVE_AS}`);
  expect(openFile()?.variables).toEqual([{ name: "wall", value: 7 }]);
  const dialog = await screen.findByRole("dialog", { name: "Save as" });
  const field = await within(dialog).findByLabelText("File name");
  await screen.findByRole("option", { name: "old" });
  expect(field).toHaveProperty("value", "lid");
  expect(within(dialog).queryByText(/already a file/)).toBeNull();
  await user.type(field, "{Enter}");
  expect(within(dialog).getByText("There's already a file with this name.")).toBeDefined();
  expect(copied).not.toHaveBeenCalled();

  await saveAs("lid 2");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Save as" })).toBeNull());
  expect(copied).toHaveBeenCalledExactlyOnceWith("C:\\cad", "lid 2.ecad.json", []);
  expect(useWindow.getState().notice).toContain("The one from before stays as it was.");
  expect(canUndo()).toBe(true);
});

test("Save as brings along what only undoing needs", async () => {
  const copied = vi.fn<typeof saveCopy>(async () => undefined);
  const file = newFile("Document 1");
  file.documents[0]?.steps.push({
    id: "motor",
    name: "Motor",
    kind: "import",
    part: "motor",
    file: "motor-3f9a1c2b.step",
    solid: "motor-1",
  });
  act(() => useServer.setState({ name: "box.ecad.json", file, saveCopy: copied }));
  draw();
  await act(async () => makeCopy("C:\\cad", "box 2.ecad.json"));
  expect(copied).toHaveBeenLastCalledWith("C:\\cad", "box 2.ecad.json", ["motor-3f9a1c2b.step"]);
});

test("Save as for a draft is the same as Save", async () => {
  await user.keyboard(SAVE_AS);
  await screen.findByLabelText("File name");
  expect(window()).not.toBeNull();
});

test("Save as waits for what was just drawn, which the engine still works on", async () => {
  const copied = vi.fn<typeof saveCopy>(async () => undefined);
  act(() => useServer.setState({ name: "box.ecad.json", saveCopy: copied }));
  let finish!: () => void;
  waitForWork(new Promise<void>((resolve) => (finish = resolve)));
  await user.keyboard(SAVE_AS);
  await saveAs("box 2");
  expect(copied).not.toHaveBeenCalled();
  await act(async () => finish());
  await waitFor(() => expect(copied).toHaveBeenCalledOnce());
});

test("Save as takes the file of an open import along, once that is read", async () => {
  const copied = vi.fn<typeof saveCopy>(async () => undefined);
  act(() => useServer.setState({ name: "box.ecad.json", saveCopy: copied }));
  await user.keyboard(SAVE_AS);
  act(() => useImport.setState({ draft: { called: "cube.stl", isReading: true, picks: {} } }));
  await saveAs("box 2");
  expect(copied).not.toHaveBeenCalled();
  const found = { name: "cube-0ac3f565.stl", solids: [], warnings: [] };
  act(() =>
    useImport.setState({ draft: { called: "cube.stl", isReading: false, picks: {}, found } }),
  );
  await waitFor(() => expect(copied).toHaveBeenCalledOnce());
  expect(copied.mock.lastCall?.[2]).toContain("cube-0ac3f565.stl");
  act(() => useImport.setState({ draft: undefined }));
});
