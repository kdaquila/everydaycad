import { cn } from "cn";
import {
  type FormEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Vector3 } from "three";

import { Button } from "@/components/ui/button";
import { NumberInput } from "@/pieces/NumberInput";
import { alongLine } from "@/extrude/arrow";
import type { ShownPart } from "@/model/open";
import { useWholeParts } from "@/section/shown";
import { groundedIn, hangsOnJoints } from "@/state/bodies";
import { useCurrentDocument } from "@/state/file";
import { useSelection } from "@/model/selection";
import { isSame } from "@/isSame";
import { ApplyButton } from "@/pieces/ApplyButton";
import { EDGE, type Pixel, placeBeside } from "@/pieces/beside";
import { Tip } from "@/pieces/Tip";
import { keepClear, usePanelsIn } from "@/sketch/clear";
import { meet, type Plane } from "@/sketch/plane";
import { lensOf, pixelIn } from "@/view/lens";
import { axes } from "@/view/orbit";
import { type Lens, rayAt } from "@/view/pick";
import { IN_VIEW, SLIP } from "@/view/useMouse";
import { useView } from "@/view/view";
import { useLengths } from "@/units/now";
import { forFile } from "@/units/typing";

import {
  dragTo,
  dropDrag,
  isDragging,
  letGo,
  partToMove,
  putBack,
  shiftBy,
  takeHold,
} from "./mode";
import { isStaying, useJoints } from "./joined";
import type { Typed } from "./mode";
import { cornersOf, howFar, middleOf, WAYS } from "./shift";
import { placingOf, pointIn } from "./placing";
import { AXES, type Axis, type Handle as MoveHandle, useMove } from "./state";
import { inSteps, isSnapping } from "./usePartMouse";

/* Beside the part that is moved: arrows to move it, rings to turn it, and exact amounts to type. */

const LONG = 112; // pixels from the middle to the tip of an arrow
const RING = 0.72; // how far out the rings are, as a part of that
const TIP = 11; // pixels
const REACH = 14; // how wide the lines are for the mouse, in pixels
const STEP = 15; // degrees that a ring stops at
const ASIDE = 20; // pixels between the part and the box
const FOOTER = 40; // pixels for what is said along the bottom
const [WIDTH, HEIGHT] = [336, 154]; // about as big as the box gets
// In a view with no room for that, it has more rows.
const [NARROW, NARROW_HEIGHT] = [234, 222];

const STROKES: Record<Axis, string> = {
  X: "stroke-axis-x",
  Y: "stroke-axis-y",
  Z: "stroke-axis-z",
};
const FILLS: Record<Axis, string> = { X: "fill-axis-x", Y: "fill-axis-y", Z: "fill-axis-z" };
const TEXTS: Record<Axis, string> = { X: "text-axis-x", Y: "text-axis-y", Z: "text-axis-z" };

/** Dark on both sides, so that they stand out on a part of any color. */
const RIM = "stroke-bar/80 stroke-6";

const inShort = (value: number) => String(Math.round(value * 100) / 100 + 0);
const wayOf = (axis: Axis) => new Vector3(...WAYS[axis]);

function pixelOf(at: Vector3, { camera, width, height }: Lens): Pixel {
  const { x, y } = at.clone().project(camera);
  return { x: ((x + 1) / 2) * width, y: ((1 - y) / 2) * height };
}

export function MoveControls() {
  const isOn = useMove((state) => state.isOn);
  return isOn && <Controls />;
}

function Controls() {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const selected = useSelection((state) => state.selected);
  const parts = useWholeParts();
  const isHeld = useMove((state) => state.drag !== undefined);
  const part = partToMove(selected, parts);

  useEffect(() => {
    if (!isHeld) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      dropDrag();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [isHeld]);
  useEffect(() => {
    // The wheel zooms the view, also when the mouse is on one of these.
    const passOn = (event: WheelEvent) => {
      event.preventDefault();
      const view = element?.closest("main")?.firstElementChild;
      view?.dispatchEvent(new WheelEvent(event.type, event));
    };
    element?.addEventListener("wheel", passOn, { passive: false });
    return () => element?.removeEventListener("wheel", passOn);
  }, [element]);

  return (
    <section
      ref={setElement}
      aria-label="Move part"
      className="pointer-events-none absolute inset-0 overflow-clip"
    >
      {element && part && <Beside key={part.solid.id} {...{ part, parts, element }} />}
    </section>
  );
}

const boundsOf = (spots: Pixel[]) => ({
  left: Math.min(...spots.map(({ x }) => x)),
  right: Math.max(...spots.map(({ x }) => x)),
  top: Math.min(...spots.map(({ y }) => y)),
  bottom: Math.max(...spots.map(({ y }) => y)),
});

interface BesideProps {
  part: ShownPart;
  parts: ShownPart[];
  element: HTMLElement;
}

function Beside({ part, parts, element }: BesideProps) {
  const joined = useJoints((state) => state.isLoose);
  useView(); // The view moving is what moves these.
  const drag = useMove((state) => state.drag);
  const panels = usePanelsIn(element);
  const { drawn, place } = part;
  const lens = lensOf(element);
  const middle = pointIn(placingOf(place), middleOf(drawn));
  // During a drag the box stays where it is, or it would jump from side to side.
  const rest = drag ? drag.start : place;
  const center = pixelOf(pointIn(placingOf(rest), middleOf(drawn)), lens);
  // The arrows can stick out of a small part.
  const reach = [center.x - LONG, center.x + LONG].map((x, i) => ({
    x,
    y: center.y + (i ? LONG : -LONG),
  }));
  const own = [...cornersOf(drawn, rest).map((at) => pixelOf(at, lens)), ...reach];
  const isNarrow = lens.width < WIDTH + 2 * EDGE;
  const size = isNarrow
    ? { width: NARROW, height: NARROW_HEIGHT }
    : { width: WIDTH, height: HEIGHT };
  const view = { width: lens.width, height: lens.height - FOOTER };
  // Parts with joints move together, so it stays off all of them if there is room for that.
  const together = parts.filter(({ solid }) => joined.has(solid.id));
  const all = together.flatMap((it) =>
    cornersOf(it.drawn, drag?.joined ? drag.joined.from(it.solid.id) : it.place).map((at) =>
      pixelOf(at, lens),
    ),
  );
  const whole = boundsOf([...own, ...(joined.has(part.solid.id) ? all : [])]);
  const beside = placeBeside(whole, size, view, ASIDE);
  const isOff =
    beside.y >= whole.bottom || beside.x >= whole.right || beside.x + size.width <= whole.left;
  const spot = isOff ? beside : placeBeside(boundsOf(own), size, view, ASIDE);
  const box = keepClear(spot, size, panels, view);
  return (
    <>
      {drag?.handle.kind !== "part" && <Handles {...{ part, element, lens, middle }} />}
      {/* What moves along would go behind it, and the amounts say little then. */}
      {!(drag?.joined && drag.handle.kind === "part") && (
        <MoveBox part={part} place={box} isNarrow={isNarrow} />
      )}
    </>
  );
}

// The arrows and rings

interface HandlesProps {
  part: ShownPart;
  element: HTMLElement;
  lens: Lens;
  /** Where the middle of the part is now. */
  middle: Vector3;
}

function Handles({ part, element, lens, middle }: HandlesProps) {
  const drag = useMove((state) => state.drag);
  const { right, back } = axes(useView((view) => view.pose));
  const center = pixelOf(middle, lens);
  // How many millimeters a pixel is at the part, which is more for one that is further away.
  const beside = pixelOf(middle.clone().add(right), lens);
  const long = LONG / (Math.hypot(beside.x - center.x, beside.y - center.y) || 1);
  const isShown = (handle: MoveHandle) => !drag || isSame(drag.handle, handle);
  /** How much of a way is seen from the side. */
  const across = (way: Vector3) => 1 - Math.abs(way.dot(back));

  const rayOf = (event: { x: number; y: number }) => {
    const { x, y } = pixelIn(element, event);
    return rayAt(lensOf(element), x, y);
  };
  const { id } = part.solid;

  const arrow = (axis: Axis, index: number) => {
    const way = wayOf(axis);
    // Seen from its end it can't be dragged.
    if (!isShown({ kind: "move", axis }) || across(way) < 0.02) return null;
    const tip = pixelOf(middle.clone().addScaledVector(way, long), lens);
    const press = (event: PointerEvent) => {
      const grip = alongLine(middle, way, rayOf(event.nativeEvent));
      if (grip === undefined) return undefined;
      return (now: PointerEvent) => {
        const at = alongLine(middle, way, rayOf(now.nativeEvent));
        if (at === undefined) return;
        const by: [number, number, number] = [0, 0, 0];
        by[index] = inSteps(at - grip, now.nativeEvent);
        dragTo({ by });
      };
    };
    const line = `M${center.x} ${center.y}L${tip.x} ${tip.y}`;
    const angle = (Math.atan2(tip.y - center.y, tip.x - center.x) * 180) / Math.PI;
    return (
      <Handle
        key={`move ${axis}`}
        name={`Move along ${axis}`}
        press={press}
        part={id}
        handle={{ kind: "move", axis }}
      >
        <path d={line} className={RIM} />
        <path d={line} className={cn(STROKES[axis], "stroke-3")} />
        <path
          d={`M0 0 L${-TIP} ${-TIP * 0.45} L${-TIP} ${TIP * 0.45} Z`}
          transform={`translate(${tip.x} ${tip.y}) rotate(${angle}) translate(${TIP * 0.7} 0)`}
          className={cn(FILLS[axis], "stroke-bar")}
        />
        <path d={line} stroke="transparent" strokeWidth={REACH} />
      </Handle>
    );
  };

  const ring = (axis: Axis, index: number) => {
    const out = wayOf(axis);
    // Seen from the side it is only a line, with nothing to go round.
    if (!isShown({ kind: "turn", axis }) || Math.abs(out.dot(back)) < 0.12) return null;
    const [x, y] = [wayOf(AXES[(index + 1) % 3]!), wayOf(AXES[(index + 2) % 3]!)];
    const plane: Plane = { at: middle, x, y, out };
    const spotAt = (angle: number) =>
      middle
        .clone()
        .addScaledVector(x, Math.cos(angle) * long * RING)
        .addScaledVector(y, Math.sin(angle) * long * RING);
    // Only the quarter between the arrows, until it is held.
    const isWhole = drag !== undefined;
    const spots = Array.from({ length: isWhole ? 49 : 13 }, (_, step) =>
      pixelOf(
        spotAt(isWhole ? (step / 24) * Math.PI : 0.12 + (step / 12) * (Math.PI / 2 - 0.24)),
        lens,
      ),
    );
    const line = `M${spots.map((spot) => `${spot.x} ${spot.y}`).join("L")}`;
    const angleAt = (event: PointerEvent) => {
      const at = meet(plane, rayOf(event.nativeEvent))?.at;
      return at && (Math.atan2(at[1], at[0]) * 180) / Math.PI;
    };
    const press = (event: PointerEvent) => {
      let last = angleAt(event);
      let turned = 0;
      if (last === undefined) return undefined;
      return (now: PointerEvent) => {
        const angle = angleAt(now);
        if (angle === undefined || last === undefined) return;
        // The short way from the last place, so that it can go round more than once.
        turned += ((((angle - last + 180) % 360) + 360) % 360) - 180;
        last = angle;
        dragTo({
          angle: isSnapping(now.nativeEvent)
            ? Math.round(turned / STEP) * STEP
            : Math.round(turned * 100) / 100,
        });
      };
    };
    const grip = spots[6]!;
    return (
      <Handle
        key={`turn ${axis}`}
        name={`Turn around ${axis}`}
        press={press}
        part={id}
        handle={{ kind: "turn", axis }}
      >
        <path d={line} className={cn(RIM, "fill-none")} />
        <path d={line} className={cn(STROKES[axis], "fill-none stroke-[2.5]")} />
        {!isWhole && (
          <circle
            cx={grip.x}
            cy={grip.y}
            r="6"
            className={cn(FILLS[axis], "stroke-bar stroke-[1.5]")}
          />
        )}
        <path d={line} fill="none" stroke="transparent" strokeWidth={REACH} />
      </Handle>
    );
  };

  return (
    <svg className="absolute size-full" aria-hidden="true">
      {AXES.map(ring)}
      {AXES.map(arrow)}
      <circle cx={center.x} cy={center.y} r="4" className="fill-text stroke-bar" />
    </svg>
  );
}

/** One arrow or ring. `press` gives back what each move of the mouse does, if it can be held there. */
function Handle({
  handle,
  name,
  part,
  press,
  children,
}: {
  handle: MoveHandle;
  name: string;
  part: string;
  press: (event: PointerEvent) => ((now: PointerEvent) => void) | undefined;
  children: ReactNode;
}) {
  const held = useRef<{
    move: (now: PointerEvent) => void;
    x: number;
    y: number;
    isMoved: boolean;
  }>(undefined);
  const end = (isKept: boolean) => {
    const isMoved = held.current?.isMoved;
    held.current = undefined;
    if (!isMoved || !isDragging()) return;
    if (isKept) letGo();
    else dropDrag();
  };
  return (
    <g
      {...IN_VIEW}
      data-handle={name}
      className="pointer-events-auto cursor-grab touch-none hover:brightness-150 active:cursor-grabbing"
      onPointerDown={(event) => {
        const move = event.button === 0 ? press(event) : undefined;
        if (!move) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        held.current = { move, x: event.clientX, y: event.clientY, isMoved: false };
      }}
      onPointerMove={(event) => {
        const { current } = held;
        if (!current) return;
        if (!current.isMoved) {
          if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < SLIP) return;
          current.isMoved = true;
          takeHold(part, handle);
        }
        // Esc or a change by someone else ended it. Only a new press starts another one.
        if (isDragging()) current.move(event);
      }}
      onPointerUp={() => end(true)}
      onPointerCancel={() => end(false)}
    >
      <title>{name}</title>
      {children}
    </g>
  );
}

// The box

/** What joints do to where a part can go. */
function JointLine({ part }: { part: string }) {
  const isLoose = useJoints((state) => state.isLoose.get(part));
  const document = useCurrentDocument();
  if (isLoose === undefined) return null;
  const said = isStaying(part, document)
    ? document && groundedIn(document).includes(part)
      ? "Grounded. What hangs on it comes along."
      : "Its rigid group is grounded. All of it comes along."
    : !isLoose
      ? "Its joints hold it in place."
      : document && hangsOnJoints(document, part)
        ? "Moves as its joints let it."
        : "Its rigid group comes along.";
  return <p className="text-small">{said}</p>;
}

/** A plain number that was typed is in the unit of the file. */
const forTheFile = ({ X, Y, Z, angle }: Typed): Typed => ({
  X: forFile(X),
  Y: forFile(Y),
  Z: forFile(Z),
  angle,
});
const NOTHING: Typed = { X: "", Y: "", Z: "", angle: "" };

const DRAWN = "It is where it was drawn.";

function MoveBox(props: { part: ShownPart; place: Pixel; isNarrow: boolean }) {
  const { part, place, isNarrow } = props;
  const { id } = part.solid;
  const lengths = useLengths();
  const drag = useMove((state) => state.drag);
  const around = useMove((state) => state.around);
  const [typed, setTyped] = useState(NOTHING);
  const isTyped = Object.values(typed).some((each) => each.trim());
  const form = useRef<HTMLFormElement>(null);
  const isBusy = useRef(false);
  /** How far it has been dragged, while that goes on. */
  const now: Typed | undefined = drag && {
    X: lengths.shortly(drag.shift.by[0]),
    Y: lengths.shortly(drag.shift.by[1]),
    Z: lengths.shortly(drag.shift.by[2]),
    angle: inShort(drag.shift.angle),
  };
  const shown = now ?? typed;
  const far = part.place && howFar(part.drawn, part.place);
  const isPlaced = useCurrentDocument()?.parts.some((it) => it.id === id && it.place);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!isTyped || isBusy.current) return; // A double click moves it once.
    isBusy.current = true;
    const isMoved = await shiftBy(id, forTheFile(typed), around).finally(() => {
      isBusy.current = false;
    });
    if (!isMoved) return;
    setTyped(NOTHING);
    // So that Ctrl+Z takes back the move, and not what was typed.
    const field = document.activeElement;
    if (field instanceof HTMLElement && form.current?.contains(field)) field.blur();
  }

  const field = (label: string, name: keyof Typed) => (
    <NumberInput
      aria-label={label}
      placeholder="0"
      inputMode="text"
      className="h-7 min-w-0 flex-1 px-1.5"
      value={shown[name]}
      readOnly={now !== undefined}
      onChange={({ target }) => setTyped({ ...typed, [name]: target.value })}
    />
  );
  return (
    <form
      ref={form}
      aria-label="Move part by"
      className={cn(
        "absolute z-10 flex flex-col gap-1.5 rounded-control bg-float p-2 whitespace-nowrap text-muted shadow-float",
        now ? "pointer-events-none" : "pointer-events-auto",
      )}
      style={{ left: place.x, top: place.y, width: isNarrow ? NARROW : WIDTH }}
      onSubmit={(event) => void submit(event)}
    >
      <div className={cn("flex items-center gap-1.5", isNarrow && "flex-wrap")}>
        <span className={cn(isNarrow && "w-full")}>Move by</span>
        {AXES.map((axis) => (
          <label key={axis} className="flex min-w-0 flex-1 items-center gap-1">
            <span className={TEXTS[axis]}>{axis}</span>
            {field(`Move along ${axis}, in ${lengths.name}`, axis)}
          </label>
        ))}
      </div>
      <div className={cn("flex items-center gap-1.5", isNarrow && "flex-wrap")}>
        Turn by
        <label className="flex w-20 items-center gap-1">
          {field("Turn, in degrees", "angle")}°
        </label>
        around
        <fieldset
          aria-label="Turn around"
          className="flex overflow-hidden rounded-control border border-line"
        >
          {AXES.map((axis) => (
            <button
              key={axis}
              type="button"
              aria-label={`Around ${axis}`}
              aria-pressed={axis === around}
              className={cn(
                "h-6.5 w-7 hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent",
                axis !== around && TEXTS[axis],
              )}
              onClick={() => useMove.setState({ around: axis })}
            >
              {axis}
            </button>
          ))}
        </fieldset>
        {!now && (
          <span className="ml-auto">
            <ApplyButton whyNot={isTyped ? undefined : "Type how far first."} />
          </span>
        )}
      </div>
      <div className="flex min-h-7 items-center justify-between gap-2 text-small">
        {isPlaced || far ? (
          <>
            <span className="whitespace-normal" title="How far it is from where it was drawn">
              {far ? `Moved ${far}` : DRAWN}
            </span>
            {/* Where only joints hold it somewhere, there is nothing to put back. */}
            {isPlaced && (
              <Tip name="Put back" help="Puts the part back where its steps drew it.">
                <Button variant="link" className="h-auto px-0" onClick={putBack}>
                  Put back
                </Button>
              </Tip>
            )}
          </>
        ) : (
          DRAWN
        )}
      </div>
      <JointLine part={id} />
    </form>
  );
}
