import { choose, chooseTarget } from "@/extrude/mode";
import type { Draft } from "@/extrude/state";
import { Targets } from "@/extrude/Targets";
import type { EcadDocument } from "@/format";
import { isKnown } from "@/model/names";
import { lit } from "@/pieces/lit";
import { ToolGroup } from "@/pieces/ToolButton";
import { nameOf, ORIGIN_AXES, pickOrigin, thingOf } from "@/plane/bases";

import { aimAt, isInPlane } from "./pickAxis";

const row = "grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2";

/** The document's own axes, as buttons. Those that can't be turned around aren't here. */
function OriginAxes({ target }: { target?: string }) {
  const names = Object.keys(ORIGIN_AXES).filter(isInPlane);
  if (!names.length) return null;
  return (
    <div className={row}>
      <span />
      <ToolGroup>
        {names.map((on) => (
          <button
            key={on}
            type="button"
            aria-label={`${on} axis`}
            aria-pressed={target === on}
            className="h-control flex-1 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
            onClick={() => {
              aimAt(undefined);
              chooseTarget(on);
            }}
            onFocus={() => aimAt(pickOrigin("axis", on))}
            onBlur={() => aimAt(undefined)}
            onPointerEnter={() => aimAt(pickOrigin("axis", on))}
            onPointerLeave={() => aimAt(undefined)}
          >
            {on}
          </button>
        ))}
      </ToolGroup>
    </div>
  );
}

/** What it turns around, to click in the view, or to pick here if that is hard to do. */
export function AxisRow({ draft, document }: { draft: Draft; document: EcadDocument }) {
  const { target, lost, isPickingTarget } = draft;
  const went = draft.kind === "revolve" ? "turned" : "went";
  return (
    <>
      <div className={row}>
        <span id="turns-around" className="text-muted">
          Around
        </span>
        <button
          type="button"
          id="turns-around-button"
          aria-labelledby="turns-around turns-around-button"
          aria-pressed={isPickingTarget}
          className="min-h-control rounded-control bg-well px-2 py-1 text-left wrap-anywhere hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
          onClick={() => choose({ isPickingTarget: !isPickingTarget })}
          {...lit(
            target === undefined ? undefined : thingOf({ as: "straight", on: target }, document),
          )}
        >
          {isPickingTarget
            ? "Click a line or an edge"
            : target
              ? nameOf({ as: "straight", on: target }, document)
              : "Pick an axis"}
        </button>
      </div>
      {isPickingTarget && <OriginAxes target={target} />}
      {lost && !target && (
        <p className="text-small wrap-anywhere text-error-text">
          {isKnown(lost, document)
            ? `${nameOf({ as: "straight", on: lost }, document)}, which it ${went} around,`
            : `What it ${went} around`}{" "}
          isn't there any more. Pick what it should be now.
        </p>
      )}
      <Targets draft={draft} document={document} label="Axes" fits={isInPlane} />
    </>
  );
}
