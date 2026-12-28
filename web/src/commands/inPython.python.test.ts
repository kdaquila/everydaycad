import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import { commands } from "./commands";
import {
  COMMANDS,
  ELSEWHERE,
  FILE_EDITS,
  type InPython,
  NOT_BUILT,
  SKETCH_EDITS,
} from "./inPython";

/** Looks each name up, such as `Model.picture(cut)`, and prints those that aren't there. */
const script = `
import inspect, json, sys
import everydaycad as ecad
from everydaycad import api, measure

def is_there(name):
    name, _, given = name.rstrip(")").partition("(")
    first, *rest = name.split(".")
    thing = next((vars(m)[first] for m in (ecad, api, measure) if first in vars(m)), None)
    for each in rest:
        fields = getattr(thing, "__dataclass_fields__", {})
        thing = getattr(thing, each, fields.get(each))
    return thing is not None and (not given or given in inspect.signature(thing).parameters)

print(json.dumps([name for name in json.load(sys.stdin) if not is_there(name)]))
`;

const all: Record<string, InPython> = { ...COMMANDS, ...FILE_EDITS, ...SKETCH_EDITS, ...ELSEWHERE };

test("everything that the app can do is in Python, or there is a reason", () => {
  const names = Object.values(all).flatMap((use) => ("why" in use ? [] : use));
  const missing: unknown = JSON.parse(
    execFileSync("uv", ["run", "--locked", "python", "-X", "utf8", "-c", script], {
      cwd: path.resolve(import.meta.dirname, "../../../engine"),
      input: JSON.stringify([...names, "Model.fly", "Model.picture(fly)", "fly"]),
      encoding: "utf8",
    }),
  );

  // The last three show that it would notice.
  expect(missing).toEqual(["Model.fly", "Model.picture(fly)", "fly"]);
}, 60_000);

test("every command is in the list, and one that gets built needs a new answer", () => {
  expect(Object.keys(COMMANDS)).toEqual(commands.map(({ id }) => id));
  const built = commands.filter(({ whyNot }) => !whyNot?.()?.endsWith("isn't built yet."));
  expect(built.filter(({ id }) => (COMMANDS as typeof all)[id] === NOT_BUILT)).toEqual([]);
});
