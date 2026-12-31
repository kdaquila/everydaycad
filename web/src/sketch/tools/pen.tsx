import { useMemo } from "react";

import type { Position, Sketch } from "@/format";
import { solvedIn } from "@/sketch/built";
import { endsAt, farSide, lengthOf, minus, plus, times } from "@/sketch/handles";
import { linesOf } from "@/sketch/lines";
import { openSketch, useOpenSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { changeSketch, openFile } from "@/state/file";
import { say } from "@/state/window";
import { WideLine } from "@/view/WideLine";

import { clearEditing, handlesShown, openMenu, useEditing } from "./editing/editing";
import { HandleLines } from "./editing/HandleLines";
import { deleteItems, ItemMenu } from "./editing/Menus";
import {
  clickedIn,
  clicksIn,
  closes,
  finishClick,
  forget,
  fromIn,
  goBack,
  isDrawing,
  type Landing,
  place,
  putBack,
  usePen,
} from "./editing/penPath";
import { isUsed } from "./editing/reshape";

/** Moving less than this while the button is down, in pixels, is still a click. */
const PULL = 5;

/** Where the button went down, exactly, to tell a click from a drag. */
let pressedAt: Position | undefined;

/** A click this near to the last point is on it, also without snapping. Double clicks need that. */
const SAME_PLACE = 4;

const pointAt = (sketch: Sketch, at: Position) =>
  [...solvedIn(sketch).points].find(([, there]) => lengthOf(minus(there, at)) < 1e-4)?.[0];

function landingAt({ at, id, exact, pixel }: Spot): Landing {
  const sketch = openSketch();
  const last = sketch && clickedIn(sketch, usePen.getState()).at(-1);
  const lastAt = last && solvedIn(sketch).points.get(last);
  if (id === undefined && lastAt && lengthOf(minus(lastAt, exact)) < SAME_PLACE * pixel)
    return { at: lastAt, id: last };
  // The grid can lead to a point too. A second one on top would only look joined.
  const there = id ?? (sketch && pointAt(sketch, at));
  return { at, ...(there !== undefined && { id: there }) };
}

/** What the button was pressed on, with how far the mouse was dragged since. */
function pulledTo({ at, exact, pixel }: Spot): Landing | undefined {
  const { pressed } = usePen.getState();
  if (!pressed || !pressedAt) return undefined;
  const { pull: _, ...landing } = pressed;
  const isPull = pressed.pull || lengthOf(minus(exact, pressedAt)) >= PULL * pixel;
  const pull = minus(at, pressed.at);
  return isPull && lengthOf(pull) > 0 ? { ...landing, pull } : landing;
}

function stop() {
  const { pressed } = usePen.getState();
  // The point under a button that is still down counts too.
  if (pressed) finishClick(pressed);
  const wasDrawing = isDrawing();
  forget();
  return wasDrawing || pressed !== undefined;
}

/** Takes back what the last click drew, and goes on from the one before. All else stays. */
function removeLast() {
  const sketch = openSketch();
  const clicks = sketch ? clicksIn(sketch, usePen.getState()) : [];
  const last = clicks.at(-1);
  if (!sketch || !last) {
    say("Press Esc to put the pen away, and then click what to delete.");
    return;
  }
  const { id, isNew, line } = last;
  const before = clicks.at(-2)?.id;
  // Undo can have taken the line, and its id can be on another one by now.
  const isThere = endsAt(sketch, id).some(
    ({ shape, side }) => shape.id === line && shape[farSide(side)] === before,
  );
  goBack(sketch);
  const kept = clicks.slice(0, isNew ? -1 : undefined).map((click) => click.id);
  const back = (now: Sketch) => putBack(now, last);
  if (line && isThere) deleteItems([line], false, kept, back);
  else if (isNew && !isUsed(sketch, id)) deleteItems([id], false, [], back);
  else {
    changeSketch(sketch.id, back);
    say("Went back one point. What was there already stays.");
  }
}

function Hint() {
  const sketch = useOpenSketch();
  const pen = usePen();
  if (sketch && clickedIn(sketch, pen).length)
    return "Click for a corner, or drag for a curve. Ctrl+Z takes back one point.";
  return "Click to start a line, or drag to start a curve. Right-click a point for more.";
}

/** What the next click would add, and the handles being pulled out. */
function Preview() {
  const sketch = useOpenSketch();
  const pen = usePen();
  const isOverView = useSketch((state) => state.mark !== undefined);
  const isConstruction = useSketch((state) => state.isConstruction);
  const { lines, handles } = useMemo(() => {
    const none = { lines: [], handles: [] };
    const file = openFile();
    const landing = pen.pressed ?? (isOverView ? pen.aim : undefined);
    if (!sketch || !file) return none;
    const { points } = solvedIn(sketch);
    const from = fromIn(sketch, points, pen);
    const start = from && points.get(from.id);
    const out = start && from.out ? [{ from: start, to: plus(start, from.out) }] : [];
    if (!landing) return { lines: [], handles: out };
    const placed = place(file, sketch, points, from, landing, isConstruction);
    const { pull, at, id } = landing;
    // A pull on the point it goes on from starts a new curve there, and leaves the old one alone.
    const isAgain = from !== undefined && from.id === id;
    const pulled = pull
      ? [
          { from: at, to: plus(at, pull) },
          ...(isAgain && endsAt(sketch, id).length
            ? []
            : [{ from: at, to: plus(at, times(pull, -1)) }]),
        ]
      : [];
    const added = linesOf(placed.sketch).filter((line) => line.id === placed.added);
    const isLanded = placed.added && !pull ? handlesShown(placed.sketch, [placed.added]) : [];
    return { lines: added, handles: [...(isAgain && pull ? [] : out), ...pulled, ...isLanded] };
  }, [sketch, pen, isOverView, isConstruction]);
  return (
    <>
      {lines.map(({ id, points }) => (
        <WideLine
          key={id}
          points={points.flatMap(([x, y]) => [x, y, 0])}
          color="moving"
          width={2.5}
          onTop
          isDashed={isConstruction}
        />
      ))}
      <HandleLines handles={handles} />
    </>
  );
}

/** Beside the mouse: how to finish. */
function CursorHint() {
  const sketch = useOpenSketch();
  const pen = usePen();
  const mark = useSketch((state) => state.mark);
  const isMenuOpen = useEditing((state) => state.menu !== undefined);
  if (!sketch || !mark || isMenuOpen || pen.pressed) return null;
  const clicked = clickedIn(sketch, pen);
  if (!clicked.length) return null;
  const { x, y } = mark.pixel;
  return (
    <div
      className="absolute rounded-control bg-bar/90 px-2 py-1 text-small whitespace-nowrap text-muted"
      // The mouse goes through it.
      style={{ left: x + 18, top: y + 18, pointerEvents: "none" }}
    >
      {closes(sketch, pen, pen.aim?.id)
        ? "Click to close the shape"
        : "Enter, Esc or double-click to stop"}
    </div>
  );
}

function Controls() {
  return (
    <>
      <CursorHint />
      <ItemMenu />
    </>
  );
}

export const tools: DrawingTool[] = [
  {
    id: "pen",
    Hint,
    Preview,
    Controls,
    press(spot) {
      pressedAt = spot.exact;
      const landing = landingAt(spot);
      usePen.setState({ pressed: landing, aim: landing });
    },
    drag(spot) {
      const pressed = pulledTo(spot);
      if (pressed) usePen.setState({ pressed });
    },
    release(spot) {
      const landing = pulledTo(spot);
      if (landing) finishClick(landing);
    },
    move: (spot) => usePen.setState({ aim: landingAt(spot) }),
    menu: (spot) => void openMenu(spot),
    stop,
    remove: removeLast,
    leave() {
      forget();
      clearEditing();
    },
  },
];
