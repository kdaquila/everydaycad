import { useEffect, useRef } from "react";

import { useImport } from "@/importing/state";
import { nameOf, useMadePlanes } from "@/plane/bases";
import { ToolGroup } from "@/pieces/ToolButton";
import { ToolPanel } from "@/pieces/ToolPanel";
import { useCurrentDocument } from "@/state/file";

import { BringPanel } from "./bringing/BringPanel";
import { HeldDrawings } from "./bringing/HeldDrawings";
import { BRING } from "./bringing/state";
import { cancelSketch, finishSketch, PICK_ONE, startOnPlane, stopPicking } from "./mode";
import { MissingPicture } from "./PictureView";
import { ORIGIN_PLANES } from "./plane";
import { SolvingRows } from "./SolvingRows";
import { useOpenSketch, useSketch } from "./state";
import { toolCalled } from "./tools";

const row = "grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2";

/** Enter in a field only finishes that field, and gives the keyboard back to the view. */
function onOk() {
  const field = document.activeElement;
  if (field instanceof HTMLInputElement) field.blur();
  else finishSketch();
}

const aim = (aimed?: string) => useSketch.setState({ aimed });

/** The planes as buttons, for the keyboard and for when something is in front of them. */
function StartPanel() {
  const first = useRef<HTMLButtonElement>(null);
  const made = useMadePlanes();
  useEffect(() => first.current?.focus(), []);
  return (
    <ToolPanel title="New sketch" whyNotOk={PICK_ONE} onOk={() => {}} onCancel={stopPicking}>
      <div className={row}>
        <span className="text-muted">On</span>
        <ToolGroup>
          {Object.keys(ORIGIN_PLANES).map((on, index) => (
            <button
              key={on}
              ref={index ? undefined : first}
              type="button"
              aria-label={`${on} plane`}
              className="h-control flex-1 hover:bg-raised"
              onClick={() => startOnPlane(on)}
              onFocus={() => aim(on)}
              onBlur={() => aim()}
              onPointerEnter={() => aim(on)}
              onPointerLeave={() => aim()}
            >
              {on}
            </button>
          ))}
        </ToolGroup>
      </div>
      {made.length > 0 && (
        <div className="max-h-40 overflow-y-auto">
          {made.map(({ on, name }) => (
            <button
              key={on}
              type="button"
              className="block w-full truncate rounded-control px-1.5 py-1 text-left hover:bg-raised"
              onClick={() => startOnPlane(on)}
              onFocus={() => aim(on)}
              onBlur={() => aim()}
              onPointerEnter={() => aim(on)}
              onPointerLeave={() => aim()}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      <p className="text-small text-muted">Or click a plane or a flat face in the view.</p>
    </ToolPanel>
  );
}

/** The panel of the sketch that is open, or about to be. */
export function SketchPanel() {
  const isPicking = useSketch((state) => state.isPicking);
  const Options = toolCalled(useSketch((state) => state.tool))?.Options;
  const document = useCurrentDocument();
  const sketch = useOpenSketch();
  const isBusy = useImport((state) => state.draft !== undefined);
  const isBringing = useSketch((state) => state.tool === BRING);
  if (isPicking) return <StartPanel />;
  // The import has a panel of its own, in the same place.
  if (!sketch || isBusy) return null;
  if (isBringing) return <BringPanel />;
  const { name, on, part = "" } = sketch;
  return (
    <ToolPanel key={sketch.id} title={name} onOk={onOk} onCancel={cancelSketch} keepsFocus>
      <div className={row}>
        <span className="text-muted">On</span>
        <span className="truncate">{nameOf({ on, part }, document)}</span>
      </div>
      {Options && <Options />}
      <MissingPicture sketch={sketch} />
      <HeldDrawings sketch={sketch} />
      <SolvingRows />
    </ToolPanel>
  );
}
