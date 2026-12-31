/** What `--help` and `--version` say, for the clone and for the package. */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** What someone types in front of the rest. */
export interface Commands {
  start: string;
  python: string;
  /** npm keeps what starts with a dash for itself, unless there is a `--` before it. */
  options: string;
}

/** `root` is the folder with `package.json`. Gives nothing if that isn't what was asked. */
export function answerTo(
  typed: string | undefined,
  commands: Commands,
  root: string,
): string | undefined {
  if (typed === "--help" || typed === "-h") return help(commands);
  if (typed === "--version" || typed === "-v") return version(root);
  return undefined;
}

function help({ start, python, options }: Commands): string {
  const lines = [
    [start, "Open the EverydayCAD folder in your Documents"],
    [`${start} ../my-parts`, "Open that folder"],
    [`${start} "../my-parts/Key tag.ecad.json"`, "Open that file"],
    [`${python} ../my-parts/thicker.py`, "Run a Python script"],
    [`${options} --help`, "Show this"],
    [`${options} --version`, "Show the version, for a bug report"],
  ] as const;
  const width = Math.max(...lines.map(([command]) => command.length));
  return [
    "EverydayCAD opens in your browser, and works with the files in a folder of yours.",
    "",
    ...lines.map(([command, what]) => `  ${command.padEnd(width)}  ${what}`),
  ].join("\n");
}

function version(root: string): string {
  const { version: number } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const commit = commitOf(root);
  return `EverydayCAD ${number}${commit ? ` (commit ${commit})` : ""}`;
}

/** A clone is updated with `git pull`, which the number alone doesn't show. */
function commitOf(root: string): string | undefined {
  // Not the commit of a repo that it happens to be inside of.
  if (!existsSync(path.join(root, ".git"))) return undefined;
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim();
  } catch {
    return undefined;
  }
}
