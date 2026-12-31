import { create } from "zustand";

import type { Sketch } from "@/format";
import type { Swayed } from "@/server/messages";
import { useServer } from "@/server/store";
import { say } from "@/state/window";

import { aboutSketch } from "./solving";
import { openSketch, useSketch } from "./state";
import { touching } from "./tools/editing/editing";
import { withPlaces } from "./tools/editing/move";

/* Rattle: sways each way that is left to move, one after the other. Nothing is ever saved. */

interface Rattle {
  /** What moves with each freedom. Nothing while it isn't playing. */
  freedoms?: string[][];
  /** Which one is playing. */
  at: number;
  /** The sketch as it is right now, and what moves in it. */
  shown?: Sketch;
  moves: string[];
}

export const useRattle = create<Rattle>(() => ({ at: 0, moves: [] }));
const { getState: get, setState: set } = useRattle;

const SMALLEST = "even the smallest move would break a constraint or dimension";

const SWAY = 1500; // milliseconds, there and back on both sides

/** Counts up with everything that starts or stops, so that whatever was under way before that ends. */
let turn = 0;

/** Stops, and shows everything where it is. Gives back whether there was anything to stop. */
export function stopRattle() {
  turn++;
  if (!get().freedoms) return false;
  set(useRattle.getInitialState(), true);
  return true;
}

export async function startRattle() {
  const sketch = openSketch();
  if (!sketch) return;
  stopRattle();
  const mine = turn;
  const rattled = await useServer.getState().askSketch("rattle", { ...aboutSketch(sketch) });
  if (turn !== mine) return;
  if (typeof rattled === "string") say(rattled);
  else if (!rattled.freedoms.length) {
    say(
      rattled.stuck.length
        ? `Nothing can really move. It only looks loose, as ${SMALLEST}.`
        : "Nothing can move. Everything is held.",
    );
  } else {
    const left = rattled.stuck.length;
    if (left) say(`${left} more ${left === 1 ? "way" : "ways"} can't be played, as ${SMALLEST}.`);
    set({ freedoms: rattled.freedoms, at: 0 });
    void play(sketch, 0);
  }
}

/** Goes on with the next freedom, or the one before. */
export function stepRattle(by: 1 | -1) {
  const { freedoms, at } = get();
  const sketch = openSketch();
  if (freedoms && sketch) void play(sketch, (at + by + freedoms.length) % freedoms.length);
}

async function play(sketch: Sketch, at: number) {
  const mine = ++turn;
  const freedoms = get().freedoms ?? [];
  set({ at }); // Right away, so that a second step goes on from here.
  const swayed = await useServer.getState().askSketch("sway", { freedom: at });
  if (turn !== mine) return;
  if (typeof swayed === "string") {
    stopRattle();
    say(swayed);
    return;
  }
  const isStopped = swayed.frames.length < 2;
  if (isStopped) say(`Way ${at + 1} can't be played. Something stops it right away.`);
  set({ moves: isStopped ? [] : touching(sketch, new Set(freedoms[at])), shown: sketch });
  const started = performance.now();
  const next = () => {
    if (turn !== mine) return;
    const time = (performance.now() - started) / SWAY;
    if (time >= 1) {
      void play(sketch, (at + 1) % freedoms.length);
      return;
    }
    set({ shown: frameAt(sketch, swayed, Math.sin(time * 2 * Math.PI)) });
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
}

/** The sketch somewhere between one end of a sway, -1, and the other, 1. */
export function frameAt(sketch: Sketch, { frames, rest }: Swayed, where: number) {
  const place = rest + where * (where < 0 ? rest : frames.length - 1 - rest);
  const [low, part] = [Math.floor(place), place - Math.floor(place)];
  const [a, b] = [frames[low], frames[Math.min(low + 1, frames.length - 1)]];
  if (!a || !b) return sketch;
  const between = (from: number, to: number) => from + (to - from) * part;
  return withPlaces(sketch, {
    points: Object.fromEntries(
      Object.entries(a.points).map(([id, [x, y]]) => {
        const [toX, toY] = b.points[id] ?? [x, y];
        return [id, [between(x, toX), between(y, toY)]];
      }),
    ),
    radii: Object.fromEntries(
      Object.entries(a.radii).map(([id, radius]) => [id, between(radius, b.radii[id] ?? radius)]),
    ),
  });
}

useServer.subscribe((now, before) => {
  if (now.file !== before.file || now.connection !== before.connection) stopRattle();
});
useSketch.subscribe((now, before) => {
  if (now.open?.id !== before.open?.id || now.tool !== before.tool) stopRattle();
});
