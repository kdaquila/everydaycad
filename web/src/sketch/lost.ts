import type { Sketch } from "@/format";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";

import { edgeCalled, isOutside, WHOLE } from "./outside";
import { fitsEdge } from "./projecting";
import type { Rule } from "./rules";

/* Constraints and dimensions that are tied to something outside that isn't there any more. */

/** Which constraints and dimensions of the open sketch the engine has a problem with, and why. */
export function useLost(sketch: Sketch | undefined) {
  const document = useCurrentDocument();
  const problems = useServer((state) => state.solids?.problems);
  const start = `documents/${document?.id}/steps/${sketch?.id}/`;
  return new Map(
    problems?.flatMap(({ where, message }) => {
      // It can also be about one of the things that it holds.
      const [kind, id] = where.startsWith(start) ? where.slice(start.length).split("/") : [];
      const isRule = id !== undefined && (kind === "constraints" || kind === "dimensions");
      return isRule ? [[id, message] as const] : [];
    }),
  );
}

/** The name of what this is tied to and can't be found, or can't be what was projected any more. */
export function lostIn(sketch: Sketch, rule: Rule): string | undefined {
  if (rule.kind === "projected") {
    const [id, edge] = rule.items;
    const shape = sketch.shapes.find((each) => each.id === id);
    const seen = edgeCalled(sketch, edge + WHOLE);
    return shape && seen && fitsEdge(shape, seen) ? undefined : edge;
  }
  return [...rule.items, ...("about" in rule ? [rule.about] : [])].find(
    (name) => isOutside(name) && !edgeCalled(sketch, name),
  );
}
