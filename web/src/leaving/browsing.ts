import { create } from "zustand";

import { isDraft } from "@/server/drafts";
import { useServer } from "@/server/store";
import { useImport } from "@/importing/state";
import { isPanelWaiting } from "@/saving/panels";
import { isAdding } from "@/sketch/adding";
import { askToSave } from "@/state/askToSave";
import { fileNameProblem, fullName, saveAs, shortName } from "@/state/file";
import { say, useWindow } from "@/state/window";

import {
  giveUp,
  isFile,
  joined,
  type Listing,
  listFolder,
  openPath,
  type Places,
  quickPlaces,
} from "./folders";

/*
 * The window that goes through the folders of this computer: which one it shows, and what happens. It
 * opens files, and gives a draft or a copy its name and place.
 */

export interface Line {
  /** Tells lines apart. A name can't, as the list ignores spaces at its end. */
  id: string;
  name: string;
  isFolder: boolean;
}

interface Browsing {
  /** The name for the draft or the copy that is being saved. Without one, this opens files. */
  called: string | undefined;
  /** Whether it still has the name that it started with. That one is taken, which is no news yet. */
  isUntouched: boolean;
  places: Places;
  /** Stays until the next folder is there. */
  listing: Listing | undefined;
  lines: Line[];
  text: string;
  /** The id of the line that Enter opens. */
  chosen: string;
  problem: string | undefined;
  busy: string | undefined;
}

const start: Browsing = {
  called: undefined,
  isUntouched: true,
  places: { usual: [], recent: [] },
  listing: undefined,
  lines: [],
  text: "",
  chosen: "",
  problem: undefined,
  busy: undefined,
};

export const useBrowsing = create<Browsing>(() => start);
const { getState: get, setState: set } = useBrowsing;

/** Only the last thing that was asked for counts. */
let asked = 0;

async function wait<T>(busy: string, ask: () => Promise<T>): Promise<T | undefined> {
  giveUp(); // A file that was still being opened.
  asked += 1;
  const mine = asked;
  set({ busy, problem: undefined });
  const answer = await ask();
  if (mine !== asked) return undefined;
  set({ busy: undefined });
  return answer;
}

/** Shows this folder, with the line of the folder that someone came from ready. */
export async function browseTo(path: string, from?: string) {
  const answer = await wait(`Looking in ${path}…`, () => listFolder(path));
  if (answer?.kind === "refused") set({ problem: answer.problem });
  if (answer?.kind !== "lists") return;
  const lines = [
    ...answer.folders.map((name, at) => ({ id: `folder ${at}`, name, isFolder: true })),
    ...answer.files.map((name, at) => ({ id: `file ${at}`, name, isFolder: false })),
  ];
  const old = lines.find((line) => line.isFolder && joined(answer.path, line.name) === from);
  set({ listing: answer, lines, text: "", chosen: (old ?? lines[0])?.id ?? "" });
}

export function browseUp() {
  const { listing } = get();
  if (listing?.up) void browseTo(listing.up, listing.path);
}

async function open(path: string) {
  const problem = await wait(`Opening ${path}…`, () => openPath(path));
  if (problem) set({ problem });
}

export function openLine({ name, isFolder }: Line) {
  const { listing } = get();
  if (!listing) return;
  const path = joined(listing.path, name);
  if (!isFolder && get().called !== undefined) {
    callIt(shortName(name));
    return;
  }
  void (isFolder ? browseTo(path) : open(path));
}

export function openTyped(path: string) {
  if (!isFile(path)) void browseTo(path);
  else if (get().called === undefined) void open(path);
  else {
    const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
    callIt(shortName(path.slice(at)));
    void browseTo(path.slice(0, at));
  }
}

export function openThisFolder() {
  const { listing } = get();
  if (listing) void open(listing.path);
}

// Saving a draft or a copy

export const callIt = (called: string) => set({ called, isUntouched: false, problem: undefined });

/** What is wrong with the name, in the folder that is shown. */
export function whyNotCalled({ called = "", lines } = get()) {
  return fileNameProblem(
    called,
    lines.filter((line) => !line.isFolder).map(({ name }) => name),
  );
}

/** Whether something isn't in the file yet, as the server or the engine is still at it. */
const isAtWork = () =>
  isAdding() || isPanelWaiting() || useImport.getState().draft?.isReading === true;

/** Going on in the copy connects anew, which would drop what is still on its way. So that comes first. */
async function copyTo(path: string, name: string) {
  while (isAtWork()) await new Promise((resolve) => setTimeout(resolve, 50));
  // The panel for an import can be open, and its file is beside ours already.
  const imported = useImport.getState().draft?.found?.name;
  return saveAs(path, name, imported ? [imported] : []);
}

export async function saveHere() {
  const { listing, called = "", busy } = get();
  if (!listing || busy) return;
  const problem = whyNotCalled();
  if (problem) {
    set({ problem });
    return;
  }
  const name = fullName(called);
  const isCopy = !isDraft(useServer.getState().name);
  const saving = isCopy
    ? copyTo(listing.path, name)
    : useServer.getState().saveDraft(listing.path, name);
  // The window closes as soon as the draft is a file. See `askToSave`.
  const whyNot = await wait(`Saving ${called}…`, () => saving);
  if (whyNot) {
    set({ problem: whyNot });
    return;
  }
  // Someone can have closed the window meanwhile.
  const failed = await saving;
  if (!failed && useWindow.getState().fileDialog === "saveAs")
    useWindow.setState({ fileDialog: undefined });
  say(failed ?? saidAfter(shortName(name), isCopy));
}

const saidAfter = (called: string, isCopy: boolean) =>
  isCopy
    ? `Saved as ${called}, in ${useServer.getState().folderPath}. You work in that file now. The one from before stays as it was.`
    : `Saved as ${called}. That file saves by itself from now on.`;

/** Asks where to make a copy of the open file. A draft is just saved. */
export function startSaveAs() {
  if (isDraft(useServer.getState().name)) void askToSave();
  else useWindow.setState({ fileDialog: "saveAs" });
}

/** Opens the window to look for a file. */
export const startBrowsing = () => useWindow.setState({ fileDialog: "elsewhere" });

/** At the folder that this page works in. */
function begin(called?: string) {
  set({ ...start, called }, true);
  const here = useServer.getState().folderPath;
  if (here) void browseTo(here);
  const before = asked;
  void quickPlaces().then((places) => {
    set({ places });
    const [first] = places.usual;
    if (!here && first && asked === before) void browseTo(first.path);
  });
}

const isBrowsing = (dialog?: string) =>
  dialog === "elsewhere" || dialog === "save" || dialog === "saveAs";

useWindow.subscribe(({ fileDialog: now }, { fileDialog: before }) => {
  if (now === before) return;
  if (isBrowsing(before)) {
    // Closing the window also stops what was still being opened. A draft can still get saved.
    asked += 1;
    giveUp();
  }
  if (now === "elsewhere") begin();
  if (now === "save") begin("");
  if (now === "saveAs") begin(shortName(useServer.getState().name ?? ""));
});
