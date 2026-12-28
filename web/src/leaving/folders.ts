import { inFolder } from "@/server/inFolder";
import { useServer } from "@/server/store";
import { addressOf } from "@/state/address";
import { leaveFile, shortName } from "@/state/file";
import { forget, type RecentFile } from "@/state/recent";
import { say, useWindow } from "@/state/window";

import { leaveFor } from "./leaving";
import { isUnfinished, showFile } from "./moves";

/*
 * Going to a file in another folder. A web page isn't told where a file is that someone picks in the
 * browser's own window. So the server opens the system's window, and says which one was picked.
 */

interface Folder {
  id: string;
  name: string;
}
type Reply =
  | { kind: "opens"; folder: Folder; file: string | null }
  | { kind: "closed" }
  /** This computer can't show such a window, so the path has to be typed. */
  | { kind: "no_window" }
  | { kind: "refused"; problem: string; isGone?: boolean };

/** Loads the page again, for another folder. In an object, so that tests can replace it. */
export const browser = { load: (address: string) => window.location.assign(address) };

async function ask(address: string, sent?: RequestInit): Promise<Reply> {
  try {
    const reply = await fetch(address, sent);
    if (!reply.ok) return { kind: "refused", problem: await reply.text() };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The server says this.
    return (await reply.json()) as Reply;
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
      go: () => leaveFile(file ?? folder.name, () => (isUnfinished() ? leave() : load())),
    });
  leave();
}

/** Only the last one that was asked for counts. */
let asked = 0;

async function goOn(asking: Promise<Reply>): Promise<Reply | undefined> {
  asked += 1;
  const mine = asked;
  const reply = await asking;
  if (mine !== asked) return undefined;
  if (reply.kind === "opens") goTo(reply.folder, reply.file);
  return reply;
}

/** Lets someone pick a file anywhere on this computer. */
export async function pickElsewhere() {
  useWindow.setState({ fileDialog: undefined });
  say("Pick a file in the window that opens now.");
  const reply = await goOn(ask(inFolder("/folders/pick"), { method: "POST" }));
  if (reply?.kind === "closed") say("");
  else if (reply?.kind === "refused") say(reply.problem);
  else if (reply?.kind === "no_window") useWindow.setState({ fileDialog: "elsewhere" });
}

/** Where there is no such window. Gives back why it didn't work, if it didn't. */
export async function openTyped(path: string) {
  const reply = await goOn(ask("/folders/typed", { method: "POST", body: path }));
  return reply?.kind === "refused" ? reply.problem : undefined;
}

export async function openRecent({ name, folder }: RecentFile) {
  if (folder === useServer.getState().folder) {
    showFile(name);
    return;
  }
  const reply = await goOn(ask(`/folders/${folder}?file=${encodeURIComponent(name)}`));
  if (reply?.kind !== "refused") return;
  say(reply.problem);
  if (reply.isGone) forget({ name, folder });
}
