import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";

/* The real engine, for tests that compare the page with it. Loading its libraries takes seconds, so a
 * few processes are kept for a whole run, and each is lent to one file of tests at a time. */

const ENGINE = path.resolve(import.meta.dirname, "../../engine");
const PORT = "ECAD_TEST_ENGINE_PORT";

/** Vitest calls this once, before all tests. Nothing starts until a test asks for an engine. */
export default async function setup() {
  const all = new Set<ChildProcessWithoutNullStreams>();
  const idle: ChildProcessWithoutNullStreams[] = [];

  function start() {
    const python = spawn(
      "uv",
      ["run", "--locked", "python", "-X", "utf8", "tests/page_engine.py"],
      {
        cwd: ENGINE,
      },
    );
    all.add(python);
    python.stderr.on("data", (text) => console.error(String(text)));
    python.stdin.on("error", () => {}); // It ended, and `exit` says so.
    return python;
  }

  function lend(borrower: Socket) {
    const python = idle.pop() ?? start();
    let asked = 0;
    let isOver = false;
    const replies = createInterface(python.stdout);
    const stopped = () => borrower.destroy();
    /** It can still be busy with something that the tests no longer wait for. */
    const giveBack = () => {
      if (!isOver || asked || python.exitCode !== null) return;
      replies.close();
      python.off("exit", stopped);
      python.off("error", stopped);
      idle.push(python);
    };
    replies.on("line", (line) => {
      asked--;
      if (!isOver) borrower.write(`${line}\n`);
      giveBack();
    });
    python.on("exit", stopped);
    python.on("error", stopped);
    createInterface(borrower).on("line", (line) => {
      asked++;
      python.stdin.write(`${line}\n`);
    });
    borrower.on("error", () => {});
    borrower.on("close", () => {
      isOver = true;
      giveBack();
    });
  }

  const server = createServer(lend).listen(0, "127.0.0.1");
  await once(server, "listening");
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- It listens on a port.
  process.env[PORT] = String((server.address() as AddressInfo).port);

  return async () => {
    server.close();
    await Promise.all(
      [...all].map(async (python) => {
        if (python.exitCode !== null || python.signalCode !== null) return;
        const exited = once(python, "exit");
        python.stdin.end();
        await exited;
      }),
    );
  };
}

type Job =
  | { do: "start" }
  | { do: "run"; script: string; given: string }
  | { do: "ask"; question: object };

export interface Engine {
  /** What it says to this. Raises what goes wrong there. */
  ask: (job: Job) => Promise<string>;
  giveBack: () => void;
}

/** An engine that has nothing of earlier tests, for as long as this needs it. */
export async function borrowEngine(): Promise<Engine> {
  const socket = connect(Number(process.env[PORT]), "127.0.0.1");
  const waiting: { resolve: (said: string) => void; reject: (error: Error) => void }[] = [];
  let isGivenBack = false;
  createInterface(socket).on("line", (line) => {
    const reply: { said?: string; error?: string } = JSON.parse(line);
    const asked = waiting.shift();
    if (reply.error) asked?.reject(new Error(reply.error));
    else asked?.resolve(reply.said ?? "");
  });
  socket.on("error", () => {});
  socket.on("close", () => {
    if (isGivenBack) return;
    for (const { reject } of waiting.splice(0)) reject(new Error("The engine stopped."));
  });
  const engine: Engine = {
    ask: (job) =>
      new Promise((resolve, reject) => {
        if (socket.destroyed) reject(new Error("The engine stopped."));
        else {
          waiting.push({ resolve, reject });
          socket.write(`${JSON.stringify(job)}\n`);
        }
      }),
    giveBack() {
      isGivenBack = true;
      socket.end();
    },
  };
  await engine.ask({ do: "start" });
  return engine;
}

/** What a script prints, in the folder `engine`. It reads what it is given from `sys.stdin`. */
export async function runPython(script: string, given = ""): Promise<string> {
  const engine = await borrowEngine();
  try {
    return await engine.ask({ do: "run", script, given });
  } finally {
    engine.giveBack();
  }
}
