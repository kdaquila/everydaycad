import { commandOf, runCommand } from "@/commands/commands";
import { copyText, isCopyable } from "@/model/copyName";
import { factsOf, isApproximate, show, unitOf, useGap } from "@/model/readout";
import { usePlacedSolids } from "@/model/open";
import { useSelection } from "@/model/selection";
import { useSketch } from "@/sketch/state";
import { useWindow } from "@/state/window";
import { useLengths } from "@/units/now";
import { useView } from "@/view/view";

import { ThingName } from "./ThingName";

/** Says what is selected, and its measurements. Click its name or a number to copy it. */
export function Readout() {
  const selected = useSelection((state) => state.selected);
  const only = selected.length === 1 ? selected[0] : undefined;
  const solids = usePlacedSolids();
  const facts = factsOf(selected, solids, useGap(selected));
  const isSketching = useSketch((state) => state.open !== undefined);
  const mark = useSketch((state) => state.mark);
  const showGrid = useWindow((state) => state.showGrid);
  const lengths = useLengths();
  const step = useView((view) => lengths.grid(view.pose.distance).step);
  return (
    <section
      aria-label="Measurements"
      className="ml-auto flex flex-wrap overflow-hidden rounded-control bg-bar/90 text-muted tabular-nums"
    >
      {selected.length > 1 && (
        <span className="px-2.5 py-1.5 text-text">{selected.length} selected</span>
      )}
      {only && !isCopyable(only) && (
        <span className="px-2.5 py-1.5">
          <ThingName thing={only} />
        </span>
      )}
      {only && isCopyable(only) && (
        <button
          type="button"
          title="Click to copy the name"
          className="pointer-events-auto px-2.5 py-1.5 hover:bg-raised"
          onClick={() => runCommand(commandOf("copyName"))}
        >
          <ThingName thing={only} />
        </button>
      )}
      {facts.map((fact) => (
        <button
          key={fact.label}
          type="button"
          title="Click to copy"
          className="pointer-events-auto px-2.5 py-1.5 hover:bg-raised"
          onClick={() => void copyText(show(fact, false, lengths))}
        >
          {fact.label}{" "}
          <span className="text-text">
            {show(fact, true, lengths)}
            {unitOf(fact, lengths)}
          </span>
        </button>
      ))}
      {facts.length > 0 && isApproximate(selected, solids) && (
        <span
          className="px-2.5 py-1.5"
          title="A mesh only comes close to the shape it was made from"
        >
          Approximate
        </span>
      )}
      {!selected.length && !isSketching && <span className="px-2.5 py-1.5">Nothing selected</span>}
      {mark && (
        <span className="px-2.5 py-1.5">
          x <span className="text-text">{lengths.size(mark.at[0], true)}</span> y{" "}
          <span className="text-text">{lengths.size(mark.at[1], true)}</span> {lengths.unit}
        </span>
      )}
      {showGrid && <span className="px-2.5 py-1.5">Grid {lengths.full(step)}</span>}
    </section>
  );
}
