/** `npm start C:\my\folder` opens the app in the browser, on the files in that folder. */

import { statSync } from "node:fs";
import path from "node:path";

import { createServer } from "vite-plus";

const typed = process.argv[2];
if (typed) {
  // npm runs this in the project's own folder, and INIT_CWD is the one it was typed in.
  const folder = path.resolve(process.env.INIT_CWD ?? "", typed);
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`There is no folder ${folder}. Make it first, or check its name.`);
    process.exit(1);
  }
  process.env.EVERYDAYCAD_FOLDER = folder;
}

// Set BROWSER to none to only print the address.
const server = await createServer({ root: import.meta.dirname, server: { open: true } });
await server.listen();
server.printUrls();
console.log("  Press Ctrl+C to stop.");
