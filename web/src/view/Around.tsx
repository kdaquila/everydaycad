import type { Face, Solid } from "@/server/shapes";

import { WideLine } from "./WideLine";

/** The edges around a face. */
export function Around({
  solid,
  face,
  color,
}: {
  solid: Solid;
  face: Face;
  color: "selected" | "hovered";
}) {
  const place = solid.faces.indexOf(face);
  return solid.edges
    .filter(({ faces }) => faces.includes(place))
    .map((edge) => (
      <WideLine
        key={edge.line.slice(0, 6).join()}
        points={edge.line}
        color={color}
        width={4}
        onTop
      />
    ));
}
