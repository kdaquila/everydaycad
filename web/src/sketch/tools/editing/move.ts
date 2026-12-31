import type { Conic, Position, Sketch } from "@/format";
import { isSame } from "@/isSame";
import type { SketchPlace } from "@/server/messages";
import { useServer } from "@/server/store";
import { solvedIn } from "@/sketch/built";
import { endsOf, rhoTowards } from "@/sketch/conic";
import { lengthOf, minus, plus, type Side } from "@/sketch/handles";
import { asShown, keepMirrored, leading } from "@/sketch/mirroring";
import { startCopy } from "@/sketch/moving/copyDrag";
import { aboutSketch, notePull, useSolving } from "@/sketch/solving";

import { withSides } from "@/sketch/whichSide";

import { setHandle, setRho, settle, tiedTo, writeDown } from "./reshape";

/* Dragging things in a sketch. The engine works out what follows, so that every constraint holds. */

/** What the mouse has hold of. */
export type Hold =
  /** A curve's handle. */
  | { kind: "handle"; curve: string; side: Side }
  /** The top of a conic, which says how far that goes towards its corner. */
  | { kind: "bulge"; conic: string }
  /** A point or shape, and what is selected with it. A circle or arc by itself changes size. */
  | { kind: "item"; id: string; others: string[] }
  /** Shapes, by the filled middle of one of them. */
  | { kind: "middle"; items: string[] }
  /** A copy of these, which isn't there yet. */
  | { kind: "copy"; items: string[] };

/** Where to bring what is held. */
export interface Target {
  /** Where it would land, on the grid or on what is there. */
  at: Position;
  exact: Position;
  /** What it landed on, if anything. */
  name?: string;
}

/** Why it doesn't move. */
export type Refusal =
  | { kind: "held"; by: string[] }
  /** It can move, but not the way it is pulled. */
  | { kind: "aside" }
  | { kind: "failed"; reason: string };

export interface Drag {
  pull: (to: Target) => void;
  /** Resolves once the last pull has been shown. Nothing if it already has. */
  finish: () => Promise<void> | undefined;
  /** Shows nothing more. */
  stop: () => void;
}

/**
 * The sketch with these places in it, and with handles that follow. Curves that mirror one in `lead`
 * go by that one.
 */
export function withPlaces(
  sketch: Sketch,
  { points, radii }: SketchPlace,
  lead: string[] = [],
): Sketch {
  const places = {
    points: new Map(Object.entries(points)),
    radii: new Map(Object.entries(radii)),
  };
  const moved = writeDown(
    sketch,
    places,
    new Set([...places.points.keys(), ...places.radii.keys()]),
  );
  const { points: now } = solvedIn(moved);
  return keepMirrored(settle(moved, now), now, lead);
}

/**
 * The same, with all that hangs together with what moved written down where it is shown. So the
 * next time it is solved, it starts from an answer, and nothing shifts.
 */
export function withAllPlaces(sketch: Sketch, moved: string[]) {
  const solved = solvedIn(sketch);
  return withSides(writeDown(sketch, solved, tiedTo(sketch, moved)), solved.points);
}

/** Moving less than this part of the way there isn't moving. */
const HARDLY = 0.03;

/**
 * Starts a drag from `from`. Nothing is saved until the button is let go. `show` gets the sketch as
 * it is by then, and which points and circles have moved.
 */
export function startDrag(
  sketch: Sketch,
  hold: Hold,
  from: Position,
  show: (sketch: Sketch, moves: string[]) => void,
  refuse: (why: Refusal) => void,
): Drag {
  if (hold.kind === "handle" || hold.kind === "bulge") return reshape(sketch, hold, show, refuse);

  if (hold.kind === "copy") return startCopy(sketch, hold.items, from, show);

  const { askSketch } = useServer.getState();
  useSolving.setState({ pulls: [] });
  const held =
    hold.kind === "middle"
      ? { others: hold.items }
      : { item: hold.id, at: from, others: hold.others };
  const grab = () => askSketch("grab", { ...aboutSketch(sketch), ...held });
  let grabbed = grab();
  const moves = new Set<string>();
  /** The newest place to go to. Those in between are skipped, so the engine never falls behind. */
  let wanted: Target | undefined;
  let work: Promise<void> | undefined;
  const state = { isOver: false };
  let isExact = false;

  async function follow() {
    while (wanted && !state.isOver) {
      const target = wanted;
      wanted = undefined;
      const taken = await grabbed;
      if (state.isOver) return;
      if (typeof taken === "string") {
        refuse({ kind: "failed", reason: taken });
        return;
      }
      if (!taken.can_move) {
        refuse({ kind: "held", by: taken.held_by });
        return;
      }
      // Sliding along a slant from one grid place to the next would go in jumps.
      const aim = isExact && !target.name ? target.exact : target.at;
      const to = plus(taken.at, minus(aim, from));
      const started = performance.now();
      const pulled = await askSketch("pull", { to });
      notePull(performance.now() - started);
      if (state.isOver) return;
      if (typeof pulled === "string") {
        refuse({ kind: "failed", reason: pulled });
        return;
      }
      const [offX, offY] = minus(pulled.at, to).map((off) => Math.abs(off) > 1e-3);
      if (offX && offY && !isExact) {
        isExact = true;
        wanted ??= target;
        if (!target.name) continue;
      }
      const isStuck = lengthOf(minus(pulled.at, taken.at)) < HARDLY * lengthOf(minus(to, taken.at));
      if (!moves.size && isStuck) {
        // The first pull decides which way it goes. Holding it anew lets the next one decide.
        refuse({ kind: "aside" });
        grabbed = grab();
        continue;
      }
      const { points, radii } = pulled.place;
      for (const id of [...Object.keys(points), ...Object.keys(radii)]) moves.add(id);
      show(withPlaces(sketch, pulled.place), [...moves]);
    }
  }

  return {
    pull(to) {
      if (state.isOver) return;
      wanted = to;
      work ??= follow().finally(() => {
        work = undefined;
      });
    },
    finish: () => work,
    stop() {
      state.isOver = true;
    },
  };
}

export const reshapedIn = (before: Sketch, after: Sketch) => {
  const old = new Map(before.shapes.map((each) => [each.id, each]));
  return after.shapes.flatMap((each) =>
    (each.kind === "curve" || each.kind === "conic") && !isSame(each, old.get(each.id))
      ? [each.id]
      : [],
  );
};

/**
 * Brings along what is tied to the curves that were just given another shape, while these stay
 * where they are if they can. `before` has every place as it was shown. Gives back why not if that
 * can't be, and what moved.
 */
export async function bringAlong(
  before: Sketch,
  after: Sketch,
): Promise<{ sketch: Sketch; moves: string[] } | string> {
  const curves = reshapedIn(before, after);
  if (!hasTies(after, curves)) return { sketch: after, moves: [] };
  const found = await useServer
    .getState()
    .askSketch("reshape", { ...aboutSketch(after), before: { ...before } });
  if (typeof found === "string") return found;
  const sketch = withPlaces(after, found.place, curves);
  const was = new Map(before.points.map(({ id, at }) => [id, at]));
  const radii = new Map(
    before.shapes.flatMap((each) => (each.kind === "circle" ? [[each.id, each.radius]] : [])),
  );
  const moves = [
    ...sketch.points.flatMap(({ id, at }) => (isSame(at, was.get(id)) ? [] : [id])),
    ...sketch.shapes.flatMap((each) =>
      each.kind === "circle" && each.radius !== radii.get(each.id) ? [each.id] : [],
    ),
  ];
  return { sketch, moves };
}

/** Whether a constraint holds something to one of these curves. */
export const hasTies = (sketch: Sketch, curves: string[]) =>
  sketch.constraints.some(
    ({ kind, items }) =>
      (kind === "coincident" || kind === "tangent") && items.some((id) => curves.includes(id)),
  );

/** With all of it written down where it is shown, so that what comes along starts from there. */
export const asSolved = (sketch: Sketch) =>
  writeDown(
    sketch,
    solvedIn(sketch),
    new Set([...sketch.points, ...sketch.shapes].map(({ id }) => id)),
  );

const CANT_BEND = "This can't bend that far, because of what is tied to it.";

/**
 * Drags a handle, or the top of a conic. Without ties that never leaves the page, as no constraint
 * holds the shape of a curve.
 */
function reshape(
  sketch: Sketch,
  hold: Hold & { kind: "handle" | "bulge" },
  show: (sketch: Sketch, moves: string[]) => void,
  refuse: (why: Refusal) => void,
): Drag {
  const conic = hold.kind === "bulge" && sketch.shapes.find(({ id }) => id === hold.conic);
  if (conic && conic.kind === "conic" && typeof conic.rho === "string") {
    const reason = `The rho of this curve is ${conic.rho}. Change that, or type a number for it.`;
    return {
      pull: () => refuse({ kind: "failed", reason }),
      finish: () => undefined,
      stop: () => {},
    };
  }
  const change = (now: Sketch, { at, exact }: Target) =>
    hold.kind === "handle" ? withPull(now, hold, at) : withBulge(now, hold.conic, exact);

  /** As it was shown last. Each step goes on from there, so nothing jumps. */
  let last: Sketch | undefined;
  const moves = new Set<string>();
  let wanted: Target | undefined;
  let work: Promise<void> | undefined;
  const state = { isOver: false };

  async function follow() {
    while (wanted && !state.isOver) {
      const target = wanted;
      wanted = undefined;
      last ??= asSolved(sketch);
      const started = performance.now();
      const found = await bringAlong(last, change(last, target));
      notePull(performance.now() - started);
      if (state.isOver) return;
      if (typeof found === "string") {
        refuse({ kind: "failed", reason: CANT_BEND });
        continue;
      }
      last = found.sketch;
      for (const id of found.moves) moves.add(id);
      show(last, [...moves]);
    }
  }

  return {
    pull(to) {
      if (state.isOver) return;
      const next = change(sketch, to);
      if (!hasTies(sketch, reshapedIn(sketch, next))) {
        show(next, []);
        return;
      }
      wanted = to;
      work ??= follow().finally(() => {
        work = undefined;
      });
    },
    finish: () => work,
    stop() {
      state.isOver = true;
    },
  };
}

function withBulge(sketch: Sketch, id: string, at: Position) {
  const { points } = solvedIn(sketch);
  const shape = sketch.shapes.find((each) => each.id === id);
  const ends = shape?.kind === "conic" && endsOf(points, shape);
  return ends ? withRho(sketch, id, rhoTowards(ends, at)) : sketch;
}

/** The sketch with this rho, also for what mirrors it. */
export const withRho = (sketch: Sketch, id: string, rho: Conic["rho"]) =>
  keepMirrored(setRho(asShown(sketch), id, rho), solvedIn(sketch).points, [id]);

function withPull(sketch: Sketch, hold: Hold & { kind: "handle" }, at: Position) {
  const { points } = solvedIn(sketch);
  const curve = sketch.shapes.find(({ id }) => id === hold.curve);
  const point = curve?.kind === "curve" && points.get(curve[hold.side]);
  if (!point) return sketch;
  const pulled = setHandle(asShown(sketch), points, hold.curve, hold.side, minus(at, point));
  return keepMirrored(pulled, points, leading(pulled, hold.curve, hold.side));
}
