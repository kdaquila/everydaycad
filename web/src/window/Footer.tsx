import { useEffect, useState } from "react";

import { useAreas } from "@/area/state";
import { askFor as askForArray } from "@/array/choices";
import { useArray } from "@/array/state";
import { askFor as askForMirror } from "@/mirror/choices";
import { useMirroring } from "@/mirror/state";
import { useCombine } from "@/combining/state";
import { useBlend } from "@/blend/state";
import { askForFace } from "@/shell/choices";
import { askForMore } from "@/loft/choices";
import { useLoft } from "@/loft/state";
import { useShell } from "@/shell/state";
import { askForRound } from "@/thread/choices";
import { useThread } from "@/thread/state";
import { PICK_EDGES } from "@/blend/choices";
import { goesRound, useExtrude } from "@/extrude/state";
import { PICK_SPOT } from "@/hole/choices";
import { useHole } from "@/hole/state";
import { askFor as askForQuick } from "@/quick/choices";
import { useQuick } from "@/quick/state";
import { askFor as askForPlace } from "@/joint/mode";
import { useJoint } from "@/joint/state";
import { useGrouping } from "@/grouping/state";
import { isSame, useSelection } from "@/model/selection";
import { askFor } from "@/plane/mode";
import { Icon } from "@/pieces/Icon";
import { usePlane } from "@/plane/state";
import { useSection } from "@/section/state";
import { useAsDrawn, useHidesTwins, useMovedParts } from "@/model/open";
import { KEEP_CLEAR } from "@/material/placing";
import { PartHint } from "@/move/PartHint";
import { useMove } from "@/move/state";
import { useServer } from "@/server/store";
import { SketchHint } from "@/sketch/SketchHint";
import { useSketch } from "@/sketch/state";
import { useWindow } from "@/state/window";
import { Said } from "@/pieces/Said";

import { Readout } from "./Readout";
import { ScriptLabel } from "./ScriptAtWork";
import { LeftOut } from "./LeftOut";
import { NothingShows } from "./NothingShows";
import { ThingName } from "./ThingName";

const USES = { extrude: "push", revolve: "turn", sweep: "sweep" };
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
  // What is selected by itself is at the right already, with its measurements.
  const hovered = useSelection(({ hovered: thing, selected: [only, ...others] }) =>
    only && !others.length && isSame(thing, only) ? null : thing,
  );
  const pointed = useWindow((state) => state.hovered);
  const said = useWindow((state) => state.notice);
  const exact = useWindow((state) => state.exactNotice);
  const isFirst = useServer(({ file, solids }) => Boolean(file && !solids));
  const isSlow = useIsLong(useServer((state) => state.isBuilding));
  const engine = useServer((state) => state.engine);
  const picking = usePlane(({ draft }) => (draft && askFor(draft) ? draft : undefined));
  const isPickingAreas = useAreas((state) => state.picking !== undefined);
  const extruding = useExtrude((state) => state.draft);
  const blending = useBlend((state) => state.draft);
  const lofting = useLoft((state) => state.draft);
  const shelling = useShell((state) => state.draft);
  const threading = useThread((state) => state.draft);
  const repeating = useArray((state) => state.draft);
  const mirroring = useMirroring((state) => state.draft);
  const combining = useCombine((state) => state.draft);
  const drilling = useHole((state) => state.draft);
  const quick = useQuick((state) => state.draft);
  const jointing = useJoint((state) => state.draft);
  const grouping = useGrouping((state) => state.draft);
  const isSectioning = useSection((state) => state.isOpen);
  const isMoving = useMove((state) => state.isOn);
  const isSketching = useSketch((state) => state.isPicking || state.open !== undefined);

  if (hovered) return <ThingName thing={hovered} />;
  if (pointed)
    return (
      <span className="block truncate">
        <Said text={pointed} />
      </span>
    );
  if (said) return <span>{said === exact ? said : <Said text={said} />}</span>;
  if (picking) return `${askFor(picking)} Esc closes the panel.`;
  const isTurned = goesRound(extruding);
  if (extruding?.isPickingTarget)
    return isTurned
      ? "Click a line, an edge or an axis to turn around."
      : "Click the face that it goes up to.";
  if (extruding?.isPickingAbout) return "Click the point of the sketch that it scales about.";
  if (extruding && !extruding.sketch)
    return `Click an area of the sketch to ${USES[extruding.kind]}.`;
  if (extruding?.isPickingPath)
    return extruding.replacing === undefined
      ? "Click lines, curves or edges to go along, or one of them to take it out."
      : "Click the line, curve or edge that it goes along instead.";
  if (blending) return PICK_EDGES[blending.kind];
  if (lofting) return askForMore(lofting);
  if (shelling) return askForFace(shelling);
  if (threading) return askForRound(threading);
  if (repeating) return askForArray(repeating);
  if (mirroring) return askForMirror(mirroring);
  if (combining)
    return combining.part === undefined
      ? "Click the part that stays."
      : combining.others.length
        ? "Click more parts to use on it. Enter closes the panel."
        : "Click the parts to use on it.";
  if (drilling)
    return drilling.spots.length ? "Click more spots, or one of these to take it out." : PICK_SPOT;
  if (quick?.kind === "pipe")
    return quick.isPickingPath
      ? "Click lines, curves or edges to go along, or one of them to take it out."
      : "Drag the arrow to change the diameter. Enter closes the panel.";
  if (quick)
    return (
      askForQuick(quick) ?? "Drag an arrow to change a size, or click somewhere else to move it."
    );
  if (jointing) return askForPlace(jointing) ?? "Enter closes the panel.";
  if (grouping)
    return grouping.parts.length < 2
      ? "Click the parts to hold together."
      : "Click more parts, or one of these to take it out.";
  if (isPickingAreas) return "Click an area to take it, or to leave it out again.";
  if (isSectioning) return "Click a plane or a flat face to cut along.";
  if (isMoving) return <PartHint />;
  if (isSketching) return <SketchHint />;
  if (engine === "failed") return "The CAD engine didn't start, so parts can't be shown.";
  if (isFirst) return engine === "loading" ? "Starting the CAD engine…" : "Building the parts…";
  return isSlow ? "Still building the last change…" : null;
}

/** Says why moved parts are somewhere else for now, so that nobody thinks that they jumped. */
function AsDrawn() {
  const moved = useMovedParts();
  const isHiding = useHidesTwins();
  if (!useAsDrawn() || !moved[0]) return null;
  const isOne = moved.length === 1;
  return (
    <p className="mb-1.5 flex w-fit max-w-full items-center gap-2 rounded-control border border-link bg-bar px-2.5 py-1.5">
      <Icon name="move" />
      <span>
        {isOne ? `${moved[0].name} is` : "Moved parts are"} shown where{" "}
        {isOne ? "it was" : "they were"} drawn. {isOne ? "It goes" : "They go"} back to{" "}
        {isOne ? "its place" : "their places"}, the thin outline, when you're done here.
        {isHiding &&
          " Copies are right inside each other there, so you see one of them. Click another one in the list to see that."}
      </span>
    </p>
  );
}

/** Along the bottom of the view: what is going on at the left, and measurements at the right. */
export function Footer() {
  return (
    <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 flex flex-wrap-reverse items-start justify-between gap-2">
      {/* Always here, because screen readers only notice changes to something that already was. */}
      <div className="max-w-full">
        <ScriptLabel />
        <AsDrawn />
        <output className="block w-fit max-w-full rounded-control bg-bar/90 px-2.5 py-1.5 wrap-anywhere empty:hidden">
          <Message />
        </output>
        {/* Under the message, as that comes and goes with the mouse, and would move their buttons away. */}
        <div aria-live="polite" {...KEEP_CLEAR}>
          <NothingShows />
          <LeftOut />
        </div>
      </div>
      <Readout />
    </div>
  );
}
