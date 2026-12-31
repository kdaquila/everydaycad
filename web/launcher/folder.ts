/** Works out what to open from what was typed after `npm start` or `npx everydaycad`. */

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const SUFFIX = ".ecad.json";

export interface Start {
  folder: string;
  /** The file to show, if that was typed. */
  file?: string;
}

/** `from` is the folder that it was typed in, and `command` is what an example starts with. */
export function whatToOpen(typed: string | undefined, from: string, command: string): Start {
  const example = `Say which folder your files are in, such as: ${command} C:\\my\\folder`;
  if (!typed) return { folder: ownFolder(example) };
  if (typed.startsWith("-"))
    throw new Error(`There is no option ${typed}, only --help and --version.`);
  const full = path.resolve(from, typed);
  const found = statSync(full, { throwIfNoEntry: false });
  if (found?.isDirectory()) return { folder: full };
  const folder = path.dirname(full);
  const file = found ? nameIn(folder, path.basename(full)) : full;
  const isOurs = file.endsWith(SUFFIX);
  if (found?.isFile() && isOurs) return { folder, file };
  if (found) throw new Error(`${full} isn't a folder, or a file that ends in ${SUFFIX}.`);
  const kind = isOurs ? "file" : "folder";
  throw new Error(`There is no ${kind} ${full}. Make it first, or check its name.`);
}

/** Its name as it is in the folder, as Windows also finds it with other capitals. */
function nameIn(folder: string, typed: string): string {
  const names = readdirSync(folder);
  const isSame = (name: string) => name.toLowerCase() === typed.toLowerCase();
  return names.includes(typed) ? typed : (names.find(isSame) ?? typed);
}

/** The part of the page's address that opens this file, as in `address.ts`. */
export const addressOf = ({ file }: Start) => (file ? `/#${new URLSearchParams({ file })}` : "");

/** The one for people who don't say where their files are. It is made the first time. */
function ownFolder(example: string): string {
  const documents = documentsFolder();
  // Not the folder that this was typed in, as that can be anything, such as someone's code.
  if (!documents) throw new Error(`Your Documents folder can't be found. ${example}`);
  const folder = path.join(documents, "EverydayCAD");
  try {
    mkdirSync(folder, { recursive: true });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`The folder ${folder} can't be made: ${why}. ${example}`, { cause: error });
  }
  return folder;
}

/** Set EVERYDAYCAD_DOCUMENTS to use another folder in its place, as the tests do. */
export function documentsFolder(env = process.env, home = homedir()): string | undefined {
  if (env.EVERYDAYCAD_DOCUMENTS) return path.resolve(env.EVERYDAYCAD_DOCUMENTS);
  return process.platform === "win32" ? askWindows(env) : (readXdg(env, home) ?? home);
}

/** OneDrive and people move it, so only Windows knows where it is. */
function askWindows({ SystemRoot = "C:\\Windows" }: NodeJS.ProcessEnv): string | undefined {
  const powershell = "System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  // DoNotVerify also gives a folder that isn't there yet.
  const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
    [Environment]::GetFolderPath('MyDocuments', 'DoNotVerify')`;
  try {
    const answer = execFileSync(
      path.join(SystemRoot, powershell),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    );
    const found = answer.replace("\uFEFF", "").trim();
    return path.isAbsolute(found) ? found : undefined;
  } catch {
    return undefined;
  }
}

/** The desktop keeps it in a small shell script, with paths that are full or start with $HOME. */
function readXdg({ XDG_CONFIG_HOME }: NodeJS.ProcessEnv, home: string): string | undefined {
  // The standard says to ignore it if it isn't a full path.
  const isFull = XDG_CONFIG_HOME !== undefined && path.isAbsolute(XDG_CONFIG_HOME);
  const config = isFull ? XDG_CONFIG_HOME : path.join(home, ".config");
  try {
    const text = readFileSync(path.join(config, "user-dirs.dirs"), "utf8");
    const value = /^\s*XDG_DOCUMENTS_DIR="(.*)"/m.exec(text)?.[1]?.replaceAll(/\\(.)/g, "$1");
    const folder = value?.replace(/^\$HOME(?=\/|$)/, () => home);
    if (!folder || !path.isAbsolute(folder)) return undefined;
    return statSync(folder, { throwIfNoEntry: false })?.isDirectory() ? folder : undefined;
  } catch {
    return undefined;
  }
}
