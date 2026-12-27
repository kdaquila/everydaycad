import { useMemo } from "react";

import type { Position } from "@/format";
import { DragArrow } from "@/extrude/ExtrudeView";
import { useShownParts } from "@/model/open";
import { useMadePlanes } from "@/plane/bases";
import { squareOf } from "@/sketch/originPlanes";
import { toSketch, toSpace } from "@/sketch/plane";
import { Square } from "@/sketch/Planes";
import { useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";
import { Vector3 } from "three";

import { sectionArrow } from "./arrow";
import { cutOf } from "./shown";
import { type Section, useSection } from "./state";

/** How far the frame reaches past the parts, for their size. */
const ROOM = 0.06;

/** The plane it cuts along, as a frame around all parts. */
function Frame({ section }: { section: Section }) {
  const parts = useShownParts();
  const { base } = section;
  const [left, bottom, right, top] = useMemo((): [number, number, number, number] => {
    const [least, most]: [Position, Position] = [
      [Infinity, Infinity],
      [-Infinity, -Infinity],
    ];
    const point = new Vector3();
    for (const { solid } of parts)
      for (let i = 0; i < solid.positions.length; i += 3) {
        const at = toSketch(base, point.fromArray(solid.positions, i));
        for (const axis of [0, 1] as const) {
          least[axis] = Math.min(least[axis], at[axis]);
          most[axis] = Math.max(most[axis], at[axis]);
        }
      }
    const room = ROOM * Math.max(most[0] - least[0], most[1] - least[1]);
    return [least[0] - room, least[1] - room, most[0] + room, most[1] + room];
  }, [parts, base]);
  if (!parts.length) return null;
  const plane = { ...base, at: cutOf(section).at };
  const corners: Position[] = [
    [left, bottom],
    [right, bottom],
    [right, top],
    [left, top],
    [left, bottom],
  ];
  return (
    <WideLine
      points={corners.flatMap((corner) => toSpace(plane, corner).toArray())}
      color="plane-edge"
      width={2}
    />
  );
}

/** What there is to pick from and to drag, while the panel is open. */
function Handles({ section }: { section: Section }) {
  const far = useView((view) => view.pose.distance);
  const aimed = useSection((state) => state.aimed);
  const made = useMadePlanes();
  useShownParts(); // The arrow is in the middle of them.
  const arrow = sectionArrow(far, section);
  return (
    <>
      {made.map((plane) => (
        <Square
          key={plane.on}
          square={squareOf(plane, far)}
          look={plane.on === aimed ? "aimed" : "faint"}
        />
      ))}
      <Frame section={section} />
      {arrow && <DragArrow arrow={arrow} />}
    </>
  );
}

/** What a section adds to the 3D view. The parts are cut in `Parts`. */
export function SectionView() {
  const section = useSection((state) => (state.isOpen ? state.section : undefined));
  return section && <Handles section={section} />;
}
