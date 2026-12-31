/**
 * `npx everydaycad C:\my\folder` opens the app in the browser, on the files in that folder. It can
 * also be one file, or nothing for the EverydayCAD folder in Documents.
 *
 * `npx everydaycad python my_part.py` runs a script with the Python that the app runs on.
 */

import { spawn } from "node:child_process";
import path from "node:path";

import { keepPythonRunning } from "../dev-server.ts";
import { addressOf, type Start, whatToOpen } from "./folder.ts";
import { answerTo } from "./help.ts";
import { installPython, userFolder } from "./install.ts";

const PORT = 4870; // The browser keeps things per address, so it is the same one each time.
const inPackage = path.resolve(import.meta.dirname, "..");

function stop(why: unknown): never {
  console.error(why instanceof Error ? why.message : why);
  process.exit(1);
}

const stopping = new AbortController();
let askedAt = 0;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
for (const signal of SIGNALS)
  process.on(signal, () => {
    // The second time, it doesn't wait for anything. But one Ctrl+C can arrive twice,
    // from the terminal and from npx.
    if (stopping.signal.aborted) {
      if (Date.now() - askedAt > 1000) process.exit(1);
      return;
    }
    askedAt = Date.now();
    stopping.abort();
  });

function openBrowser(address: string) {
  // Set BROWSER to none to only print the address.
  if (process.env.BROWSER === "none") return;
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", address]]
      : ["xdg-open", [address]];
  const browser = spawn(command, args, { stdio: "ignore", detached: true });
  browser.on("error", () => console.log("  Open that address in your browser."));
  browser.unref();
}

const findPython = () =>
  installPython(path.join(inPackage, "engine"), userFolder(), stopping.signal);

/** Everything after the word `python` is for Python itself. Gives its exit code. */
async function runPython(args: string[]): Promise<number> {
  const python = await findPython();
  try {
    if (stopping.signal.aborted) return 1;
    const script = spawn(python.command, args, { stdio: "inherit" });
    // Ctrl+C reaches the script by itself. What it does then, and how often, is up to the script.
    for (const signal of SIGNALS) {
      process.removeAllListeners(signal);
      process.on(signal, () => signal !== "SIGINT" && script.kill(signal));
    }
    python.removeOthers().catch(() => {}); // The next start tries again.
    return await new Promise((resolve, reject) => {
      script.on("error", reject);
      script.on("exit", (code) => resolve(code ?? 1));
    });
  } finally {
    python.release();
  }
}

async function openApp(start: Start) {
  const { folder } = start;
  const python = await findPython();
  try {
    const server = await keepPythonRunning(
      // -I keeps Python from picking up modules that happen to be in the way.
      [
        "-m",
        "everydaycad.server",
        folder,
        "--page",
        path.join(inPackage, "web", "dist"),
        "--keep-in",
        userFolder(),
      ],
      undefined,
      PORT,
      {
        command: python.command,
        args: ["-I"],
        cwd: python.folder,
        whenMissing: "Python didn't start.",
      },
    );
    stopping.signal.addEventListener("abort", () => void server.stop());
    if (stopping.signal.aborted) await server.stop();
    else {
      const address = server.address + addressOf(start);
      console.log(`EverydayCAD is at ${address}`);
      console.log(`  It opens and saves files in ${folder}`);
      console.log("  Press Ctrl+C to stop.");
      openBrowser(address);
      python.removeOthers().catch(() => {}); // The next start tries again.
    }
    await server.gaveUp;
  } catch (error) {
    if (!stopping.signal.aborted)
      console.error(`If this keeps happening, delete ${python.folder}, then start again.`);
    throw error;
  } finally {
    python.release();
  }
}

const [typed, ...others] = process.argv.slice(2);
const answer = answerTo(
  typed,
  {
    start: "npx everydaycad",
    python: "npx everydaycad python",
    options: "npx everydaycad",
  },
  inPackage,
);
if (answer !== undefined) {
  console.log(answer);
  process.exit();
}

const isScript = typed === "python";
let code = isScript ? 1 : 0; // An install that was stopped never ran the script.
try {
  if (isScript) code = await runPython(others);
  else await openApp(whatToOpen(typed, "", "npx everydaycad"));
} catch (error) {
  if (!stopping.signal.aborted) stop(error);
}
process.exit(code);
