import { isPanelOpen } from "@/saving/panels";
import { useServer } from "@/server/store";
import { addressOf } from "@/state/address";
import { leaveFile, shortName } from "@/state/file";
import { forget, type RecentFile } from "@/state/recent";
import { say, useWindow } from "@/state/window";

import { leaveFor } from "./leaving";
import { showFile } from "./moves";

/*
 * Going to another folder, and looking for one. A web page isn't told where a file is that someone
 * picks in the browser's own window. So the app has a window for it, and the server says what is in
 * each folder.
 */

interface Folder {
  id: string;
  name: string;
}
export interface Refused {
  kind: "refused";
  problem: string;
  isGone?: boolean;
  /** Whether there is a file with that name already. */
  isTaken?: boolean;
}
type Reply = { kind: "opens"; folder: Folder; file: string | null } | Refused;

/** What is in one folder. Files are only the ones that EverydayCAD can open, or only pictures. */
export interface Listing {
  kind: "lists";
  path: string;
  /** The folder that this one is in. */
  up: string | null;
  folders: string[];
  files: string[];
  /** Whether there is more than this. */
  isCut: boolean;
}

/** Quick ways to go. */
export type Places = Record<"usual" | "recent", { name: string; path: string }[]>;

/** Loads the page again. In an object, so that tests can replace it. */
export const browser = {
  /** For another folder. */
  load: (address: string) => window.location.assign(address),
  /** With the same draft or file, which the server has. */
  reload() {
    browser.isReloading = true;
    window.location.reload();
  },
  isReloading: false,
};

async function ask<T>(address: string, sent?: RequestInit): Promise<T | Refused> {
  try {
    const reply = await fetch(address, sent);
    if (!reply.ok) return { kind: "refused", problem: await reply.text() };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The server says this.
    return (await reply.json()) as T;
  } catch {
    return {
      kind: "refused",
      problem: "There's no connection to EverydayCAD on this computer right now.",
    };
  }
}

/** Opens it once nothing here is lost by that. Until then, the page stays as it is. */
function goTo(folder: Folder, file: string | null) {
  const { folder: here, name } = useServer.getState();
  if (folder.id === here) {
    if (!file || file === name) say(`${file ? shortName(file) : folder.name} is open already.`);
    else showFile(file);
    return;
  }
  const what = file ? shortName(file) : folder.name;
  const load = () => browser.load(addressOf(folder.id, file));
  const leave = () =>
    leaveFor({
      doing: `Opening ${what}`,
      isOtherFile: true,
      // People can start something else while the file here is still being saved.
      go: () => leaveFile(file ?? folder.name, () => (isPanelOpen() ? leave() : load())),
    });
  leave();
}

/** Only the last one that was asked for counts. */
let asked = 0;

export const giveUp = () => void (asked += 1);

async function goOn(asking: Promise<Reply>): Promise<Reply | undefined> {
  giveUp();
  const mine = asked;
  const reply = await asking;
  if (mine !== asked) return undefined;
  if (reply.kind === "opens") {
    if (useWindow.getState().fileDialog === "elsewhere")
      useWindow.setState({ fileDialog: undefined });
    goTo(reply.folder, reply.file);
  }
  return reply;
}

/** Paths go in the body, as addresses end up in more places. */
export const send = <T>(address: string, body: string | FormData = "") =>
  ask<T>(address, { method: "POST", body });

export const listFolder = (path: string, isForPictures = false) =>
  send<Listing>(`/folders/list${isForPictures ? "?for=pictures" : ""}`, path);

export async function quickPlaces(): Promise<Places> {
  const places = await send<Places & { kind: "places" }>("/folders/places");
  return places.kind === "refused" ? { usual: [], recent: [] } : places;
}

/** Opens a file or a folder anywhere on this computer. Gives back why it didn't work, if it didn't. */
export async function openPath(path: string) {
  const reply = await goOn(send<Reply>("/folders/open", path));
  return reply?.kind === "refused" ? reply.problem : undefined;
}

/** Whether this text is for a path, and not for a name. */
export const isPath = (text: string) => /^\s*("|[/\\~]|[a-z]:)/i.test(text);

/** Windows copies a path with quotes around it, and a drive is often typed without its slash. */
export const pathOf = (text: string) =>
  text
    .trim()
    .replace(/^"(.*?)"?$/, "$1")
    .replace(/^[a-z]:$/i, "$&\\");

export const isFile = (path: string) => /\.ecad\.json$/i.test(path);

export function joined(folder: string, name: string) {
  const between = folder.startsWith("/") ? "/" : "\\";
  return folder.endsWith(between) ? folder + name : folder + between + name;
}

export async function openRecent({ name, folder }: RecentFile) {
  if (folder === useServer.getState().folder) {
    showFile(name);
    return;
  }
  const reply = await goOn(ask<Reply>(`/folders/${folder}?file=${encodeURIComponent(name)}`));
  if (reply?.kind !== "refused") return;
  say(reply.problem);
  if (reply.isGone) forget({ name, folder });
}
