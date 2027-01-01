import { useMemo } from "react";

import { isMadeBy, useSelection } from "@/model/selection";
import { useBaseDocument } from "@/saving/made";
import { openedUp, useVisibleParts } from "@/section/shown";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { type Covering, Covers } from "@/view/Covers";
import { isSeeThrough, useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";

import { useOnCopies } from "./copies";
import { useLit } from "./lit";
import { edgeCalled, solidOf, type Trouble, useLook } from "./look";
import { useBlend } from "./state";

/** The panel only has the edge on the original, but the message names the one that fails. */
const isNamedIn =
  ({ message }: Trouble) =>
  ({ name }: { name: string }) =>
    message.includes(`"${name}"`);

/** Those of its faces that these steps made, or nothing. */
function madeBy(steps: string[], solid: Solid | undefined): Covering[] {
  const faces = solid?.faces.filter((face) => steps.some((step) => isMadeBy(step, face))) ?? [];
  if (!solid || !faces.length) return [];
  const triangles = faces.flatMap(({ start, triangles: count }) => [
    ...solid.triangles.subarray(start * 3, (start + count) * 3),
  ]);
  const { id, positions } = solid;
  return [{ id: `${id} later`, positions, triangles: new Uint32Array(triangles) }];
}

/**
 * What can be in front of an edge: the part as it was before the step, as the fillet of an inner corner
 * is in front of where its edge was, with what later steps add to it, and the other parts as the view
 * has them.
 */
function InFront({ part, step }: { part: string; step?: string }) {
  const visible = useVisibleParts();
  const document = useBaseDocument();
  const shown = visible.find(({ solid }) => solid.id === part)?.solid;
  const later = useMemo(() => {
    const at = document?.steps.findIndex(({ id }) => id === step) ?? -1;
    const steps = at < 0 ? [] : (document?.steps.slice(at + 1) ?? []);
    // Other fillets add next to nothing, but can fill in over the end of an edge.
    const adding = steps.filter(({ kind }) => kind !== "fillet" && kind !== "chamfer");
    return madeBy(
      adding.map(({ id }) => id),
      shown,
    );
  }, [document, step, shown]);
  const others = visible.flatMap(({ solid }) => (solid.id === part ? [] : [solid]));
  const own = solidOf(part);
  return <Covers solids={[...others, ...(own ? openedUp([own]) : []), ...later]} />;
}

/** The edges that were picked and those on copies of them, where they were, as the preview has them rounded already. */
export function BlendView() {
  const draft = useBlend((state) => state.draft);
  const hovered = useSelection((state) => state.hovered);
  // Where they are changes with these.
  useLook((state) => state.base);
  const troubles = useLook(({ look, wanted }) =>
    look && look.file === wanted?.file ? look.troubles : undefined,
  );
  useServer((state) => state.solids);
  const alsoPicked = useOnCopies(draft?.groups.flatMap(({ edges }) => edges) ?? [], draft);
  const inPanel = useLit((state) => state.inPanel);
  const isOnEdge = hovered?.kind === "edge" && hovered.part === (draft?.part ?? hovered.part);
  const over = isOnEdge ? hovered : undefined;
  const alsoAimed = useOnCopies(
    over ? [over.name] : inPanel,
    draft && { ...draft, part: over?.part ?? draft.part },
  );
  const showsAll = useView(isSeeThrough);
  if (!draft) return null;
  const aimed = hovered?.kind === "edge" ? edgeCalled(hovered.name, hovered.part) : undefined;
  const part = draft.part ?? over?.part;
  // One at the back can still be found from its row, and one that fails always shows.
  const look = (isWrong = false) =>
    isWrong || showsAll
      ? { color: isWrong ? "error" : "selected", onTop: true, order: isWrong ? 2 : 1 }
      : { color: "selected", isCovered: true };
  return (
    <>
      {!showsAll && part && <InFront part={part} step={draft.id} />}
      {draft.groups.flatMap(({ edges }, at) =>
        edges.map((name, place) => {
          const edge = edgeCalled(name, draft.part);
          const isLit = inPanel.includes(name);
          const isWrong = troubles?.some(
            (it) => it.group === at && it.edge === place && !alsoPicked.some(isNamedIn(it)),
          );
          return (
            edge &&
            edge !== aimed && (
              <WideLine
                key={name}
                points={edge.line}
                width={4}
                {...(isLit ? { color: "hovered", onTop: true, order: 2 } : look(isWrong))}
              />
            )
          );
        }),
      )}
      {alsoPicked.map(({ name, line }) => (
        <WideLine
          key={name}
          points={line}
          width={3}
          {...look(troubles?.some((it) => isNamedIn(it)({ name })))}
        />
      ))}
      {alsoAimed.map(({ name, line }) => (
        <WideLine key={name} points={line} width={3} {...look()} color="hovered" />
      ))}
      {aimed && <WideLine points={aimed.line} color="hovered" width={4} order={2} onTop />}
    </>
  );
}
