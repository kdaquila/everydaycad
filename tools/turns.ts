/** Lets only one full check, or run of dormant tests, go on at a time on this computer, across all worktrees of the repository. */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { connect, createServer, type Server } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = path.resolve(import.meta.dirname, "..");

export function git(...args: string[]) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: Infinity }).trim();
}

/**
 * A name that one process can have at a time. It isn't a file, so when that process is killed, the
 * system frees it.
 */
function address() {
  const shared = git("rev-parse", "--path-format=absolute", "--git-common-dir");
  const id = createHash("sha256").update(shared.toLowerCase()).digest("hex").slice(0, 16);
  return process.platform === "win32"
    ? `\\\\.\\pipe\\everydaycad-check-${id}`
    : `\0everydaycad-check-${id}`;
}

/** Undefined if another check has the turn. */
async function take(name: string, who: string): Promise<Server | undefined> {
  const server = createServer((socket) => {
    socket.unref(); // Or this process would wait for the one that waits for it.
    socket.on("error", () => {}); // One that waits can be stopped at any time.
    socket.write(who);
  });
  try {
    server.listen(name);
    await once(server, "listening");
    return server;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EADDRINUSE") return undefined;
    throw error;
  }
}

/** Until the check that has the turn ends, however it ends. */
async function waitForOther(name: string) {
  const socket = connect(name);
  socket.setEncoding("utf8");
  socket.on("data", (who) => console.log(`Waiting for another check to end: ${String(who)}.`));
  socket.on("error", () => {}); // It ended already. "close" comes after this too.
  await once(socket, "close");
  await sleep(200);
}

/** Waits for a turn. The process has it until it ends. */
export async function takeTurn() {
  const name = address();
  const time = new Date().toLocaleTimeString("en-GB", { timeStyle: "short" });
  const who = `${path.basename(root)}, on ${git("branch", "--show-current") || "no branch"}, since ${time}`;
  let turn = await take(name, who);
  while (!turn) {
    await waitForOther(name);
    turn = await take(name, who);
  }
  turn.unref();
}
