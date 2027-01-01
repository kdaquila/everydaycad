import { useSelection } from "@/model/selection";
import { openedUp, useVisibleParts } from "@/section/shown";
import { useServer } from "@/server/store";
import { Covers } from "@/view/Covers";
import { isSeeThrough, useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";

import { useOnCopies } from "./copies";
import { edgeCalled, solidOf, type Trouble, useLook } from "./look";
import { useBlend } from "./state";

/** The panel only has the edge on the original, but the message names the one that fails. */
const isNamedIn =
  ({ message }: Trouble) =>
  ({ name }: { name: string }) =>
    message.includes(`"${name}"`);

/**
 * What can be in front of an edge: the part as it was before the step, as the fillet of an inner corner
 * is in front of where its edge was, and the other parts as the view has them.
 */
function InFront({ part }: { part: string }) {
  const others = useVisibleParts().flatMap(({ solid }) => (solid.id === part ? [] : [solid]));
  const own = solidOf(part);
  return <Covers solids={[...others, ...(own ? openedUp([own]) : [])]} />;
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
  const isOnEdge = hovered?.kind === "edge" && hovered.part === (draft?.part ?? hovered.part);
  const over = isOnEdge ? hovered : undefined;
  const alsoAimed = useOnCopies(
    over ? [over.name] : [],
    draft && over && { ...draft, part: over.part },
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
      {!showsAll && part && <InFront part={part} />}
      {draft.groups.flatMap(({ edges }, at) =>
        edges.map((name, place) => {
          const edge = edgeCalled(name, draft.part);
          const isWrong = troubles?.some(
            (it) => it.group === at && it.edge === place && !alsoPicked.some(isNamedIn(it)),
          );
          return (
            edge &&
            edge !== aimed && (
              <WideLine key={name} points={edge.line} width={4} {...look(isWrong)} />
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
