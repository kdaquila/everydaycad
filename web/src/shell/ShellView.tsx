import { useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import { WideLine } from "@/view/WideLine";

import { faceCalled, solidOf, useLook } from "./look";
import { useShell } from "./state";

/** The edges of a face, where it was before the step. */
function around(name: string, part: string | undefined, color: "selected" | "hovered") {
  const face = faceCalled(name, part);
  const solid = solidOf(part);
  if (!face || !solid) return null;
  const place = solid.faces.indexOf(face);
  return solid.edges.flatMap((edge) =>
    edge.faces?.includes(place)
      ? [
          <WideLine
            key={`${color} ${name} ${edge.name}`}
            points={edge.line}
            color={color}
            width={4}
            onTop
          />,
        ]
      : [],
  );
}

/** What goes around the faces that were picked, as the preview has the open ones gone already. */
export function ShellView() {
  const draft = useShell((state) => state.draft);
  const hovered = useSelection((state) => state.hovered);
  // Where they are changes with these.
  useLook((state) => state.base);
  useServer((state) => state.solids);
  if (!draft) return null;
  const picked = [...draft.open, ...draft.walls.flatMap(({ faces }) => faces)];
  return (
    <>
      {picked.map((name) => around(name, draft.part, "selected"))}
      {hovered?.kind === "face" && around(hovered.name, hovered.part, "hovered")}
    </>
  );
}
