import type { Position, Sketch } from "@/format";
import { afterAdding, waitFor } from "@/sketch/adding";
import { isSame } from "@/isSame";
import { useServer } from "@/server/store";
import { solvedIn } from "@/sketch/built";
import { lengthOf, minus } from "@/sketch/handles";
import { middleAt } from "@/sketch/moving/closed";
import { Middles } from "@/sketch/moving/Middles";
import { copyable, movable } from "@/sketch/moving/pieces";
import { aimAtMiddle, isTurnLanding, landTurn } from "@/sketch/moving/state";
import { TurnControls } from "@/sketch/moving/TurnControls";
import { stopRattle, useRattle } from "@/sketch/rattle";
import { rulesInWords, rulesOf } from "@/sketch/rules";
import { isSameSketch } from "@/sketch/sameSketch";
import { dim, useSolving } from "@/sketch/solving";
import { openSketch, useOpenSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { changeSketch, isMadeHere } from "@/state/file";
import { capital, whoMade } from "@/state/who";
import { say, useWindow } from "@/state/window";
import { Dot } from "@/view/Parts";

import { addPointAt, aimPoint, stopAddingPoint, useAddPoint } from "./editing/addPoint";
import {
  bulgesShown,
  bulgeUnder,
  clearEditing,
  handlesShown,
  handleUnder,
  hoverItem,
  itemUnder,
  selectItems,
  touching,
  useEditing,
  wholeShape,
} from "./editing/editing";
import { BulgeLines, HandleLines } from "./editing/HandleLines";
import { deleteItems } from "./editing/changes";
import { type Drag, type Hold, type Refusal, startDrag, withAllPlaces } from "./editing/move";
import { deletePiece, dropPiece, pickPiece } from "./editing/piece";
import { pointsOf } from "./editing/reshape";
import { PieceLine } from "../PieceView";

/** Moving less than this while the button is down, in pixels, is still a click. */
const SLIP = 4;

interface Press {
  /** The sketch when the button went down. If it changes meanwhile, the drag is over. */
  sketch: Sketch;
  exact: Position;
  drag?: Drag;
  /** Whether the mouse has moved enough. */
  isDragging?: boolean;
  /** What moves with the mouse, which can't snap to itself. */
  along: string[];
  /** What to select if this turns out to be a click. */
  onClick?: string[];
  /** The line to pick a piece of instead, as it is all that was selected already. */
  pieceOf?: string;
  /** Whether a copy goes along, and what is there stays. */
  isCopy?: boolean;
  /** Whether it is held by its middle. Nothing special is there, so that only goes by the grid. */
  isByMiddle?: boolean;
  /** What was said about why it doesn't move, to say it only once. */
  refused?: string;
}
let press: Press | undefined;
/** Let go of, but the engine still has to say where that is. */
let landing: Press | undefined;

const cursor = (now: string) => {
  const { element } = useSketch.getState();
  if (element) element.style.cursor = now;
};

const allOf = (sketch: Sketch, id: string) => {
  const shape = sketch.shapes.find((each) => each.id === id);
  return shape ? [id, ...pointsOf(shape)] : [id];
};

/** Closer than this, in millimeters, two points are in the same spot. */
const SAME_SPOT = 1e-5;

/**
 * What is under the mouse. Of several points in one spot, one that can move, as that is the one to
 * drag away. After Separate, the one that comes first can be held.
 */
function underMouse(sketch: Sketch, aim: Pick<Spot, "exact" | "pixel">) {
  const hit = itemUnder(sketch, aim);
  const { loose } = useSolving.getState();
  if (hit?.kind !== "point" || loose.has(hit.id)) return hit;
  const { points } = solvedIn(sketch);
  const here = points.get(hit.id);
  const other = [...points].find(
    ([id, at]) => here && loose.has(id) && lengthOf(minus(at, here)) < SAME_SPOT,
  );
  return other ? { ...hit, id: other[0] } : hit;
}

/** What dragging this item takes hold of. Alone, the outside of a circle or arc changes its size. */
function holdOn(sketch: Sketch, id: string, selected: string[]): Hold {
  const shape = sketch.shapes.find((each) => each.id === id);
  const rules = new Set(rulesOf(sketch).map((rule) => rule.id));
  const others = selected.filter((each) => each !== id && !rules.has(each));
  // The engine only knows the ends of a curve. So it moves by one of them, and all of it comes along.
  if (shape?.kind === "curve" || shape?.kind === "conic")
    return { kind: "item", id: shape.start, others: [id, ...others] };
  return { kind: "item", id, others };
}

function onPress(spot: Spot) {
  stopRattle();
  settle();
  // For a moment, the engine is still busy with the last drag, and that mustn't get lost.
  if (isLanding()) return true;
  dim();
  const sketch = openSketch();
  if (!sketch) return false;
  if (addPointAt(sketch, spot)) return true;
  const { selected } = useEditing.getState();
  const { exact } = spot;
  const handle = handleUnder(sketch, selected, spot);
  if (handle) {
    const hold = { kind: "handle", curve: handle.shape.id, side: handle.side } as const;
    press = start({ sketch, exact, along: [handle.shape.id] }, hold, exact);
    return true;
  }
  const bulge = bulgeUnder(sketch, selected, spot);
  if (bulge) {
    const about = { sketch, exact, along: [bulge.shape.id], onClick: [bulge.shape.id] };
    press = start(about, { kind: "bulge", conic: bulge.shape.id }, exact);
    return true;
  }
  const hit = underMouse(sketch, spot);
  if (!hit) return pressMiddle(sketch, spot, selected);
  const { id } = hit;
  const isSelected = selected.includes(id);
  if (spot.event.shiftKey) {
    selectItems(isSelected ? selected.filter((each) => each !== id) : [...selected, id]);
    press = { sketch, exact, along: [] };
    return true;
  }
  const now = isSelected ? selected : [id];
  if (!isSelected) selectItems(now);
  const from = solvedIn(sketch).points.get(id) ?? spot.at;
  if (isSelected && spot.event.altKey)
    return pressCopy(sketch, { exact, onClick: [id] }, now, from);
  const along = touching(sketch, new Set(now.flatMap((each) => allOf(sketch, each))));
  const pieceOf = isSelected && selected.length === 1 && hit.kind === "shape" ? id : undefined;
  press = start({ sketch, exact, along, onClick: [id], pieceOf }, holdOn(sketch, id, now), from);
  return true;
}

/** The filled middle of a shape is all of it. What else is selected with it comes along. */
function pressMiddle(sketch: Sketch, { exact, grid, event }: Spot, selected: string[]) {
  const items = middleAt(sketch, exact);
  if (!items) return false;
  // The middle is all of it, also of a circle that a piece was picked of.
  dropPiece();
  const isSelected = items.every((id) => selected.includes(id));
  if (event.shiftKey) {
    const others = selected.filter((id) => !items.includes(id));
    selectItems(isSelected ? others : [...others, ...items]);
    press = { sketch, exact, along: [] };
    return true;
  }
  const now = isSelected ? movable(sketch, selected) : items;
  if (!isSelected) selectItems(items);
  const about = { exact, onClick: items, isByMiddle: true };
  if (isSelected && event.altKey) return pressCopy(sketch, about, now, grid);
  const along = touching(sketch, new Set(now.flatMap((each) => allOf(sketch, each))));
  press = start({ ...about, sketch, along }, { kind: "middle", items: now }, grid);
  return true;
}

/** Whether what the mouse is on is selected already, so that Alt drags a copy of it away. */
function isOnSelected(spot: Spot) {
  const sketch = openSketch();
  // Shift+Alt slides the view.
  if (!sketch || spot.event.shiftKey) return false;
  const { selected } = useEditing.getState();
  if (handleUnder(sketch, selected, spot) ?? bulgeUnder(sketch, selected, spot)) return false;
  const hit = underMouse(sketch, spot);
  const items = hit ? [hit.id] : middleAt(sketch, spot.exact);
  return Boolean(items?.every((id) => selected.includes(id)));
}

/** With Alt, a copy is dragged away. */
function pressCopy(
  sketch: Sketch,
  now: Pick<Press, "exact" | "onClick" | "isByMiddle">,
  selected: string[],
  from: Position,
) {
  const items = copyable(sketch, selected);
  if (items.length)
    press = start({ ...now, sketch, along: [], isCopy: true }, { kind: "copy", items }, from);
  else {
    say("Only whole lines and shapes can be copied. Select one of those, and Alt-drag it.");
    press = { ...now, sketch, along: [] };
  }
  return true;
}

/** Takes hold right away, so that the engine is ready once the mouse moves. */
function start(now: Press, hold: Hold, from: Position): Press {
  const { sketch } = now;
  now.drag = startDrag(
    sketch,
    hold,
    from,
    (moving, moved) => {
      if (press !== now && landing !== now) return;
      if (now.refused) {
        dim();
        if (useWindow.getState().notice === now.refused) say("");
        now.refused = undefined;
      }
      const moves = touching(sketch, new Set(moved));
      now.along = [...new Set([...now.along, ...moves])];
      useEditing.setState({ moving, moves });
    },
    (why) => {
      if (press === now || landing === now) refuse(now, why);
    },
  );
  return now;
}

const ASIDE = "This can't move that way. Pull it another way.";

/** Says why it doesn't move, and lights up what holds it. */
function refuse(now: Press, why: Refusal) {
  const { sketch } = now;
  if (why.kind === "held") useSolving.setState({ holding: why.by });
  const reason =
    why.kind === "failed"
      ? why.reason
      : why.kind === "aside"
        ? ASIDE
        : `This can't move. ${why.by.length ? `It is held by ${rulesInWords(sketch, why.by)}.` : ""}`;
  if (now.refused !== reason) say(reason);
  now.refused = reason;
}

function onDrag({ at, exact, grid, name, pixel }: Spot) {
  if (!press?.drag) return;
  if (!press.isDragging) {
    if (lengthOf(minus(exact, press.exact)) < SLIP * pixel) return;
    press.isDragging = true;
    cursor("grabbing");
  }
  press.drag.pull(press.isByMiddle ? { at: grid, exact } : { at, exact, name });
}

/** Forgets the drag, and shows the sketch as it is saved. */
function letGo() {
  for (const each of [press, landing]) each?.drag?.stop();
  press = undefined;
  landing = undefined;
  cursor("");
  if (useEditing.getState().moving) useEditing.setState({ moving: undefined, moves: [] });
}

/** Saves what was let go of as it is shown now, as one step to undo. */
function land() {
  if (!landing) return;
  const { sketch, isCopy } = landing;
  const { moving, moves } = useEditing.getState();
  letGo();
  const now = openSketch();
  dropPiece();
  if (moving && moving !== sketch && now && isSameSketch(now, sketch))
    changeSketch(sketch.id, () => withAllPlaces(moving, moves));
  // The copy is what someone goes on with.
  if (isCopy && moving && now) selectItems(copyable(moving, moves));
}

/** Whether something that was let go of isn't saved yet, as nothing is shown of it either. */
const isLanding = () => landing !== undefined || isTurnLanding();

/** Saves what was let go of right away, as far as the engine has got. */
function settle() {
  if (landing && useEditing.getState().moving) land();
  landTurn();
}

function remove(closeGap: boolean) {
  settle();
  if (isLanding()) {
    afterAdding(() => remove(closeGap));
    return;
  }
  if (deletePiece()) return;
  const { selected } = useEditing.getState();
  if (selected.length) deleteItems(selected, closeGap);
  else say("Click what to delete first.");
}

function onRelease(spot?: Spot) {
  if (spot) onDrag(spot);
  if (!press) return false;
  const { drag, isDragging, onClick, pieceOf, exact } = press;
  if (!isDragging) {
    letGo();
    if (pieceOf) pickPiece(pieceOf, exact);
    else if (onClick) selectItems(onClick);
    return false;
  }
  landing = press;
  press = undefined;
  cursor("");
  const now = landing;
  const last = drag?.finish();
  if (last)
    waitFor(
      last.then(() => {
        if (landing === now) land();
      }),
    );
  else land();
  return true;
}

/** Someone else can change the sketch in the middle of a drag. What they did stays, and the drag is over. */
useServer.subscribe((now, before) => {
  const held = press ?? landing;
  if (!held) return;
  if (now.connection !== before.connection) {
    letGo();
    if (held.isDragging) say("The connection was lost, so what you dragged went back.");
    return;
  }
  if (now.file === before.file) return;
  const sketch = openSketch();
  const isSameSize = isSame(now.file?.variables, before.file?.variables);
  if (sketch && isSameSize && isSameSketch(sketch, held.sketch)) return;
  const wasDragged = held.isDragging && !isMadeHere();
  const what = isSameSize ? "this sketch" : "a variable";
  letGo();
  if (!wasDragged) return;
  // Who it was can come right after the change itself.
  queueMicrotask(() => {
    const { notice } = useServer.getState();
    const by = notice?.kind === "news" && notice !== before.notice ? notice.by : [];
    const isYou = by.length > 0 && by.every(({ kind }) => kind === "you");
    const who = isYou ? "Another window" : capital(whoMade(by));
    say(`${who} changed ${what} during your drag, so what you dragged went back.`);
  });
});

function Preview() {
  const saved = useOpenSketch();
  const moving = useEditing((state) => state.moving);
  const selected = useEditing((state) => state.selected);
  const pointAt = useAddPoint(({ at }) => at);
  const played = useRattle((state) => state.shown);
  const sketch = moving ?? saved;
  return (
    sketch && (
      <>
        <Middles sketch={played ?? sketch} isMoving={(played ?? moving) !== undefined} />
        <HandleLines handles={handlesShown(sketch, selected)} />
        <BulgeLines bulges={bulgesShown(sketch, selected)} />
        {!moving && <PieceLine />}
        {pointAt && <Dot at={[...pointAt, 0]} color="moving" />}
      </>
    )
  );
}

function Controls() {
  const sketch = useOpenSketch();
  const selected = useEditing((state) => state.selected);
  const items = sketch ? movable(sketch, selected) : [];
  return sketch && items.length > 0 && <TurnControls sketch={sketch} items={items} />;
}

/** What the mouse does when no tool is in use, for every kind of shape. */
export const tools: DrawingTool[] = [
  {
    id: "select",
    Preview,
    Controls,
    press: onPress,
    takesAlt: isOnSelected,
    drag: onDrag,
    release: (spot) => void onRelease(spot),
    move(spot) {
      const sketch = openSketch();
      if (landing) return;
      if (!sketch) return;
      if (aimPoint(sketch, spot)) {
        hoverItem(undefined);
        aimAtMiddle(undefined);
        cursor("crosshair");
        return;
      }
      const { selected } = useEditing.getState();
      const handle = handleUnder(sketch, selected, spot) ?? bulgeUnder(sketch, selected, spot);
      const hit = handle ? undefined : underMouse(sketch, spot);
      hoverItem(hit?.id);
      const middle = handle || hit ? undefined : middleAt(sketch, spot.exact);
      aimAtMiddle(middle);
      cursor(handle || hit || middle ? "grab" : "");
    },
    click: () => selectItems([]),
    doubleClick(spot) {
      const sketch = openSketch();
      const hit = sketch && underMouse(sketch, spot);
      dropPiece();
      if (sketch && hit?.kind === "shape") selectItems(wholeShape(sketch, hit.id));
    },
    rightClick(spot) {
      const sketch = openSketch();
      if (!sketch) return undefined;
      const hit = underMouse(sketch, spot);
      return hit ? [hit.id] : middleAt(sketch, spot.exact);
    },
    stop: () => onRelease() || stopRattle() || stopAddingPoint(),
    escape() {
      if (stopRattle()) return true;
      if (press?.isDragging) {
        letGo();
        return true;
      }
      if (stopAddingPoint() || dropPiece()) return true;
      const hasAny = useEditing.getState().selected.length > 0;
      selectItems([]);
      return hasAny;
    },
    remove,
    settle,
    leave() {
      stopRattle();
      settle();
      // What isn't shown yet is still saved once it is.
      if (landing) press = undefined;
      else letGo();
      aimAtMiddle(undefined);
      clearEditing();
    },
    ignored: () => {
      if (!press?.isDragging) return [];
      return press.isByMiddle ? "everything" : press.along;
    },
  },
];
