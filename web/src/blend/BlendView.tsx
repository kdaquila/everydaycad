import { useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import { WideLine } from "@/view/WideLine";

import { useOnCopies } from "./copies";
import { edgeCalled, type Trouble, useLook } from "./look";
import { useBlend } from "./state";

/** The panel only has the edge on the original, but the message names the one that fails. */
const isNamedIn =
  ({ message }: Trouble) =>
  ({ name }: { name: string }) =>
    message.includes(`"${name}"`);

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
  if (!draft) return null;
  const aimed = hovered?.kind === "edge" ? edgeCalled(hovered.name, hovered.part) : undefined;
  return (
    <>
      {draft.groups.flatMap(({ edges }, at) =>
        edges.map((name, place) => {
          const edge = edgeCalled(name, draft.part);
          const isWrong = troubles?.some(
            (it) => it.group === at && it.edge === place && !alsoPicked.some(isNamedIn(it)),
          );
          return (
            edge &&
            edge !== aimed && (
              <WideLine
                key={name}
                points={edge.line}
                color={isWrong ? "error" : "selected"}
                width={4}
                order={isWrong ? 2 : 1}
                onTop
              />
            )
          );
        }),
      )}
      {alsoPicked.map(({ name, line }) => (
        <WideLine
          key={name}
          points={line}
          color={troubles?.some((it) => isNamedIn(it)({ name })) ? "error" : "selected"}
          width={3}
          onTop
        />
      ))}
      {alsoAimed.map(({ name, line }) => (
        <WideLine key={name} points={line} color="hovered" width={3} onTop />
      ))}
      {aimed && <WideLine points={aimed.line} color="hovered" width={4} onTop />}
    </>
  );
}
