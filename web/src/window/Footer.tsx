import { describe } from "@/model/names";
import { useOpenDocument } from "@/model/open";
import { useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import { useWindow } from "@/state/window";

import { Readout } from "./Readout";

/** What the mouse is over, else what just happened, else what is selected. */
function Message() {
  const document = useOpenDocument();
  const hovered = useSelection((state) => state.hovered);
  const selected = useSelection((state) => state.selected);
  const said = useWindow((state) => state.hovered || state.notice);
  const isWaiting = useServer(({ file, solids }) => Boolean(file && !solids));
  const engine = useServer((state) => state.engine);

  const thing = hovered ?? (said || selected.length > 1 ? undefined : selected[0]);
  if (thing) {
    // The engine's name too, as that is what scripts and agents call it.
    const isNamed = thing.kind !== "part" && thing.kind !== "step";
    return (
      <>
        {describe(thing, document)}
        {isNamed && <span className="ml-2 text-muted">{thing.name}</span>}
      </>
    );
  }
  if (said) return <span>{said}</span>;
  if (selected.length > 1) return `${selected.length} selected`;
  if (engine === "failed") return "The CAD engine didn't start, so parts can't be shown.";
  if (isWaiting) return engine === "loading" ? "Starting the CAD engine…" : "Building the parts…";
  return null;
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
