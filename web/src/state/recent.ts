import { useServer } from "@/server/store";

/*
 * The files that were opened last, in this folder and on this computer. The browser keeps them, like
 * the layouts. It is only a list of names, so what is no longer there is left out when it is shown.
 */

export const RECENT = "everydaycad.recent";
const SHOWN = 5;
/** One more than that, as the open file is in it too, and some for files that are gone. */
const KEPT = 12;
const FOLDERS = 20;

/** Newest first. Whatever is kept can be damaged, so only what makes sense is used. */
function read(): [folder: string, names: string[]][] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
    return (Array.isArray(kept) ? kept : []).flatMap((each: unknown) => {
      if (!Array.isArray(each)) return [];
      const [folder, names]: unknown[] = each;
      if (typeof folder !== "string" || !Array.isArray(names)) return [];
      return [[folder, names.filter((name) => typeof name === "string")]];
    });
  } catch {
    return [];
  }
}

const namesIn = (folder: string | null) => read().find(([each]) => each === folder)?.[1] ?? [];

function remember(folder: string, name: string) {
  const names = [name, ...namesIn(folder).filter((each) => each !== name)].slice(0, KEPT);
  const others = read().filter(([each]) => each !== folder);
  try {
    localStorage.setItem(RECENT, JSON.stringify([[folder, names], ...others].slice(0, FOLDERS)));
  } catch {
    // The browser doesn't let us keep anything. Then there are no recent files.
  }
}

/** Remembers every file that opens from now on. Also when the open one gets another name. */
export const rememberFiles = () =>
  useServer.subscribe(({ name, folder }, before) => {
    if (name && folder && name !== before.name) remember(folder, name);
  });

/** The last few that are still there, without the open one. */
export function recentFiles() {
  const { files, folder, name } = useServer.getState();
  return namesIn(folder)
    .filter((each) => each !== name && files?.includes(each))
    .slice(0, SHOWN);
}
