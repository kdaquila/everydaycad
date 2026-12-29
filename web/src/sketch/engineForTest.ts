import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";

import { useServer } from "@/server/store";

/* The real engine, answering what the page asks about a sketch or joints, without a server in between. */

const engine = path.resolve(import.meta.dirname, "../../../engine");
const SCRIPT = `
import sys
from pydantic import TypeAdapter
from everydaycad.format import FormatError
from everydaycad import joint_desk, sketch_desk
sketches, joints = sketch_desk.SketchDesk(), joint_desk.JointDesk()
about_joints = joint_desk.Question.__value__
questions = TypeAdapter(sketch_desk.Question | joint_desk.Question)
print("ready", flush=True)
for line in sys.stdin:
    try:
        question = questions.validate_json(line)
        desk = joints if isinstance(question, about_joints) else sketches
        print(desk.answer(question).model_dump_json(exclude_none=True), flush=True)
    except FormatError as error:
        print(TypeAdapter(str).dump_json(str(error)).decode(), flush=True)
`;

let python: ChildProcessWithoutNullStreams | undefined;
const waiting: ((reply: string) => void)[] = [];
/** Called at the next answer, whichever it is. */
const heard: (() => void)[] = [];

function start() {
  const started = spawn("uv", ["run", "--project", engine, "python", "-u", "-c", SCRIPT]);
  started.stderr.on("data", (text) => console.error(String(text)));
  createInterface(started.stdout).on("line", (text) => {
    waiting.shift()?.(text);
    for (const hear of heard.splice(0)) hear();
  });
  return started;
}

/** Ends the engine that `useEngine` started. Call it after the last test of a file. */
export function stopEngine() {
  python?.stdin.end();
  python = undefined;
}

/**
 * Lets the page ask the engine. Start it before the first test, which then has all of its time for
 * itself: loading Python takes seconds, and several times that on a busy computer.
 */
export async function useEngine() {
  if (!python) {
    python = start();
    const { exitCode } = await new Promise<{ exitCode?: number | null }>((resolve) => {
      waiting.push(() => resolve({}));
      python?.on("exit", (code) => resolve({ exitCode: code }));
    });
    if (exitCode !== undefined) throw new Error(`The engine stopped with ${exitCode}.`);
  }
  const asked = python;
  const ask = async (kind: string, question: object) => {
    const reply = await new Promise<string>((resolve) => {
      // The page can still ask once the last test is over, as after an answer that came late.
      if (python !== asked) return;
      waiting.push(resolve);
      asked.stdin.write(`${JSON.stringify({ ...question, kind, id: 1 })}\n`);
    });
    return JSON.parse(reply);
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
  while (waiting.length) {
    await new Promise<void>((done) => heard.push(done));
    await catchUp();
  }
}
