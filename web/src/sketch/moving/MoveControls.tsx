import { cn } from "cn";
import { type FormEvent, type PointerEvent, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Position, Sketch } from "@/format";
import { changeSketch } from "@/state/file";
import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { solvedIn, useBuilt } from "@/sketch/built";
import { keepClear, labelBounds, usePanelIn } from "@/sketch/clear";
import { labelsOf } from "@/sketch/dimensions/labels";
import { linesOf } from "@/sketch/lines";
import { meet, toPixel } from "@/sketch/plane";
import { outsideOf } from "@/sketch/outside";
import { useRattle } from "@/sketch/rattle";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { useEditing } from "@/sketch/tools/editing/editing";
import { type Lens, rayAt } from "@/view/pick";
import { lensOf, pixelIn } from "@/view/lens";
import { useView } from "@/view/view";

import { withPoints } from "./pieces";
import {
  askToTurn,
  rhoChange,
  canShowTurn,
  forgetTurn,
  type Held,
  letGoOfTurn,
  letItTurn,
  movedBy,
  offer,
  offerWords,
  shiftBy,
  startTurning,
  stopOffering,
  stopTurning,
  turnTo,
  type Typed,
  useMoving,
} from "./state";

/* Beside what is selected: the round handle that turns it, and exact amounts to type. */

// With room between them and the shape for the icons of its constraints, in pixels.
const ASIDE = 34; // from the shape to the box
const STEM = 44; // from the shape to the round handle
const EDGE = 16; // pixels to stay clear of the edge of the view
/** About as big as the box gets. */
const [WIDTH, HEIGHT] = [268, 40];
const HANDLE = 24; // how big the round handle is
const [OFFER_WIDTH, OFFER_HEIGHT] = [272, 150];
const STEP = 15; // degrees that the round handle snaps to

type Fields = Typed & { rho?: string };
const NOTHING: Fields = { x: "", y: "", turn: "", rho: "" };
const inShort = (value: number) => String(Math.round(value * 100) / 100 + 0);

/** The box around these in the view, in pixels. */
function boundsOf(sketch: Sketch, items: string[], pixel: (at: Position) => Pixel) {
  const mine = withPoints(sketch, items);
  const spots = [
    ...linesOf(sketch).flatMap(({ id, points }) => (mine.has(id) ? points : [])),
    ...[...solvedIn(sketch).points].flatMap(([id, at]) => (mine.has(id) ? [at] : [])),
  ].map(pixel);
  const [across, down] = [spots.map(({ x }) => x), spots.map(({ y }) => y)];
  return {
    left: Math.min(...across),
    right: Math.max(...across),
    top: Math.min(...down),
    bottom: Math.max(...down),
  };
}
type Bounds = ReturnType<typeof boundsOf>;
interface Pixel {
  x: number;
  y: number;
}

const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(value, Math.max(low, high)));

const isSeen = ({ left, right, top, bottom }: Bounds, { width, height }: Lens) =>
  right > 0 && left < width && bottom > 0 && top < height;

/** Where the box goes: under the shape, or else beside it, so that it covers none of it. */
function boxPlace({ left, right, top, bottom }: Bounds, { width, height }: Lens): Pixel {
  const x = clamp((left + right - WIDTH) / 2, EDGE, width - WIDTH - EDGE);
  const y = clamp((top + bottom - HEIGHT) / 2, EDGE, height - HEIGHT - EDGE);
  if (bottom + ASIDE + HEIGHT + EDGE < height) return { x, y: bottom + ASIDE };
  if (right + ASIDE + WIDTH + EDGE < width) return { x: right + ASIDE, y };
  if (left - ASIDE - WIDTH - EDGE > 0) return { x: left - ASIDE - WIDTH, y };
  return { x, y: height - HEIGHT - EDGE };
}

/** Asks the engine about turning these. A drag ends with a new sketch, and then it asks again. */
function Asking({ sketch, items }: { sketch: Sketch; items: string }) {
  useEffect(() => {
    if (canShowTurn(sketch, items.split(","))) void askToTurn(sketch, items.split(","));
    return forgetTurn;
  }, [sketch, items]);
  return null;
}

export function MoveControls(props: { sketch: Sketch; items: string[] }) {
  useBuilt();
  // The engine works with these as well. After a new connection it has forgotten everything.
  const variables = useServer((state) => state.file?.variables);
  const connection = useServer((state) => state.connection);
  const basis = JSON.stringify([connection, variables, outsideOf(props.sketch)]);
  return (
    <>
      {connection === "connected" && (
        <Asking key={basis} sketch={props.sketch} items={props.items.join()} />
      )}
      <Beside {...props} />
    </>
  );
}

function Beside({ sketch, items }: { sketch: Sketch; items: string[] }) {
  // The view moving is what moves these.
  useView();
  useBuilt();
  const place = useSketch((state) => state.open?.place);
  const element = useSketch((state) => state.element);
  const moving = useEditing((state) => state.moving);
  const turning = useMoving((state) => state.turning);
  const held = useMoving((state) => state.held);
  const copied = useMoving((state) => state.copied);
  const isSwaying = useRattle((state) => state.freedoms !== undefined);
  const hasTurn = canShowTurn(sketch, items);
  const panel = usePanelIn(element);
  const key = items.join();

  if (!place || !element || isSwaying) return null;
  const lens = lensOf(element);
  const pixel = (at: Position) => toPixel(place.plane, at, lens);
  const isDragged = moving !== undefined && !turning;
  const by = isDragged ? (copied ?? movedBy(sketch, moving, items)) : undefined;
  if (isDragged && !by) return null;
  const bounds = boundsOf(moving ?? sketch, items, pixel);
  if (!isSeen(bounds, lens)) return null;
  const now = by
    ? { x: inShort(by[0]), y: inShort(by[1]), turn: "" }
    : turning && { x: "", y: "", turn: inShort(turning.angle) };
  const labels = labelsOf(moving ?? sketch, pixel, []).map(labelBounds);
  const size = { width: WIDTH, height: HEIGHT };
  const box = keepClear(boxPlace(bounds, lens), size, panel, lens, labels);
  return (
    <>
      <MoveBox {...{ sketch, items, hasTurn, now }} key={key} place={box} />
      {hasTurn && held && !isDragged && (
        // It goes round from where it was before the turn.
        <TurnHandle {...{ held, element }} bounds={boundsOf(sketch, items, pixel)} />
      )}
    </>
  );
}

function MoveBox(props: {
  sketch: Sketch;
  items: string[];
  hasTurn: boolean;
  place: Pixel;
  /** How far it has been dragged, while that goes on. */
  now?: Typed;
}) {
  const { sketch, items, hasTurn, place, now } = props;
  const [typed, setTyped] = useState(NOTHING);
  const shown: Fields = now ?? typed;
  const [only] = items;
  const conic = items.length === 1 && sketch.shapes.find(({ id }) => id === only);
  const rho = conic && conic.kind === "conic" ? conic.rho : undefined;
  const form = useRef<HTMLFormElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const clean = { x: typed.x.trim(), y: typed.y.trim(), turn: typed.turn.trim() };
    const bend = typed.rho?.trim();
    const withBend = bend && only ? rhoChange(only, bend) : undefined;
    if (bend && !withBend) return;
    if (!clean.x && !clean.y && !clean.turn) {
      if (!withBend) return;
      changeSketch(sketch.id, withBend);
      setTyped(NOTHING);
      return;
    }
    if (!(await shiftBy(sketch, items, clean, withBend))) return;
    setTyped(NOTHING);
    // So that Ctrl+Z takes back the move, and not what was typed.
    if (
      document.activeElement instanceof HTMLElement &&
      form.current?.contains(document.activeElement)
    )
      document.activeElement.blur();
  }

  const field = (name: keyof Fields, label: string, placeholder = "0") => (
    <Input
      aria-label={label}
      placeholder={placeholder}
      inputMode="text"
      className="h-7 w-15 px-1.5"
      data-turn={name === "turn" || undefined}
      value={shown[name] ?? ""}
      readOnly={now !== undefined}
      onChange={({ target }) => setTyped({ ...typed, [name]: target.value })}
    />
  );
  return (
    <form
      ref={form}
      aria-label="Move by"
      className={cn(
        "absolute z-10 flex h-10 items-center gap-1.5 rounded-control bg-float px-2 whitespace-nowrap text-muted shadow-float",
        now && "pointer-events-none!",
      )}
      style={{ left: place.x, top: place.y }}
      onSubmit={(event) => void submit(event)}
    >
      <Icon name="move" />
      <label className="flex items-center gap-1">X {field("x", "Move along X, in mm")}</label>
      <label className="flex items-center gap-1">Y {field("y", "Move along Y, in mm")}</label>
      {hasTurn && (
        <label className="flex items-center gap-1">
          <Icon name="turn" /> {field("turn", "Turn, in degrees")}
        </label>
      )}
      {rho !== undefined && (
        <label className="flex items-center gap-1">
          Rho{" "}
          {field(
            "rho",
            "How far the curve goes towards its corner, from 0.01 to 0.99",
            inShort(rho),
          )}
        </label>
      )}
      {/* Enter needs a button to press. */}
      <button type="submit" hidden aria-label="Move" />
    </form>
  );
}

function TurnHandle({
  held,
  bounds,
  element,
}: {
  held: Held;
  bounds: Bounds;
  element: HTMLElement;
}) {
  const turning = useMoving((state) => state.turning);
  const isOffering = useMoving((state) => state.isOffering);
  const plane = useSketch((state) => state.open?.place.plane);
  const panel = usePanelIn(element);
  /** Where the mouse was last, as an angle around the middle, and how far it has gone in all. */
  const grip = useRef<{ last: number; turned: number; x: number; y: number; isTurning?: boolean }>(
    undefined,
  );

  useEffect(() => {
    if (!turning) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      stopTurning();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [turning]);

  if (!plane) return null;
  const { about, can_turn: canTurn, held_by: heldBy } = held.answer;
  const lens = lensOf(element);
  const top = { x: (bounds.left + bounds.right) / 2, y: bounds.top };
  const corner = {
    x: clamp(top.x, EDGE, lens.width - EDGE) - HANDLE / 2,
    y: clamp(top.y - STEM, EDGE, lens.height - EDGE) - HANDLE / 2,
  };
  // As they were before the turn, so that this doesn't jump meanwhile.
  const labels = labelsOf(held.sketch, (spot) => toPixel(plane, spot, lens), []).map(labelBounds);
  const clear = keepClear(corner, { width: HANDLE, height: HANDLE }, panel, lens, labels);
  const rest = { x: clear.x + HANDLE / 2, y: clear.y + HANDLE / 2 };
  const middle = toPixel(plane, about, lens);

  const spotAt = (at: Pixel) => meet(plane, rayAt(lens, at.x, at.y))?.at;
  const angleAt = (at: Pixel) => {
    const spot = spotAt(at);
    return spot && (Math.atan2(spot[1] - about[1], spot[0] - about[0]) * 180) / Math.PI;
  };
  /** The handle goes round with the shape. */
  const turnedPlace = () => {
    const spot = turning && spotAt(rest);
    if (!spot) return rest;
    const angle = (turning.angle * Math.PI) / 180;
    const [x, y] = [spot[0] - about[0], spot[1] - about[1]];
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    return toPixel(plane, [about[0] + cos * x - sin * y, about[1] + sin * x + cos * y], lens);
  };
  const at = turnedPlace();

  function press(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !canTurn) return;
    const last = angleAt(pixelIn(element, event.nativeEvent));
    if (last === undefined) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    grip.current = { last, turned: 0, x: event.clientX, y: event.clientY };
  }
  function drag(event: PointerEvent<HTMLButtonElement>) {
    const { current } = grip;
    if (!current) return;
    if (!turning) {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 3) return;
      // Esc or a change by someone else ended it. Only a new press starts another one.
      if (current.isTurning) return;
      current.isTurning = true;
      startTurning(held);
    }
    const angle = angleAt(pixelIn(element, event.nativeEvent));
    if (angle === undefined) return;
    // The short way from the last place, so that it can go round more than once.
    const step = ((((angle - current.last + 180) % 360) + 360) % 360) - 180;
    current.turned += step;
    current.last = angle;
    const isSnapped = useSketch.getState().isSnapping !== event.ctrlKey;
    turnTo(isSnapped ? Math.round(current.turned / STEP) * STEP : current.turned);
  }
  function release() {
    grip.current = undefined;
    if (useMoving.getState().turning) void letGoOfTurn();
  }

  return (
    <>
      <svg className="pointer-events-none! absolute size-full overflow-visible" aria-hidden="true">
        <line
          {...(turning
            ? { x1: middle.x, y1: middle.y, x2: at.x, y2: at.y }
            : { x1: top.x, y1: top.y, x2: at.x, y2: at.y })}
          className={canTurn ? "stroke-selected" : "stroke-unavailable"}
          strokeWidth="1.5"
          strokeDasharray={turning ? "5 4" : undefined}
        />
        {turning && <circle cx={middle.x} cy={middle.y} r="3.5" className="fill-selected" />}
      </svg>
      <Tip
        name="Turn"
        help={
          canTurn
            ? "Drag it round. It stops every 15°, unless you hold Ctrl."
            : `${offerWords(held).why} Click to see what helps.`
        }
        side="right"
      >
        <button
          type="button"
          aria-label="Turn"
          aria-disabled={!canTurn}
          className={cn(
            "absolute z-10 flex size-6 -translate-1/2 touch-none items-center justify-center rounded-full border bg-float [&_svg]:size-4",
            canTurn
              ? "cursor-grab border-selected text-text hover:bg-raised active:cursor-grabbing"
              : "border-unavailable text-unavailable hover:text-text",
          )}
          style={{ left: at.x, top: at.y }}
          onPointerDown={press}
          onPointerMove={drag}
          onPointerUp={release}
          onPointerCancel={() => {
            grip.current = undefined;
            stopTurning();
          }}
          onClick={({ detail, currentTarget }) => {
            // With the keyboard, there is a field to type an angle in.
            if (canTurn && !detail)
              currentTarget.parentElement?.querySelector<HTMLElement>("[data-turn]")?.focus();
            if (canTurn) return;
            if (isOffering) stopOffering();
            else offer();
          }}
        >
          <Icon name="turn" />
        </button>
      </Tip>
      {isOffering && !canTurn && heldBy && <Offer {...{ held, bounds, lens, element }} />}
    </>
  );
}

/**
 * What holds something that can't turn, and a button for what helps. It goes beside the shape, as the
 * icons of what holds it light up.
 */
function Offer(props: { held: Held; bounds: Bounds; lens: Lens; element: HTMLElement }) {
  const { held, bounds, lens, element } = props;
  const right = bounds.right + ASIDE;
  const left = bounds.left - ASIDE - OFFER_WIDTH;
  const fits = right + OFFER_WIDTH + EDGE < lens.width || left < EDGE;
  const { why, help } = offerWords(held);
  const beside = {
    x: clamp(fits ? right : left, EDGE, lens.width - OFFER_WIDTH - EDGE),
    // Clear of the box, which is under the shape.
    y: clamp(bounds.bottom + EDGE - OFFER_HEIGHT, EDGE, lens.height - OFFER_HEIGHT - EDGE),
  };
  const size = { width: OFFER_WIDTH, height: OFFER_HEIGHT };
  const at = keepClear(beside, size, usePanelIn(element), lens);
  return (
    <section
      aria-label="This can't turn"
      className="absolute z-20 flex flex-col items-start gap-2 rounded-float bg-float p-3 shadow-float"
      style={{ width: OFFER_WIDTH, left: at.x, top: at.y }}
    >
      <p>
        <span className="font-semibold">This can't turn.</span> {why}
      </p>
      {held.answer.fix ? (
        <>
          {help && <p className="text-small text-muted">{help}</p>}
          <div className="flex gap-1.5">
            <Button
              className="bg-accent text-on-accent hover:bg-accent hover:text-on-accent hover:brightness-110"
              onClick={letItTurn}
            >
              Let it turn
            </Button>
            <Button onClick={stopOffering}>Keep it</Button>
          </div>
        </>
      ) : (
        <p className="text-small text-muted">
          Click what lights up, and press Delete to remove it.
        </p>
      )}
    </section>
  );
}
