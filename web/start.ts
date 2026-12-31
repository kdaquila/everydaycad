/**
 * `npm start C:\my\folder` opens the app in the browser, on the files in that folder. It can also be
 * one file, or nothing for the EverydayCAD folder in Documents.
 */

import path from "node:path";

import { addressOf, type Start, whatToOpen } from "./launcher/folder.ts";
import { answerTo } from "./launcher/help.ts";

function stop(why: unknown): never {
  console.error(why instanceof Error ? why.message : why);
  process.exit(1);
}

const [typed] = process.argv.slice(2);
const answer = answerTo(
  typed,
  { start: "npm start", python: "npm run python", options: "npm start --" },
  path.resolve(import.meta.dirname, ".."),
);
if (answer !== undefined) {
  console.log(answer);
  process.exit();
}

let start: Start;
try {
  // npm runs this in the project's own folder, and INIT_CWD is the one it was typed in.
  start = whatToOpen(typed, process.env.INIT_CWD ?? "", "npm start");
} catch (error) {
  stop(error);
}
process.env.EVERYDAYCAD_FOLDER = start.folder;

try {
  // Only now, as it takes a while to load, and `--help` also works before `npm ci`.
  const { createServer } = await import("vite-plus");
  // Set BROWSER to none to only print the address.
  const open = addressOf(start) || true;
  const server = await createServer({ root: import.meta.dirname, server: { open } });
  await server.listen();
  server.printUrls();
  const [address] = server.resolvedUrls?.local ?? [];
  if (address && start.file)
    console.log(`  ${start.file} is at ${new URL(addressOf(start), address)}`);
  console.log("  Press Ctrl+C to stop.");
} catch (error) {
  stop(error);
}
