import type { Position } from "@/format";
import { Dot } from "@/view/Parts";
import { WideLine } from "@/view/WideLine";

/** Handles, each as a thin line from its point to a dot that can be dragged. */
export function HandleLines({ handles }: { handles: { from: Position; to: Position }[] }) {
  return handles.map(({ from, to }, index) => (
    // Handles have no ids, and their number only changes with the selection.
    // oxlint-disable-next-line react/no-array-index-key
    <group key={index}>
      <WideLine points={[...from, 0, ...to, 0]} color="hovered" width={1.25} onTop />
      <Dot at={[...to, 0]} color="hovered" size={10} />
    </group>
  ));
}

/** The way to the corner of a conic, and a dot on top of the curve to drag it by. */
export function BulgeLines({ bulges }: { bulges: { to: Position; guide: Position[] }[] }) {
  return bulges.map(({ to, guide }, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- As above.
    <group key={index}>
      <WideLine points={guide.flatMap((at) => [...at, 0])} color="hovered" width={1.25} onTop />
      <Dot at={[...to, 0]} color="hovered" size={10} />
    </group>
  ));
}
