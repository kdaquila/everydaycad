// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { addressOf, documentsFolder, whatToOpen } from "./folder";

let temporary = "";
beforeEach(() => {
  temporary = mkdtempSync(path.join(tmpdir(), "ecad start é "));
  // So that nothing here ever touches the real one.
  vi.stubEnv("EVERYDAYCAD_DOCUMENTS", path.join(temporary, "Documents"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(temporary, { recursive: true, force: true });
});

const start = (typed?: string) => whatToOpen(typed, temporary, "npm start");

test("without a path it opens a folder in Documents, and makes it the first time", () => {
  const folder = path.join(temporary, "Documents", "EverydayCAD");
  expect(existsSync(folder)).toBe(false);
  expect(start()).toEqual({ folder });
  expect(existsSync(folder)).toBe(true);
  writeFileSync(path.join(folder, "mine.ecad.json"), "{}");
  expect(start()).toEqual({ folder });
  expect(existsSync(path.join(folder, "mine.ecad.json"))).toBe(true);
});

test("it says so when that folder can't be made", () => {
  writeFileSync(path.join(temporary, "Documents"), "not a folder");
  expect(() => start()).toThrow(/can't be made.*Say which folder your files are in/);
});

test("a path can be a folder, or one file in it", () => {
  const folder = path.join(temporary, "my files");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "a & b #1.ecad.json"), "{}");
  writeFileSync(path.join(folder, "notes.txt"), "");
  expect(start("my files")).toEqual({ folder });
  expect(start(folder)).toEqual({ folder });
  expect(addressOf(start(folder))).toBe("");

  const opened = start("my files/a & b #1.ecad.json");
  expect(opened).toEqual({ folder, file: "a & b #1.ecad.json" });
  // As `address.ts` reads it.
  const { hash } = new URL(addressOf(opened), "http://127.0.0.1:4870");
  expect(new URLSearchParams(hash.slice(1)).get("file")).toBe("a & b #1.ecad.json");

  expect(() => start("my files/notes.txt")).toThrow("isn't a folder, or a file that ends in");
  expect(() => start("nowhere")).toThrow(
    `There is no folder ${path.join(temporary, "nowhere")}. Make it first, or check its name.`,
  );
  expect(() => start("gone.ecad.json")).toThrow("There is no file");
  expect(() => start("--nonsense")).toThrow(
    "There is no option --nonsense, only --help and --version.",
  );
});

test.runIf(process.platform === "win32")(
  "a file goes by its own capitals, not the typed ones",
  () => {
    writeFileSync(path.join(temporary, "Plates.ecad.json"), "{}");
    expect(start("plates.ECAD.json").file).toBe("Plates.ecad.json");
  },
);

test.runIf(process.platform === "win32")("Windows says where Documents is", () => {
  const found = documentsFolder({ SystemRoot: process.env.SystemRoot });
  expect(found && path.isAbsolute(found)).toBe(true);
  expect(documentsFolder({ SystemRoot: temporary })).toBeUndefined();
});

test.skipIf(process.platform === "win32")("on Linux the desktop's settings say it", () => {
  const home = path.join(temporary, "home");
  const config = path.join(home, ".config");
  mkdirSync(path.join(home, "Mes documents"), { recursive: true });
  mkdirSync(config);
  const settings = path.join(config, "user-dirs.dirs");
  const folder = () => documentsFolder({}, home);
  expect(folder()).toBe(home);
  writeFileSync(settings, '# A note\nXDG_DOCUMENTS_DIR="$HOME/Mes documents"\n');
  expect(folder()).toBe(path.join(home, "Mes documents"));
  expect(documentsFolder({ XDG_CONFIG_HOME: temporary }, home)).toBe(home);
  writeFileSync(settings, 'XDG_DOCUMENTS_DIR="$HOME/gone"\n');
  expect(folder()).toBe(home);
  writeFileSync(settings, `XDG_DOCUMENTS_DIR="${temporary}"\n`);
  expect(folder()).toBe(temporary);
});
