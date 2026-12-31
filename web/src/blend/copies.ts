import { useMemo } from "react";

import type { EcadDocument } from "@/format";
import { fittingOnCopy } from "@/model/fits";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useBaseDocument } from "@/saving/made";
import {
  closure,
  isRepeating,
  isMirror,
  MIRRORED,
  skippedIn,
  spread,
  type Spreading,
} from "@/state/repeating";

import { solidOf, useLook } from "./look";
import type { Draft } from "./state";

/* The edges on copies that arrays and mirrors made. A fillet or chamfer on the original goes on those
 * too. */

/** The arrays that a fillet of this part goes by: those before it, with the copies that are there. */
function arraysBefore(
  { steps }: EcadDocument,
  { id, part }: Pick<Draft, "id" | "part">,
  arrays: Solids["arrays"],
): Spreading[] {
  const own = steps.findIndex((step) => step.id === id);
  return (own < 0 ? steps : steps.slice(0, own)).flatMap((step) => {
    if (!isRepeating(step) || step.part === undefined || step.part !== part) return [];
    const inside = closure(steps, step);
    if (isMirror(step)) return [{ id: step.id, inside, copies: [MIRRORED] }];
    const skipped = skippedIn(step);
    const made = arrays?.find((each) => each.id === step.id)?.copies ?? [];
    const copies = made.flatMap((copy) => (skipped.has(copy.id) ? [] : [copy.id]));
    return [{ id: step.id, inside, copies }];
  });
}

/** The lines of the edges on copies that these stand for, without those of the edges themselves. */
export function useOnCopies(names: string[], draft: Draft | undefined) {
  const document = useBaseDocument();
  const saved = useServer((state) => state.solids);
  const base = useLook((state) => state.base?.solids);
  const solids = draft?.id ? base : saved;
  const key = names.join("\n");
  const { id, part } = draft ?? {};
  return useMemo(() => {
    if (!document || !solids || !key) return [];
    const arrays = arraysBefore(document, { id, part }, solids.arrays);
    if (!arrays.length) return [];
    const picked = new Set(key.split("\n"));
    // There can be a thousand of them, so most have to be found by their exact names.
    const { edges = [], faces = [] } = solidOf(part) ?? {};
    const byName = new Map(edges.map((edge) => [edge.name, edge]));
    const mirrors = document.steps.filter(isMirror).map((step) => `${step.id}/${MIRRORED}(`);
    return [...spread([...picked], arrays)].flatMap(([name, original]) => {
      if (picked.has(name)) return [];
      const edge = byName.get(name);
      const found = edge ? [edge] : fittingOnCopy(name, original, edges, faces, mirrors);
      return found.map((each) => ({ name: each.name, line: each.line }));
    });
  }, [document, solids, key, id, part]);
}
