import { cn } from "cn";

import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { useView } from "@/view/view";

import { ConstraintIcons } from "./ConstraintIcons";
import { DimensionLabels } from "./dimensions/DimensionLabels";
import { SizeBox } from "./dimensions/SizeBox";
import { backToSketch, hasTurnedAway } from "./mode";
import { useSketch } from "./state";
import { toolCalled } from "./tools";
import { isPressTaken } from "./useSketchMouse";

function BackButton() {
  // It asks again with every change of the view, and of the sketch.
  useSketch((state) => state.open);
  if (!useView(hasTurnedAway)) return null;
  return (
    <div className="pointer-events-auto absolute top-2 left-2 @max-2xl:top-12">
      <Tip
        name="Back to sketch"
        shortcut="N"
        help="Faces the sketch again and fits it in the view."
        side="bottom"
      >
        <button
          type="button"
          className="flex h-control items-center gap-2 rounded-control bg-accent pr-3 pl-2 text-small whitespace-nowrap text-on-accent hover:brightness-110"
          onClick={backToSketch}
        >
          <Icon name="back" />
          Back to sketch
        </button>
      </Tip>
    </div>
  );
}

/** Where the next point would land, and what on. */
function MarkDot() {
  const mark = useSketch((state) => state.mark);
  const isPicking = toolCalled(useSketch((state) => state.tool))?.isPicking;
  // Without a tool, nothing lands anywhere until something is dragged.
  const isDrawing = useSketch((state) => state.tool !== undefined);
  const isPickingNow = typeof isPicking === "function" ? isPicking() : isPicking;
  if (!mark || isPickingNow || !(isDrawing || isPressTaken())) return null;
  const { name, pixel } = mark;
  return (
    <div className="absolute" style={{ left: pixel.x, top: pixel.y }} aria-hidden="true">
      <span
        className={cn(
          "absolute size-2.5 -translate-1/2 rounded-full border-[1.5px] border-bar",
          name ? "bg-snapped" : "bg-hovered",
        )}
      />
      {name && (
        <span className="absolute -translate-x-1/2 -translate-y-9 rounded-control bg-snapped-tag px-1.5 py-0.5 text-small font-medium whitespace-nowrap">
          {name}
        </span>
      )}
    </div>
  );
}

/** What lies over the view while sketching. The mouse goes through it, except where a child asks for it. */
export function SketchOverlay() {
  const isOpen = useSketch((state) => state.open !== undefined);
  const Controls = toolCalled(useSketch((state) => state.tool))?.Controls;
  if (!isOpen) return null;
  return (
    <div className="pointer-events-none absolute inset-0 isolate @container">
      <BackButton />
      <DimensionLabels />
      <ConstraintIcons />
      <MarkDot />
      {Controls && (
        <div className="contents *:pointer-events-auto">
          <Controls />
        </div>
      )}
      <SizeBox />
    </div>
  );
}
