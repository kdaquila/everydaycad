import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";

import type { Plugin } from "vite-plus";

const root = path.resolve(import.meta.dirname, "..");

export interface Python {
  address: string;
  exited: Promise<number | null>;
  stop: () => Promise<unknown>;
}

/** Runs the Python server beside `npm run dev`, and passes the page's connection to it. */
export function pythonServer(): Plugin {
  let python: Python | undefined;
  return {
    name: "python-server",
    apply: (_config, { command, mode, isPreview }) =>
      command === "serve" && mode !== "test" && !isPreview,
    async config() {
      const folder = path.resolve(root, process.env.EVERYDAYCAD_FOLDER ?? "examples");
      python = await startPython(["-m", "everydaycad.server", folder, "--port", "0"]);
      console.log(`Opening and saving files in ${folder}`);
      return { server: { proxy: { "/ws": { target: python.address, ws: true } } } };
    },
    configureServer(server) {
      const mine = python;
      // Also runs when Vite restarts itself, which starts a new Python server first.
      server.httpServer?.on("close", () => void mine?.stop());
      void mine?.exited.then((code) => {
        if (code) server.config.logger.error("The Python server stopped. Restart `npm run dev`.");
      });
    },
  };
}

/**
 * Start a Python server, and wait for it to say where it is.
 *
 * It holds a connection to this process, and stops when that closes. The operating
 * system closes it when this process ends, however it ends, so nothing is left running.
 */
export async function startPython(args: string[]): Promise<Python> {
  const lifeline = createServer().listen(0, "127.0.0.1").unref();
  const connected = once(lifeline, "connection");
  await once(lifeline, "listening");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- It listens on a port.
  const { port } = lifeline.address() as AddressInfo;

  const python = spawn("uv", ["run", "--locked", "python", ...args, "--stop-with", `${port}`], {
    cwd: path.join(root, "engine"),
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = new Promise<number | null>((resolve) => {
    python.on("exit", resolve);
  });
  const address = await readAddress(python);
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

function readAddress(python: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    python.on("error", () => {
      reject(new Error("uv didn't start. Install it from https://docs.astral.sh/uv/."));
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
