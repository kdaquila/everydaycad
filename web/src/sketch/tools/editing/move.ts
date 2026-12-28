import type { Position, Sketch } from "@/format";
import type { SketchPlace } from "@/server/messages";
import { useServer } from "@/server/store";
import { solvedIn } from "@/sketch/built";
import { endsOf, rhoTowards } from "@/sketch/conic";
import { lengthOf, minus, plus, type Side } from "@/sketch/handles";
import { asShown, keepMirrored, leading } from "@/sketch/mirroring";
import { startCopy } from "@/sketch/moving/copyDrag";
import { aboutSketch, notePull, useSolving } from "@/sketch/solving";

import { setHandle, setRho, settle, tiedTo, writeDown } from "./reshape";

/* Dragging things in a sketch. The engine works out what follows, so that every constraint holds. */

/** What the mouse has hold of. */
export type Hold =
  /** A curve's handle, which no constraint can hold. So that never leaves the page. */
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
  return writeDown(sketch, solvedIn(sketch), tiedTo(sketch, moved));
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
  if (hold.kind === "handle" || hold.kind === "bulge")
    return {
      pull: ({ at, exact }) =>
        show(
          hold.kind === "handle"
            ? withPull(sketch, hold, at)
            : withBulge(sketch, hold.conic, exact),
          [],
        ),
      finish: () => undefined,
      stop: () => {},
    };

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

/** How far a conic goes towards its corner isn't held by anything, so this stays here too. */
function withBulge(sketch: Sketch, id: string, at: Position) {
  const { points } = solvedIn(sketch);
  const shape = sketch.shapes.find((each) => each.id === id);
  const ends = shape?.kind === "conic" && endsOf(points, shape);
  return ends ? withRho(sketch, id, rhoTowards(ends, at)) : sketch;
}

/** The sketch with this rho, also for what mirrors it. */
export const withRho = (sketch: Sketch, id: string, rho: number) =>
  keepMirrored(setRho(asShown(sketch), id, rho), solvedIn(sketch).points, [id]);

function withPull(sketch: Sketch, hold: Hold & { kind: "handle" }, at: Position) {
  const { points } = solvedIn(sketch);
  const curve = sketch.shapes.find(({ id }) => id === hold.curve);
  const point = curve?.kind === "curve" && points.get(curve[hold.side]);
  if (!point) return sketch;
  const pulled = setHandle(asShown(sketch), points, hold.curve, hold.side, minus(at, point));
  return keepMirrored(pulled, points, leading(pulled, hold.curve, hold.side));
}
