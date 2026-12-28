import { create } from "zustand";

import { useServer } from "@/server/store";
import { useWindow } from "@/state/window";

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

/* The window that goes through the folders of this computer: which one it shows, and what happens. */

export interface Line {
  /** Tells lines apart. A name can't, as the list ignores spaces at its end. */
  id: string;
  name: string;
  isFolder: boolean;
}

interface Browsing {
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
  void (isFolder ? browseTo(path) : open(path));
}

export const openTyped = (path: string) => void (isFile(path) ? open(path) : browseTo(path));

export function openThisFolder() {
  const { listing } = get();
  if (listing) void open(listing.path);
}

/** Opens the window, at the folder that this page works in. */
export function startBrowsing() {
  set(start, true);
  useWindow.setState({ fileDialog: "elsewhere" });
  const here = useServer.getState().folderPath;
  if (here) void browseTo(here);
  const before = asked;
  void quickPlaces().then((places) => {
    set({ places });
    const [first] = places.usual;
    if (!here && first && asked === before) void browseTo(first.path);
  });
}

/** Closing the window also stops what was still being opened. */
useWindow.subscribe((now, before) => {
  if (before.fileDialog !== "elsewhere" || now.fileDialog === "elsewhere") return;
  asked += 1;
  giveUp();
});
