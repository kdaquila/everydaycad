import { useEffect, useState } from "react";

import { useAreas } from "@/area/state";
import { useBlend } from "@/blend/state";
import { PICK_EDGES } from "@/blend/choices";
import { useExtrude } from "@/extrude/state";
import { PICK_SPOT } from "@/hole/choices";
import { useHole } from "@/hole/state";
import { useSelection } from "@/model/selection";
import { askFor, isChanged } from "@/plane/mode";
import { usePlane } from "@/plane/state";
import { useSection } from "@/section/state";
import { useServer } from "@/server/store";
import { SketchHint } from "@/sketch/SketchHint";
import { useSketch } from "@/sketch/state";
import { useWindow } from "@/state/window";

import { Readout } from "./Readout";
import { ThingName } from "./ThingName";

const LONG = 1000; // milliseconds. Most changes are built sooner, and need no message.

/** Whether something has been going on for a while. */
function useIsLong(isGoingOn: boolean) {
  const [isLong, setIsLong] = useState(false);
  useEffect(() => {
    if (!isGoingOn) return undefined;
    const timer = setTimeout(() => setIsLong(true), LONG);
    return () => {
      clearTimeout(timer);
      setIsLong(false);
    };
  }, [isGoingOn]);
  return isGoingOn && isLong;
}

/** What the mouse is over, else what just happened, else what is going on. */
function Message() {
  const hovered = useSelection((state) => state.hovered);
  const said = useWindow((state) => state.hovered || state.notice);
  const isFirst = useServer(({ file, solids }) => Boolean(file && !solids));
  const isSlow = useIsLong(useServer((state) => state.isBuilding));
  const engine = useServer((state) => state.engine);
  const picking = usePlane(({ draft }) => (draft && askFor(draft) ? draft : undefined));
  const isPickingAreas = useAreas((state) => state.picking !== undefined);
  const extruding = useExtrude((state) => state.draft);
  const blending = useBlend((state) => state.draft);
  const drilling = useHole((state) => state.draft);
  const isSectioning = useSection((state) => state.isOpen);
  const isSketching = useSketch((state) => state.isPicking || state.open !== undefined);

  if (hovered) return <ThingName thing={hovered} />;
  if (said) return <span>{said}</span>;
  if (picking) return `${askFor(picking)} ${isChanged(picking) ? "✗" : "Esc"} cancels.`;
  const isTurned = extruding?.kind === "revolve";
  if (extruding?.isPickingTarget)
    return isTurned
      ? "Click a line, an edge or an axis to turn around."
      : "Click the face that it goes up to.";
  if (extruding && !extruding.sketch)
    return `Click an area of the sketch to ${isTurned ? "turn" : "push"}.`;
  if (blending) return PICK_EDGES[blending.kind];
  if (drilling)
    return drilling.spots.length ? "Click more spots, or one of these to take it out." : PICK_SPOT;
  if (isPickingAreas) return "Click an area to take it, or to leave it out again.";
  if (isSectioning) return "Click a plane or a flat face to cut along.";
  if (isSketching) return <SketchHint />;
  if (engine === "failed") return "The CAD engine didn't start, so parts can't be shown.";
  if (isFirst) return engine === "loading" ? "Starting the CAD engine…" : "Building the parts…";
  return isSlow ? "Still building the last change…" : null;
}

/** Along the bottom of the view: what is going on at the left, and measurements at the right. */
export function Footer() {
  return (
    <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 flex flex-wrap-reverse items-end justify-between gap-2">
      {/* Always here, because screen readers only notice changes to something that already was. */}
      <output className="max-w-full rounded-control bg-bar/90 px-2.5 py-1.5 empty:hidden">
        <Message />
      </output>
      <Readout />
    </div>
  );
}
