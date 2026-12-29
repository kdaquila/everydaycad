import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { startBrowsing } from "@/leaving/browsing";
import { browser, isPath, joined, pathOf } from "@/leaving/folders";
import { useServer } from "@/server/store";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { FileDialog } from "./FileDialog";

const { leave } = useServer.getState();
const user = userEvent.setup({ delay: null });

/** What is on the pretended disk, and what the page asked for. */
const DISK: Record<string, { up: string | null; folders?: string[]; files?: string[] }> = {
  "C:\\": { up: null, folders: ["cad", "empty"] },
  "C:\\cad": { up: "C:\\", folders: ["old", "räder & #1"], files: ["Lid.ecad.json"] },
  "C:\\cad\\räder & #1": { up: "C:\\cad", files: ["axle.ecad.json", "wheel.ecad.json"] },
  "C:\\empty": { up: "C:\\" },
};
const PLACES = {
  usual: [{ name: "C:", path: "C:\\" }],
  recent: [{ name: "gone", path: "D:\\gone" }],
};
let asked: string[];
/** Answers to these wait until the test lets them go on. */
let held: Map<string, () => void>;
const hold = new Set<string>();

function answer(address: string, path: string): object {
  if (address === "/folders/places") return PLACES;
  if (address === "/folders/open") {
    const file = path.endsWith(".ecad.json") ? path.split("\\").pop() : null;
    return { kind: "opens", folder: { id: "1a2b", name: "there" }, file };
  }
  const found = DISK[path];
  if (!found) return { kind: "refused", problem: `The folder ${path} can't be found.` };
  return { kind: "lists", path, folders: [], files: [], isCut: false, ...found };
}

beforeEach(() => {
  asked = [];
  held = new Map();
  hold.clear();
  openForTest();
  useWindow.setState(startingWindow(1366));
  useServer.setState({ folderPath: "C:\\cad", leave: (_, go) => go() });
  vi.stubGlobal("fetch", async (address: string, { body }: RequestInit) => {
    const path = typeof body === "string" ? body : "";
    if (address !== "/folders/places") asked.push(`${address.slice(9)} ${path}`);
    if (hold.has(path)) await new Promise<void>((go) => held.set(path, go));
    return Response.json(answer(address, path));
  });
  vi.spyOn(browser, "load").mockReturnValue();
  render(<FileDialog />);
});
afterEach(() => {
  cleanup();
  useServer.setState({ leave });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const lines = () => screen.queryAllByRole("option").map((line) => line.textContent);
const shows = (...names: string[]) => waitFor(() => expect(lines()).toEqual(names));
const press = (name: string) => user.click(screen.getByRole("button", { name }));

async function start() {
  act(startBrowsing);
  await shows("old", "räder & #1", "Lid");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("combobox")));
}

test("goes through folders with the keyboard, and opens a file", async () => {
  await start();
  await user.keyboard("{ArrowDown}{Enter}");
  await shows("axle", "wheel");
  // Up again, where the folder it came from is ready.
  await user.keyboard("{Backspace}");
  await shows("old", "räder & #1", "Lid");
  await user.keyboard("{Enter}");
  await shows("axle", "wheel");

  await user.keyboard("WHE");
  await shows("wheel");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(browser.load).toHaveBeenCalledOnce());
  expect(browser.load).toHaveBeenCalledWith("/?folder=1a2b#file=wheel.ecad.json");
  expect(asked.at(-1)).toBe("open C:\\cad\\räder & #1\\wheel.ecad.json");
  expect(useWindow.getState().fileDialog).toBeUndefined();
});

test("goes to places and up with buttons, and works in a folder without files", async () => {
  await start();
  await press("C:");
  await shows("cad", "empty");
  await press("Up one folder"); // There is nothing above.
  await user.keyboard("{ArrowDown}{Enter}");
  expect(
    await screen.findByText("There are no folders or EverydayCAD files in here."),
  ).toBeDefined();
  await press("Up one folder");
  await shows("cad", "empty");

  // Enter on a button is for the button, and not for the list.
  act(() => screen.getByRole("button", { name: "Work in this folder" }).focus());
  await user.keyboard("{Enter}");
  await waitFor(() => expect(browser.load).toHaveBeenCalledWith("/?folder=1a2b"));
  expect(asked.at(-1)).toBe("open C:\\");
});

test("goes to a path that is pasted, and stays where it was when that doesn't work", async () => {
  await start();
  await press("gone");
  expect(await screen.findByText("The folder D:\\gone can't be found.")).toBeDefined();
  await shows("old", "räder & #1", "Lid");

  await user.paste(' "C:\\empty" ');
  await shows("Go to C:\\empty");
  expect(screen.queryByText("The folder D:\\gone can't be found.")).toBeNull();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(asked.at(-1)).toBe("list C:\\empty"));
  await shows();

  await user.paste("C:\\cad\\Lid.ecad.json");
  await shows("Open C:\\cad\\Lid.ecad.json");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(asked.at(-1)).toBe("open C:\\cad\\Lid.ecad.json"));
});

test("only the last thing that was asked for counts", async () => {
  await start();
  hold.add("C:\\").add("C:\\cad\\Lid.ecad.json");
  await press("C:");
  expect(await screen.findByText("Looking in C:\\…")).toBeDefined();
  await user.click(screen.getByRole("option", { name: "räder & #1" }));
  await shows("axle", "wheel");
  await act(async () => held.get("C:\\")?.());
  await shows("axle", "wheel");

  // Closing the window gives up on a file that is slow to open.
  await user.paste("C:\\cad\\Lid.ecad.json");
  await user.keyboard("{Enter}");
  expect(await screen.findByText("Opening C:\\cad\\Lid.ecad.json…")).toBeDefined();
  await user.keyboard("{Escape}");
  expect(useWindow.getState().fileDialog).toBeUndefined();
  await act(async () => held.get("C:\\cad\\Lid.ecad.json")?.());
  expect(browser.load).not.toHaveBeenCalled();
});

test("tells paths from names", () => {
  for (const text of ["C:\\a", "c:/a", "/home", "~/a", "\\\\nas\\cad", '"C:\\a b"'])
    expect([text, isPath(text)]).toEqual([text, true]);
  for (const text of ["", "lid", "räder & #1", "a/b"])
    expect([text, isPath(text)]).toEqual([text, false]);
  expect(pathOf(' "C:\\a b" ')).toBe("C:\\a b");
  expect(pathOf("d:")).toBe("d:\\");
  expect([
    joined("/", "a"),
    joined("/a", "b\\c"),
    joined("C:\\", "a"),
    joined("C:\\a", "b"),
  ]).toEqual(["/a", "/a/b\\c", "C:\\a", "C:\\a\\b"]);
});
