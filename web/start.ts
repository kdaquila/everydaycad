/**
 * `npm start C:\my\folder` opens the app in the browser, on the files in that folder. It can also be
 * one file, or nothing for the EverydayCAD folder in Documents.
 */

import { createServer } from "vite-plus";

import { addressOf, type Start, whatToOpen } from "./launcher/folder.ts";

function stop(why: unknown): never {
  console.error(why instanceof Error ? why.message : why);
  process.exit(1);
}

let start: Start;
try {
  // npm runs this in the project's own folder, and INIT_CWD is the one it was typed in.
  start = whatToOpen(process.argv[2], process.env.INIT_CWD ?? "", "npm start");
} catch (error) {
  stop(error);
}
process.env.EVERYDAYCAD_FOLDER = start.folder;

try {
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
