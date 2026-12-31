import type { Position, Sketch } from "@/format";
import { lengthOf, minus, NOTHING } from "@/sketch/handles";
import { backToSketch, closeSketch, startSketch, startTool } from "@/sketch/mode";
import { drawnNow, openSketch, useSketch } from "@/sketch/state";
import { selectItems } from "@/sketch/tools/editing/editing";
import { changeSketch } from "@/state/file";
import {
  LARGEST,
  type Linework,
  sizeOf,
  SMALLEST,
  type Unit,
  UNITS,
  withLines,
} from "@/state/linework";
import { say } from "@/state/window";

import { BRING, type Bringing, placingOf, useBringing } from "./state";

/*
 * Bringing a drawing from a DXF or SVG file into the open sketch. It is shown where it would go, and
 * nothing is in the sketch before Import is pressed.
 */

const { getState: get, setState: set } = useBringing;

export function patchBringing(more: Partial<Bringing>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...more } });
}

/** Shows a drawing in the open sketch. Without one, it first asks for a plane or a flat face. */
export function bringIn(called: string, lines: Linework) {
  const before = get().draft;
  const isOpen = Boolean(useSketch.getState().open);
  if (isOpen) startTool(BRING);
  else startSketch(true);
  const unit = lines.likely;
  const hasOwnSketch = isOpen ? (before?.hasOwnSketch ?? false) : true;
  set({
    draft: {
      called,
      lines,
      unit,
      scale: UNITS[unit],
      isInPlace: lines.keeps_place,
      hasOwnSketch,
    },
  });
  backToSketch();
}

/** Gives it another size, and shows all of that. */
export function resize(scale: number, unit?: Unit) {
  patchBringing({ scale, unit, ends: undefined });
  backToSketch();
}

export function setInPlace(isInPlace: boolean) {
  patchBringing({ isInPlace });
  backToSketch();
}

/** These two places in the file are really this far apart. */
export const resizeBetween = ([a, b]: [Position, Position], distance: number) =>
  resize(distance / lengthOf(minus(b, a)));

/** Clicks a place to measure from or to. A third click starts over. */
export function clickEnd(at: Position) {
  const { draft } = get();
  if (!draft?.ends) return;
  const [first, second] = draft.ends;
  const isTwice = first && !second && lengthOf(minus(first, at)) * draft.scale < NOTHING;
  if (!isTwice) patchBringing({ ends: first && !second ? [first, at] : [at] });
}

export function whyNotBring({ lines, scale }: Bringing) {
  const size = Math.max(...sizeOf(lines)) * scale;
  if (size < SMALLEST) return `That is too small. It has to be ${SMALLEST} mm or more.`;
  if (size > LARGEST) return "That is too big. It has to be 1 km or less.";
  return undefined;
}

const isEmpty = (sketch: Sketch | undefined) => !sketch?.points.length && !sketch?.shapes.length;

export function cancelBringing() {
  const { draft } = get();
  set({ draft: undefined });
  const { open, tool } = useSketch.getState();
  if (!open || tool !== BRING) return;
  useSketch.setState({ tool: undefined });
  if (draft?.hasOwnSketch && isEmpty(openSketch())) closeSketch();
}

/** Puts it in the sketch, as one step to undo. */
export function finishBringing() {
  const { draft } = get();
  const sketch = openSketch();
  if (!draft || !sketch) return;
  const problem = whyNotBring(draft);
  if (problem) {
    say(problem);
    return;
  }
  let ids: string[] = [];
  const placing = placingOf(draft);
  changeSketch(sketch.id, (now, file) => {
    const next = withLines(file, now, draft.lines, placing);
    ids = next.ids;
    return drawnNow(now, next.sketch);
  });
  set({ draft: undefined });
  useSketch.setState({ tool: undefined });
  selectItems(ids);
  const many = ids.length === 1 ? "1 shape" : `${ids.length} shapes`;
  say(`Imported ${many} from ${draft.called} as one piece. Drag any of it to move all of it.`);
}

/** Once another tool is used, or no plane is asked for any more, there is no place for it. */
useSketch.subscribe((now, before) => {
  if (!get().draft || (now.isPicking === before.isPicking && now.tool === before.tool)) return;
  // The tool only starts after the sketch was opened.
  queueMicrotask(() => {
    const { isPicking, tool } = useSketch.getState();
    if (!isPicking && tool !== BRING) set({ draft: undefined });
  });
});
