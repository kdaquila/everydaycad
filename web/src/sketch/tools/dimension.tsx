import type { Sketch } from "@/format";
import { type Draft, spanOf } from "@/sketch/dimensions/geometry";
import { askAgain, askNew, newDraft, useSizing } from "@/sketch/dimensions/sizing";
import { AXES, isAxis, isFixed } from "@/sketch/axes";
import { pick, whyNotMeasure } from "@/sketch/dimensions/picks";
import { dim } from "@/sketch/solving";
import { openSketch, useOpenSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { finder } from "@/sketch/where";
import { isSame } from "@/isSame";
import { say } from "@/state/window";

import { type Kind, pickOf } from "./constraints/pairing";
import { Lit, pickUnder, whyNotUnder } from "./constraints/picking";
import { clearEditing, hoverItem, selectItems, useEditing } from "./editing/editing";
import { ItemMenu } from "./editing/Menus";

/*
 * One tool for every kind of size. What is clicked, and then where the label goes, says which one it
 * is: a line has a length and a circle a diameter, two lines have an angle or a distance.
 */

const { getState: get, setState: set } = useSizing;
const EVERY: Kind[] = ["point", "line", "round"];

const isPoint = (sketch: Sketch, id: string) => pickOf(sketch, id)?.kind === "point";

/**
 * Whether a click on this axis is for the label of what is picked already. In a drawing that is
 * centered on the origin, the axes run right through where labels go. So one gives way if there is
 * nothing to measure to it, or if it runs square across the line. Pick the axis first for that angle.
 */
function isLabelSpot(sketch: Sketch, first: string, axis: keyof typeof AXES) {
  if (isPoint(sketch, first) || isFixed(first)) return false;
  if (whyNotMeasure(sketch, [first, axis])) return true;
  const [a, b] = finder(sketch)(first)?.ends ?? [];
  if (!a || !b) return false;
  const [along, across] = AXES[axis].way[0] ? ([0, 1] as const) : ([1, 0] as const);
  return Math.abs(a[along] - b[along]) < 1e-4 && a[across] * b[across] < 0;
}

/** What a click takes next. While only a label is left to place, it takes nothing. */
function under(sketch: Sketch, spot: Spot) {
  const { picks } = get();
  if (picks.length > 1) return undefined;
  const hit = pickUnder(sketch, spot, EVERY);
  const [first] = picks;
  if (hit && isAxis(hit.id) && first !== undefined && isLabelSpot(sketch, first, hit.id))
    return undefined;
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
  const sayWhy = () => {
    const why = whyNotUnder(sketch, spot);
    if (why) say(why);
    return why !== undefined;
  };
  if (!picks.length) return sayWhy();
  const [first] = picks;
  const draft = newDraft(sketch, { picks, mouse: spot.exact });
  // A point has no size, and nothing in this sketch can change one that is outside.
  if (!draft || (picks.length === 1 && first !== undefined && isFixed(first))) return sayWhy();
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

const NAMES: Record<Draft["kind"], string> = {
  distance: "Distance",
  horizontal: "Horizontal distance",
  vertical: "Vertical distance",
  angle: "Angle",
  radius: "Radius",
  diameter: "Diameter",
};
/** Lines that lean less than this, in degrees, are easily taken for parallel ones. */
const NEARLY_PARALLEL = 5;

/** What a click would make now, as a sentence. The place of the mouse can change it. */
function nameOf(sketch: Sketch, draft: Draft) {
  const { kind, items } = draft;
  if (kind === "distance" && items.length === 1) return "Length.";
  const size = kind === "angle" ? spanOf(draft, finder(sketch))?.size : undefined;
  if (size !== undefined && Math.min(size, 180 - size) < NEARLY_PARALLEL)
    return "Angle, as these aren't quite parallel.";
  return `${NAMES[kind]}.`;
}

function Hint() {
  const sketch = useOpenSketch();
  const picks = useSizing((state) => state.picks);
  const mouse = useSizing((state) => state.mouse);
  const hovered = useEditing((state) => state.hovered);
  const isTyping = useSizing((state) => state.box !== undefined);
  const [first] = picks;
  if (isTyping) return "Type a size or a formula, such as width / 2. Enter keeps it.";
  if (first === undefined || !sketch)
    return "Click a line, circle, arc or point to measure, or a label to change it. Esc stops.";
  const draft = newDraft(sketch, { picks, mouse });
  const name = draft ? `${nameOf(sketch, draft)} ` : "";
  if (picks.length > 1) return `${name}Click where the label should go. Esc starts over.`;
  // On something else, a click takes that too, instead of placing the label.
  if (hovered !== undefined && hovered !== first && pickOf(sketch, hovered)) {
    const both = [first, hovered];
    const next = !whyNotMeasure(sketch, both) && newDraft(sketch, { picks: both, mouse });
    if (next)
      return `Click to measure the ${next.kind === "angle" ? "angle" : "distance"} to this. Esc starts over.`;
  }
  return isPoint(sketch, first) || isFixed(first)
    ? "Now click what to measure to. Esc starts over."
    : `${name}Click where the label should go, or something to measure to. Esc starts over.`;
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
