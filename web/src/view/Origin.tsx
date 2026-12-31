import { useShownOrigin } from "@/hiding/eyes";
import { usePointed } from "@/hiding/pointed";
import { useMirroring } from "@/mirror/state";
import { AXIS_NAMES, isOrigin, PLANE_NAMES } from "@/model/origin";
import { useSelection } from "@/model/selection";
import { usePlane } from "@/plane/state";
import { useQuick } from "@/quick/state";
import { useSection } from "@/section/state";
import { planeSquares } from "@/sketch/originPlanes";
import { AXIS_COLORS, Square } from "@/sketch/Planes";
import { useSketch } from "@/sketch/state";

import { Dot } from "./Parts";
import { AXIS_SIZE, useView } from "./view";
import { WideLine } from "./WideLine";

const colorOf = (look: "aimed" | "selected" | "faint", plain: string) =>
  look === "faint" ? plain : look === "aimed" ? "hovered" : "selected";

/** Whether something asks for a plane. `Planes` draws all of the origin for that. */
function useIsAsking() {
  const isSketching = useSketch((state) => state.isPicking);
  const isPlacing = usePlane(({ draft }) => draft !== undefined && !draft.picks.some(Boolean));
  const isStarting = useQuick(
    ({ draft }) => draft !== undefined && draft.kind !== "pipe" && !draft.spot,
  );
  const isMirroring = useMirroring(({ draft }) => draft?.picking === "across");
  return isSketching || isPlacing || isStarting || isMirroring;
}

/**
 * The axes, planes and point that every document has. One that is selected, or that the mouse is on in
 * the list, shows even if it is hidden.
 */
export function Origin() {
  const shown = useShownOrigin();
  const pose = useView((view) => view.pose);
  const selected = useSelection((state) => state.selected);
  const pointed = usePointed((state) => state.pointed);
  const aimedBySection = useSection((state) => state.aimed);
  const aimedByPlane = usePlane((state) => state.aimed?.on);
  const isSketchOpen = useSketch((state) => state.open !== undefined);
  if (useIsAsking()) return null;
  /** How it is drawn, or nothing if it isn't. */
  const lookOf = (name: string) => {
    if (pointed && isOrigin(pointed) && pointed.name === name) return "aimed";
    if (name === aimedBySection || name === aimedByPlane) return "aimed";
    if (selected.some((thing) => isOrigin(thing) && thing.name === name)) return "selected";
    // A sketch has axes of its own.
    return shown.includes(name) && !isSketchOpen ? "faint" : undefined;
  };
  const point = lookOf("origin");
  const planes = PLANE_NAMES.filter(lookOf);
  return (
    <>
      {AXIS_NAMES.map((name, index) => {
        const look = lookOf(name);
        const end = [0, 0, 0].with(index, AXIS_SIZE);
        return (
          look && (
            <WideLine
              key={name}
              points={[0, 0, 0, ...end]}
              color={colorOf(look, AXIS_COLORS[index]!)}
              width={look === "faint" ? 3 : 5}
              onTop={look !== "faint"}
            />
          )
        );
      })}
      {planeSquares(pose, [], planes).map((square) => (
        <Square key={square.on} square={square} look={lookOf(square.on)!} />
      ))}
      {point && <Dot at={[0, 0, 0]} color={colorOf(point, "light")} size={12} />}
    </>
  );
}
