/** `npm start C:\my\folder` opens the app in the browser, on the files in that folder. */

import { statSync } from "node:fs";
import path from "node:path";

import { createServer } from "vite-plus";

function stop(why: unknown): never {
  console.error(why instanceof Error ? why.message : why);
  process.exit(1);
}

const typed = process.argv[2];
if (!typed) stop("Say which folder your files are in, such as: npm start C:\\my\\folder");
// npm runs this in the project's own folder, and INIT_CWD is the one it was typed in.
const folder = path.resolve(process.env.INIT_CWD ?? "", typed);
if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
  stop(`There is no folder ${folder}. Make it first, or check its name.`);
process.env.EVERYDAYCAD_FOLDER = folder;

try {
  // Set BROWSER to none to only print the address.
  const server = await createServer({ root: import.meta.dirname, server: { open: true } });
  await server.listen();
  server.printUrls();
  console.log("  Press Ctrl+C to stop.");
} catch (error) {
  stop(error);
}
