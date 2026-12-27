import type { Position, Sketch } from "@/format";
import { solvedIn } from "@/sketch/built";
import { lengthOf, minus } from "@/sketch/handles";
import { openSketch, useOpenSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { changeSketch } from "@/state/file";
import { say } from "@/state/window";

import {
  clearEditing,
  handlesShown,
  handleUnder,
  hoverItem,
  itemUnder,
  openMenu,
  selectItems,
  touching,
  useEditing,
  wholeShape,
} from "./editing/editing";
import { HandleLines } from "./editing/HandleLines";
import { deleteItems, ItemMenu, TypeList } from "./editing/Menus";
import { type Drag, type Hold, movingPoints, startDrag } from "./editing/move";

/** Moving less than this while the button is down, in pixels, is still a click. */
const SLIP = 4;

interface Press {
  /** The sketch when the button went down. If it changes meanwhile, the drag is over. */
  sketch: Sketch;
  exact: Position;
  hold?: Hold;
  /** Where the drag is measured from: the point itself, or the place on a line. */
  from: Position;
  drag?: Drag;
  /** What to select if this turns out to be a click. */
  onClick?: string[];
  isHeld?: boolean;
}
let press: Press | undefined;

const cursor = (now: string) => {
  const { element } = useSketch.getState();
  if (element) element.style.cursor = now;
};

/** What dragging this item takes hold of. Alone, the outside of a circle or arc changes its size. */
function holdOn(sketch: Sketch, id: string, selected: string[]): Hold {
  const kind = sketch.shapes.find((shape) => shape.id === id)?.kind;
  const isAlone = selected.length === 1;
  if (isAlone && (kind === "circle" || kind === "arc")) return { kind: "rim", id };
  return { kind: "items", ids: selected };
}

function onPress(spot: Spot) {
  const sketch = openSketch();
  if (!sketch) return false;
  const { selected } = useEditing.getState();
  const { exact } = spot;
  const handle = handleUnder(sketch, selected, spot);
  if (handle) {
    const hold = { kind: "handle", curve: handle.shape.id, side: handle.side } as const;
    press = { sketch, exact, hold, from: exact };
    return true;
  }
  const hit = itemUnder(sketch, spot);
  if (!hit) return false;
  const { id } = hit;
  const isSelected = selected.includes(id);
  if (spot.event.shiftKey) {
    selectItems(isSelected ? selected.filter((each) => each !== id) : [...selected, id]);
    press = { sketch, exact, from: exact };
    return true;
  }
  const now = isSelected ? selected : [id];
  if (!isSelected) selectItems(now);
  const from = solvedIn(sketch).points.get(id) ?? spot.at;
  press = { sketch, exact, from, hold: holdOn(sketch, id, now), onClick: [id] };
  return true;
}

const HELD = "A constraint or dimension holds this, so it can't move that way.";

function onDrag({ at, exact, pixel }: Spot) {
  if (!press?.hold) return;
  const { sketch, hold, from } = press;
  if (openSketch() !== sketch) {
    letGo();
    return;
  }
  if (!press.drag) {
    if (lengthOf(minus(exact, press.exact)) < SLIP * pixel) return;
    const now = press;
    press.drag = startDrag(sketch, hold, from, (moving) => {
      if (press !== now) return;
      if (moving) useEditing.setState({ moving });
      else if (!now.isHeld) say(HELD);
      now.isHeld = !moving;
    });
    cursor("grabbing");
  }
  press.drag.pull(at);
}

function letGo() {
  press = undefined;
  cursor("");
  if (useEditing.getState().moving) useEditing.setState({ moving: undefined });
}

/** Saves what was dragged, as one step to undo. */
function onRelease(spot?: Spot) {
  if (spot) onDrag(spot);
  if (!press) return false;
  const { sketch, drag, onClick } = press;
  const { moving } = useEditing.getState();
  letGo();
  if (moving && moving !== sketch && openSketch() === sketch) changeSketch(sketch.id, () => moving);
  if (!drag && onClick) selectItems(onClick);
  return drag !== undefined;
}

/** What moves with the mouse, which can't snap to itself. */
function ignored() {
  if (!press?.drag || !press.hold) return [];
  const { sketch, hold } = press;
  if (hold.kind === "items") return touching(sketch, movingPoints(sketch, hold.ids));
  return [hold.kind === "rim" ? hold.id : hold.curve];
}

function Preview() {
  const saved = useOpenSketch();
  const moving = useEditing((state) => state.moving);
  const selected = useEditing((state) => state.selected);
  const sketch = moving ?? saved;
  return sketch && <HandleLines handles={handlesShown(sketch, selected)} />;
}

function Controls() {
  const sketch = useOpenSketch();
  const { selected, moving, menu } = useEditing();
  const [only] = selected;
  const isPoint = selected.length === 1 && sketch?.points.some(({ id }) => id === only);
  return (
    <>
      {sketch && only && isPoint && !moving && !menu && <TypeList sketch={sketch} id={only} />}
      <ItemMenu />
    </>
  );
}

/** What the mouse does when no tool is in use, for every kind of shape. */
export const tools: DrawingTool[] = [
  {
    id: "select",
    Preview,
    Controls,
    press: onPress,
    drag: onDrag,
    release: (spot) => void onRelease(spot),
    move(spot) {
      const sketch = openSketch();
      if (!sketch || useEditing.getState().menu) return;
      const handle = handleUnder(sketch, useEditing.getState().selected, spot);
      const hit = handle ? undefined : itemUnder(sketch, spot);
      hoverItem(hit?.id);
      cursor(handle || hit ? "grab" : "");
    },
    click: () => selectItems([]),
    doubleClick(spot) {
      const sketch = openSketch();
      const hit = sketch && itemUnder(sketch, spot);
      if (sketch && hit?.kind === "shape") selectItems(wholeShape(sketch, hit.id));
    },
    menu(spot) {
      const hit = openMenu(spot);
      if (hit) selectItems([hit.id]);
    },
    stop: () => onRelease(),
    escape() {
      if (press?.drag) {
        letGo();
        return true;
      }
      const hasAny = useEditing.getState().selected.length > 0;
      selectItems([]);
      return hasAny;
    },
    remove(closeGap) {
      const { selected } = useEditing.getState();
      if (selected.length) deleteItems(selected, closeGap);
      else say("Click what to delete first.");
    },
    leave() {
      letGo();
      clearEditing();
    },
    ignored,
  },
];
