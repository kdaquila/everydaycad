import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";

import type { Plugin } from "vite-plus";

import { userFolder } from "./launcher/install.ts";

const root = path.resolve(import.meta.dirname, "..");

export interface Python {
  address: string;
  exited: Promise<number | null>;
  stop: () => Promise<unknown>;
}

/** How to run Python: what to start, and what to say if that isn't there. */
export interface PythonProgram {
  command: string;
  args: string[];
  cwd: string;
  whenMissing: string;
}

const throughUv: PythonProgram = {
  command: "uv",
  args: ["run", "--locked", "python"],
  cwd: path.join(root, "engine"),
  whenMissing: "uv didn't start. Install it from https://docs.astral.sh/uv/.",
};

/** Runs the Python server beside `npm run dev`, and passes the page's connection to it. */
export function pythonServer(): Plugin {
  let python: Awaited<ReturnType<typeof keepPythonRunning>> | undefined;
  return {
    name: "python-server",
    apply: (_config, { command, mode, isPreview }) =>
      command === "serve" && mode !== "test" && !isPreview,
    async config() {
      const folder = path.resolve(root, process.env.EVERYDAYCAD_FOLDER ?? "examples");
      const args = ["-m", "everydaycad.server", folder, "--keep-in", userFolder()];
      python = await keepPythonRunning(args);
      console.log(`Opening and saving files in ${folder}`);
      return {
        server: {
          // The same as in server.py: no other website can show the page inside its own.
          headers: { "Content-Security-Policy": "frame-ancestors 'none'" },
          // As objects, since a plain address would change Host, and the server looks at that.
          proxy: {
            "/ws": { target: python.address, ws: true },
            "/folders": { target: python.address },
            "/pictures": { target: python.address },
            "/imports": { target: python.address },
            "/drawings": { target: python.address },
          },
        },
      };
    },
    configureServer(server) {
      const mine = python;
      // Also runs when Vite restarts itself, which starts a new Python server first.
      server.httpServer?.on("close", () => void mine?.stop());
      mine?.gaveUp.catch((error: Error) => {
        server.config.logger.error(`${error.message} Press Ctrl+C, then start it again.`);
      });
    },
  };
}

/**
 * Start a Python server, and start it again on the same port if it dies, so that the page
 * can save what it has. Gives up if it dies soon after starting.
 */
export async function keepPythonRunning(
  args: string[],
  soon = 10_000,
  port = 0,
  program = throughUv,
) {
  let python = await startPython([...args, "--port", `${port}`], program);
  const { address } = python;
  let stopping = false;

  async function watch() {
    for (;;) {
      const started = Date.now();
      const code = await python.exited;
      if (stopping || code === 0) return;
      if (Date.now() - started < soon) break;
      console.log("The Python server stopped. Starting it again.");
      await python.stop();
      python = await startPython([...args, "--port", new URL(address).port], program);
      if (stopping || python.address !== address) {
        await python.stop();
        break;
      }
    }
    if (!stopping) throw new Error("The Python server keeps stopping.");
  }

  return {
    address,
    gaveUp: watch(),
    stop() {
      stopping = true;
      return python.stop();
    },
  };
}

/**
 * Start a Python server, and wait for it to say where it is.
 *
 * It holds a connection to this process, and stops when that closes. The operating
 * system closes it when this process ends, however it ends, so nothing is left running.
 */
export async function startPython(args: string[], program = throughUv): Promise<Python> {
  const lifeline = createServer().listen(0, "127.0.0.1").unref();
  const connected = once(lifeline, "connection");
  await once(lifeline, "listening");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- It listens on a port.
  const { port } = lifeline.address() as AddressInfo;

  const { EVERYDAYCAD_DOCUMENTS } = process.env;
  const python = spawn(program.command, [...program.args, ...args, "--stop-with", `${port}`], {
    cwd: program.cwd,
    // It runs in another folder, so a path that isn't full would mean something else there.
    env: EVERYDAYCAD_DOCUMENTS
      ? { ...process.env, EVERYDAYCAD_DOCUMENTS: path.resolve(EVERYDAYCAD_DOCUMENTS) }
      : process.env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = new Promise<number | null>((resolve) => {
    python.on("exit", resolve);
  });
  const address = await readAddress(python, program.whenMissing);
  const [connection] = await connected;
  connection.on("error", () => {}); // It may be cut off, which is fine.

  return {
    address,
    exited,
    stop() {
      connection.destroy();
      lifeline.close();
      return exited;
    },
  };
}

function readAddress(python: ChildProcess, whenMissing: string): Promise<string> {
  return new Promise((resolve, reject) => {
    python.on("error", () => {
      reject(new Error(whenMissing));
    });
    python.on("exit", () => {
      reject(new Error("The Python server didn't start. The reason is above."));
    });
    if (!python.stdout) return;
    createInterface(python.stdout).on("line", (line) => {
      const found = /http:\/\/127\.0\.0\.1:\d+/.exec(line);
      if (found) resolve(found[0]);
      else console.log(line);
    });
  });
}
