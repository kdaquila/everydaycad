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
import {
  isPicture,
  keepPicture,
  type Kind,
  kindIn,
  kindsHere,
  lastPicture,
  nextName,
  sendPicture,
  withoutEnding,
} from "./pictures";

/*
 * The window that goes through the folders of this computer: which one it shows, and what happens. It
 * opens files, and gives a draft, a copy or the picture of a snapshot its name and place.
 */

export interface Line {
  /** Tells lines apart. A name can't, as the list ignores spaces at its end. */
  id: string;
  name: string;
  isFolder: boolean;
}

/** The picture of a snapshot that is being saved. */
interface ToSave {
  /** As it showed when the window was opened. */
  picture: HTMLCanvasElement;
  /** What it was made of, to tell its names from those for other files. */
  of: string;
  /** What to call the first one. */
  own: string;
  /** What the last one was called. */
  last: string | undefined;
  /** The types that there are to choose from. */
  kinds: Kind[];
  kind: Kind;
}

interface Browsing {
  /** The name for what is being saved. Without one, this opens files. */
  called: string | undefined;
  /** Whether nobody has typed a name yet. Save as starts with one that is taken, which is no news. */
  isUntouched: boolean;
  /** Without one, it is a draft or a copy. */
  toSave: ToSave | undefined;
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
  toSave: undefined,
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
  const answer = await wait(`Looking in ${path}…`, () => listFolder(path, Boolean(get().toSave)));
  if (answer?.kind === "refused") set({ problem: answer.problem });
  if (answer?.kind !== "lists") return;
  const lines = [
    ...answer.folders.map((name, at) => ({ id: `folder ${at}`, name, isFolder: true })),
    ...answer.files.map((name, at) => ({ id: `file ${at}`, name, isFolder: false })),
  ];
  const old = lines.find((line) => line.isFolder && joined(answer.path, line.name) === from);
  set({ listing: answer, lines, text: "", chosen: (old ?? lines[0])?.id ?? "" });
  offerName();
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
    callIt(get().toSave ? name : shortName(name));
    return;
  }
  void (isFolder ? browseTo(path) : open(path));
}

/** Whether this path leads to a file of the kind that the window is for. */
export const isFileHere = (path: string) => (get().toSave ? isPicture(path) : isFile(path));

export function openTyped(path: string) {
  if (!isFileHere(path)) void browseTo(path);
  else if (get().called === undefined) void open(path);
  else {
    const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
    const name = path.slice(at);
    callIt(get().toSave ? name : shortName(name));
    void browseTo(path.slice(0, at));
  }
}

export function openThisFolder() {
  const { listing } = get();
  if (listing) void open(listing.path);
}

// Saving a draft, a copy or a picture

export const callIt = (called: string) => set({ called, isUntouched: false, problem: undefined });

const filesIn = (lines: Line[]) => lines.filter((line) => !line.isFolder).map(({ name }) => name);

/** What is wrong with the name, in the folder that is shown. */
export function whyNotCalled({ called = "", lines, toSave } = get()) {
  return fileNameProblem(called, filesIn(lines), toSave ? pictureName : fullName);
}

/** The next name that is free in this folder, until someone types another one. */
function offerName() {
  const { toSave, isUntouched, lines } = get();
  if (toSave && isUntouched) set({ called: nextName(toSave.own, toSave.last, filesIn(lines)) });
}

/** The type of the picture. An ending that someone types counts more than what was chosen before. */
export function kindNow({ toSave, called = "" } = get()): Kind {
  const typed = kindIn(called);
  return typed && toSave?.kinds.includes(typed) ? typed : (toSave?.kind ?? "png");
}

export function chooseKind(kind: Kind) {
  const { toSave, called = "" } = get();
  if (!toSave) return;
  keepPicture({ kind });
  const name = kindIn(called) ? withoutEnding(called.trim()) : called;
  set({ toSave: { ...toSave, kind }, called: name, problem: undefined });
}

/** With the ending, also when that was typed. */
function pictureName(typed: string) {
  const kind = kindNow();
  const name = typed.trim();
  return kindIn(name) === kind ? name : `${name}.${kind}`;
}

async function savePicture({ picture, of }: ToSave, folder: string, called: string) {
  const name = pictureName(called);
  const kind = kindNow();
  const saving = sendPicture(folder, name, picture, kind);
  await wait(`Saving ${name}…`, () => saving);
  // Someone can have closed the window meanwhile. It is saved all the same, or not.
  const answer = await saving;
  const isOpen = get().toSave?.picture === picture;
  if (answer.kind === "refused") {
    if (!isOpen) say(answer.problem);
    // Something else has put it there since, so it goes in the list, and the next name is offered.
    else if (answer.isTaken) {
      const line = { id: `taken ${name}`, name, isFolder: false };
      if (get().listing?.path === folder) set({ lines: [...get().lines, line] });
      offerName();
    }
    if (isOpen) set({ problem: answer.problem });
    return;
  }
  keepPicture({ folder: answer.path, kind, name: withoutEnding(name), of });
  if (isOpen) useWindow.setState({ fileDialog: undefined });
  say(`Saved the picture as ${name}, in ${answer.path}.`);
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
  const { listing, called = "", busy, toSave } = get();
  if (!listing || busy) return;
  const problem = whyNotCalled();
  if (problem) {
    set({ problem });
    return;
  }
  if (toSave) {
    await savePicture(toSave, listing.path, called);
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

/** Asks where to save this picture of the open file. `own` is what to call the first one. */
export function startSavingPicture(picture: HTMLCanvasElement, own: string) {
  const { folder, name } = useServer.getState();
  const of = `${folder}/${name}`;
  const last = lastPicture();
  const kinds = kindsHere();
  const toSave = {
    picture,
    of,
    own,
    last: last.of === of ? last.name : undefined,
    kinds,
    kind: kinds.includes(last.kind) ? last.kind : "png",
  } as const;
  set({ ...start, called: "", toSave }, true);
  useWindow.setState({ fileDialog: "picture" });
}

/** At the folder that this page works in, or at this one if it is still there. */
function begin(called?: string, toSave?: ToSave, folder?: string) {
  set({ ...start, called, toSave }, true);
  const here = useServer.getState().folderPath;
  if (folder && folder !== here)
    void browseTo(folder).then(() => {
      const { listing, busy, toSave: now } = get();
      // Its type can have been chosen meanwhile.
      if (here && now?.picture === toSave?.picture && !listing && !busy) void browseTo(here);
    });
  else if (here) void browseTo(here);
  const before = asked;
  void quickPlaces().then((places) => {
    set({ places });
    const [first] = places.usual;
    if (!here && first && asked === before) void browseTo(first.path);
  });
}

const isBrowsing = (dialog?: string) =>
  dialog === "elsewhere" || dialog === "save" || dialog === "saveAs" || dialog === "picture";

useWindow.subscribe(({ fileDialog: now }, { fileDialog: before }) => {
  if (now === before) return;
  if (isBrowsing(before)) {
    // Closing the window also stops what was still being opened. A draft can still get saved.
    asked += 1;
    giveUp();
    if (before === "picture") set({ toSave: undefined });
  }
  if (now === "picture") begin("", get().toSave, lastPicture().folder);
  if (now === "elsewhere") begin();
  if (now === "save") begin("");
  if (now === "saveAs") begin(shortName(useServer.getState().name ?? ""));
});
