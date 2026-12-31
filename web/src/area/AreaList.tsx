import { sketchIn, useCurrentDocument } from "@/state/file";
import { useLengths } from "@/units/now";

import { describeAround, useAreasOf, useIsUpToDate } from "./areas";
import { aimAt, countGone, isChosen, toggleArea } from "./mode";
import { useAreas } from "./state";

/** The areas that can be picked in the view, to pick them here instead. For any panel that needs some. */
export function AreaList() {
  const { picking, aimed } = useAreas();
  const areas = useAreasOf(picking?.sketch);
  const { area: sizeOf, unit } = useLengths();
  const isNew = useIsUpToDate(picking?.sketch);
  const sketch = sketchIn(useCurrentDocument(), picking?.sketch);
  if (!picking) return null;
  const gone = countGone(picking, areas, isNew);
  return (
    <>
      {gone > 0 && (
        <p className="text-small text-error-text">
          {gone === 1 ? "An area that was picked is" : `${gone} areas that were picked are`} not
          there any more. Pick what it should be now.
        </p>
      )}
      <fieldset className="-mx-1.5 max-h-60 overflow-y-auto" aria-label="Areas">
        {areas.map((area, index) => (
          <label
            key={`${index} ${area.around.join()}`}
            data-aimed={area === aimed || undefined}
            className="block rounded-control px-1.5 py-1 hover:bg-raised has-checked:bg-selected-row has-focus-visible:outline-2 has-focus-visible:outline-focus data-aimed:bg-raised"
            onPointerEnter={() => aimAt(area)}
            onPointerLeave={() => aimAt(undefined)}
          >
            <input
              type="checkbox"
              className="sr-only"
              checked={!area.problem && isChosen(area, picking)}
              aria-disabled={Boolean(area.problem)}
              onFocus={() => aimAt(area)}
              onBlur={() => aimAt(undefined)}
              onChange={() => toggleArea(area)}
            />
            <span className={area.problem && "text-unavailable"}>
              {sizeOf(area.size)} {unit}²
            </span>
            <span className="block text-small wrap-anywhere text-muted">
              {area.problem ?? describeAround(area, sketch)}
            </span>
          </label>
        ))}
      </fieldset>
    </>
  );
}
