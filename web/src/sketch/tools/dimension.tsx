import type { Sketch } from "@/format";
import type { Draft } from "@/sketch/dimensions/geometry";
import { askAgain, askNew, newDraft, useSizing } from "@/sketch/dimensions/sizing";
import { isFixed } from "@/sketch/axes";
import { pick, whyNotMeasure } from "@/sketch/dimensions/picks";
import { dim } from "@/sketch/solving";
import { openSketch, useOpenSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { isSame } from "@/isSame";
import { say } from "@/state/window";

import { type Kind, pickOf } from "./constraints/pairing";
import { Lit, pickUnder } from "./constraints/picking";
import { clearEditing, hoverItem, selectItems, useEditing } from "./editing/editing";
import { ItemMenu } from "./editing/Menus";

/*
 * One tool for every kind of size. What is clicked, and then where the label goes, says which one it
 * is: a line has a length and a circle a diameter, two lines have an angle or a distance.
 */

const { getState: get, setState: set } = useSizing;
const EVERY: Kind[] = ["point", "line", "round"];

const isPoint = (sketch: Sketch, id: string) => pickOf(sketch, id)?.kind === "point";

/** What a click takes next. While only a label is left to place, it takes nothing. */
function under(sketch: Sketch, spot: Spot) {
  const { picks } = get();
  if (picks.length > 1) return undefined;
  const hit = pickUnder(sketch, spot, EVERY);
  return hit && !picks.includes(hit.id) ? hit : undefined;
}

function onPress(spot: Spot) {
  const sketch = openSketch();
  if (!sketch) return false;
  dim();
  const { picks } = get();
  const hit = under(sketch, spot);
  if (hit) {
    const next = [...picks, hit.id];
    const problem = whyNotMeasure(sketch, next);
    if (problem) say(problem);
    else pick(next);
    if (!problem) set({ mouse: spot.exact });
    return true;
  }
  if (!picks.length) return false;
  const [first] = picks;
  const draft = newDraft(sketch, { picks, mouse: spot.exact });
  // A point has no size, and nothing in this sketch can change one that is outside.
  if (!draft || (picks.length === 1 && first !== undefined && isFixed(first))) return false;
  placed = draft;
  return true;
}

/** Where the label was put, while the button is still down. */
let placed: Draft | undefined;

/** The box only opens now, as the button going down takes the keyboard away from any field. */
function onRelease() {
  const sketch = openSketch();
  const draft = placed;
  placed = undefined;
  if (!draft || !sketch) return;
  hoverItem(undefined);
  selectItems([]);
  // It has this size already, so that is the one to change.
  const same = sketch.dimensions.find(
    ({ kind, items, reverse = false }) =>
      kind === draft.kind &&
      reverse === (draft.reverse ?? false) &&
      (isSame(items, draft.items) || (kind !== "angle" && isSame(items, draft.items.toReversed()))),
  );
  if (!same) askNew(sketch, draft);
  else {
    set({ picks: [], mouse: undefined });
    askAgain(same.id);
  }
}

function Hint() {
  const sketch = useOpenSketch();
  const picks = useSizing((state) => state.picks);
  const isTyping = useSizing((state) => state.box !== undefined);
  const [first] = picks;
  if (isTyping) return "Type a size or a formula, such as width / 2. Enter keeps it.";
  if (first === undefined || !sketch)
    return "Click a line, circle, arc or point to measure, or a label to change it. Esc stops.";
  if (picks.length > 1) return "Click where the label should go. Esc starts over.";
  return isPoint(sketch, first) || isFixed(first)
    ? "Now click what to measure to. Esc starts over."
    : "Click where the label should go, or something to measure to. Esc starts over.";
}

function Preview() {
  const sketch = useOpenSketch();
  const picks = useSizing((state) => state.picks);
  const draft = useSizing((state) => state.box?.draft);
  const hovered = useEditing((state) => state.hovered);
  if (!sketch) return null;
  const picked = (ids: string[]) => ids.flatMap((id) => pickOf(sketch, id) ?? []);
  const [over] = picked(hovered === undefined ? [] : [hovered]);
  return <Lit picks={picked(draft ? draft.items : picks)} hovered={over} />;
}

function clear() {
  if (!get().picks.length) return false;
  pick([]);
  return true;
}

const cursor = (now: string) => {
  const { element } = useSketch.getState();
  if (element) element.style.cursor = now;
};

export const tools: DrawingTool[] = [
  {
    id: "dimension",
    isPicking: true,
    Hint,
    Preview,
    Controls: ItemMenu, // Of the labels.
    press: onPress,
    release: onRelease,
    move(spot) {
      const sketch = openSketch();
      if (!sketch || get().box) return;
      const hit = under(sketch, spot);
      hoverItem(hit?.id);
      cursor(hit ? "pointer" : "");
      if (get().picks.length) set({ mouse: spot.exact });
    },
    // The two clicks have done all there is to do.
    doubleClick: () => {},
    escape: clear,
    stop: clear, // Enter only starts over, or it would leave the sketch halfway.
    leave() {
      placed = undefined;
      set({ picks: [], mouse: undefined });
      clearEditing();
      cursor("");
    },
  },
];
