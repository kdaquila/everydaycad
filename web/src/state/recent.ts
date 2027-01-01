import { isDraft } from "@/server/drafts";
import { useServer } from "@/server/store";

/*
 * The files that were opened last on this computer, whatever folder they are in. The browser keeps
 * them, like how the panels are arranged. It is only a list, so a file that is no longer there is left
 * out when it is shown, or says so when it is picked.
 */

export const RECENT = "everydaycad.recent";
const SHOWN = 5;
/** More than that, as the open file is in it too, and some that are gone. */
const KEPT = 40;

export interface RecentFile {
  name: string;
  /** What stands for its folder. */
  folder: string;
  /** What to call that folder. */
  called: string;
}

const isRecent = (each: unknown): each is RecentFile =>
  typeof each === "object" &&
  each !== null &&
  ["name", "folder", "called"].every((key) => typeof Reflect.get(each, key) === "string");

const isSameFile = (a: RecentFile, b: Pick<RecentFile, "name" | "folder">) =>
  a.name === b.name && a.folder === b.folder;

/** Newest first. Whatever is kept can be damaged, so only what makes sense is used. */
function read(): RecentFile[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
    return Array.isArray(kept) ? kept.filter(isRecent) : [];
  } catch {
    return [];
  }
}

function keep(files: RecentFile[]) {
  try {
    localStorage.setItem(RECENT, JSON.stringify(files.slice(0, KEPT)));
  } catch {
    // The browser doesn't let us keep anything. Then there are no recent files.
  }
}

export const forget = (file: Pick<RecentFile, "name" | "folder">) =>
  keep(read().filter((each) => !isSameFile(each, file)));

/** Remembers every file that opens from now on. Also when the open one gets another name. */
export const rememberFiles = () =>
  useServer.subscribe(({ name, file, files, folder, folderName }, before) => {
    if (!name || isDraft(name) || !folder || name === before.name) return;
    // After Save as, the one from before is still there. The page is then on its way to the folder of
    // the copy, and doesn't know yet what is in it.
    const isCopy = files === null;
    const isRenamed = !isCopy && before.name !== null && file !== null && file === before.file;
    if (isRenamed && before.name) forget({ name: before.name, folder });
    const opened = { name, folder, called: folderName ?? "" };
    keep([opened, ...read().filter((each) => !isSameFile(each, opened))]);
  });

/** The last few, without the open one. Those in this folder are only there if they still exist. */
export function recentFiles() {
  const { files, folder, name } = useServer.getState();
  return read()
    .filter((each) =>
      each.folder === folder ? each.name !== name && files?.includes(each.name) : true,
    )
    .slice(0, SHOWN);
}
