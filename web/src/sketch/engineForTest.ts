import { useServer } from "@/server/store";
import { borrowEngine, type Engine } from "@/testEngine";

/* The real engine, answering what the page asks about a sketch or joints, without a server in between. */

let engine: Engine | undefined;
const waiting = new Set<object>();
/** Called at the next answer, whichever it is. */
const heard: (() => void)[] = [];

/** Gives back the engine that `useEngine` got. Call it after the last test of a file. */
export function stopEngine() {
  engine?.giveBack();
  engine = undefined;
}

/**
 * Lets the page ask the engine. Get it before the first test, which then has all of its time for
 * itself: loading Python takes seconds, and several times that on a busy computer.
 */
export async function useEngine() {
  engine ??= await borrowEngine();
  const asked = engine;
  const ask = async (kind: string, question: object) => {
    // The page can still ask once the last test is over, as after an answer that came late.
    if (engine !== asked) return new Promise<never>(() => {});
    waiting.add(question);
    try {
      return JSON.parse(await asked.ask({ do: "ask", question: { ...question, kind, id: 1 } }));
    } finally {
      waiting.delete(question);
      for (const hear of heard.splice(0)) hear();
    }
  };
  useServer.setState({ askSketch: ask, askJoints: ask });
}

/** Lets the page do all that it can by now. A timer takes 16 ms on Windows, however short it is. */
async function catchUp() {
  for (let turn = 0; turn < 5; turn++) await new Promise((done) => setImmediate(done));
}

/** Waits until every question has been answered, and what came of that is done. */
export async function settled() {
  await catchUp();
  while (waiting.size) {
    await new Promise<void>((done) => heard.push(done));
    await catchUp();
  }
}
