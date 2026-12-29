/**
 * Keeps the Python that the app runs on, in a folder of the user's own:
 *
 *     python/<version>-<random>/env       made by uv
 *     python/<version>-<random>/finished  only there once uv was done
 *     in-use/<version>-<random>.<pid>     one for each running app
 *
 * uv says that a half-finished install is fine, so only the `finished` note counts. Each
 * install gets a new folder. That way one that was cut off, or that belongs to another
 * version that is still running, is never in the way, and is removed later.
 */

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const isWindows = process.platform === "win32";

/** Anything else in there isn't ours, so it is left alone. */
const OUR_NAME = /^[0-9a-f]{12}-[0-9a-f]{8}$/;

const UV_IS_MISSING = `EverydayCAD needs uv, a free tool that fetches Python and the CAD libraries.
${
  isWindows
    ? "Install it with this command, then open a new terminal and start again:\n\n  winget install --exact --id astral-sh.uv\n\nOther ways to install it:"
    : "Install it, then open a new terminal and start again. This page says how:"
} https://docs.astral.sh/uv/getting-started/installation/`;

export interface InstalledPython {
  command: string;
  folder: string;
  /** Let a later start remove it, once a newer version takes its place. */
  release: () => void;
  /** Remove what other versions and installs that were cut off left behind. */
  removeOthers: () => Promise<void>;
}

/** Set EVERYDAYCAD_HOME to keep it somewhere else. */
export function userFolder(): string {
  const { EVERYDAYCAD_HOME, LOCALAPPDATA, XDG_DATA_HOME } = process.env;
  if (EVERYDAYCAD_HOME) return path.resolve(EVERYDAYCAD_HOME);
  if (isWindows)
    return path.join(LOCALAPPDATA || path.join(homedir(), "AppData", "Local"), "EverydayCAD");
  // The standard says to ignore it if it isn't a full path.
  const data = XDG_DATA_HOME && path.isAbsolute(XDG_DATA_HOME) ? XDG_DATA_HOME : undefined;
  return path.join(data ?? path.join(homedir(), ".local", "share"), "everydaycad");
}

/** Finds the Python for this version of the engine, or installs it with uv. */
export async function installPython(
  engine: string,
  home: string,
  signal: AbortSignal,
): Promise<InstalledPython> {
  const installs = path.join(home, "python");
  const inUse = path.join(home, "in-use");
  mkdirSync(installs, { recursive: true });
  mkdirSync(inUse, { recursive: true });

  const version = fingerprint(engine);
  const claim = (id: string) => path.join(inUse, `${id}.${process.pid}`);
  const result = (id: string): InstalledPython => ({
    command: pythonIn(path.join(installs, id, "env")),
    folder: path.join(installs, id),
    release: () => rmSync(claim(id), { force: true }),
    removeOthers: () => removeOthers(installs, inUse, id),
  });

  const all = readdirSync(installs).filter((name) => OUR_NAME.test(name));
  for (const id of all.filter((name) => name.startsWith(`${version}-`))) {
    // Claimed before looking, so that another start doesn't remove it in between.
    writeFileSync(claim(id), "");
    if (isReady(path.join(installs, id))) return result(id);
    rmSync(claim(id), { force: true });
  }

  const id = `${version}-${randomBytes(4).toString("hex")}`;
  writeFileSync(claim(id), "");
  try {
    // Now, so that trying again and again doesn't fill the disk.
    await removeOthers(installs, inUse, id, true);
    // Not with what a script prints, which may go in a file.
    console.error(
      all.length
        ? "Setting up Python again, for this version or because the last time was cut off."
        : "Setting up Python. The first time downloads about 240 MB.",
    );
    await runUv(engine, path.join(installs, id, "env"), signal);
    writeFileSync(path.join(installs, id, "finished"), "");
  } catch (error) {
    await rm(path.join(installs, id), { recursive: true, force: true }).catch(() => {});
    rmSync(claim(id), { force: true });
    throw error;
  }
  return result(id);
}

/** Changes whenever anything in the engine does, even if its version number doesn't. */
function fingerprint(engine: string): string {
  const hash = createHash("sha256");
  const files = readdirSync(engine, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith(".pyc"))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .toSorted();
  for (const file of files) {
    const data = readFileSync(file);
    hash.update(`${path.relative(engine, file)}\n${data.length}\n`).update(data);
  }
  return hash.digest("hex").slice(0, 12);
}

function pythonIn(env: string): string {
  return isWindows ? path.join(env, "Scripts", "python.exe") : path.join(env, "bin", "python");
}

function isReady(install: string): boolean {
  const env = path.join(install, "env");
  if (!existsSync(path.join(install, "finished")) || !existsSync(pythonIn(env))) return false;
  // It borrows from a Python elsewhere on the computer, which may be gone by now.
  try {
    const base = /^home = (.+)$/m.exec(readFileSync(path.join(env, "pyvenv.cfg"), "utf8"))?.[1];
    return base !== undefined && existsSync(base.trim());
  } catch {
    return false;
  }
}

async function runUv(engine: string, env: string, signal: AbortSignal): Promise<void> {
  // Not --locked, which refuses when someone has uv settings of their own, such as an index.
  const args = ["sync", "--frozen", "--no-dev", "--no-editable"];
  // uv would reuse an older build of the engine when its version number is the same.
  args.push("--reinstall-package", "everydaycad");
  const code = await new Promise<number | null>((resolve, reject) => {
    const uv = spawn("uv", args, {
      cwd: engine,
      env: { ...process.env, UV_PROJECT_ENVIRONMENT: env, VIRTUAL_ENV: undefined },
      stdio: ["ignore", "inherit", "inherit"],
      signal,
    });
    uv.on("error", (error: NodeJS.ErrnoException) => {
      reject(error.code === "ENOENT" ? new Error(UV_IS_MISSING) : error);
    });
    uv.on("exit", resolve);
  });
  if (code !== 0) throw new Error("uv couldn't set up Python. The reason is above.");
}

async function removeOthers(
  installs: string,
  inUse: string,
  mine: string,
  onlyUnfinished = false,
): Promise<void> {
  for (const id of readdirSync(installs)) {
    if (id === mine || !OUR_NAME.test(id)) continue;
    const install = path.join(installs, id);
    if (onlyUnfinished && existsSync(path.join(install, "finished"))) continue;
    try {
      if (isUsed(inUse, id)) continue;
      // First, because removing the rest takes a while and may be cut off too.
      rmSync(path.join(install, "finished"), { force: true });
      if (isUsed(inUse, id)) continue;
      await rm(install, { recursive: true, force: true });
    } catch {
      // Something still has a file open. The next start tries again.
    }
  }
}

/** The number may belong to another program by now. Then the install only stays longer. */
function isUsed(inUse: string, id: string): boolean {
  const claims = readdirSync(inUse).filter((name) => name.startsWith(`${id}.`));
  const old = claims.filter((name) => !isRunning(Number(name.slice(id.length + 1))));
  for (const name of old) rmSync(path.join(inUse, name), { force: true });
  return old.length < claims.length;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // Only asks.
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}
