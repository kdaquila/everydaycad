import { create } from "zustand";

import type { Sketch } from "@/format";
import type { Looked } from "@/server/messages";
import { useServer } from "@/server/store";

import { useBuilt } from "./built";
import { isOutside, outsideOf } from "./outside";
import { keepBefore, useBefore } from "./partBefore";
import { openSketch, useSketch } from "./state";
import { useEditing } from "./tools/editing/editing";

/*
 * What the engine says about the open sketch: what can still move, what clashes, and how long that
 * took. It is asked again after every change. Nothing here is saved.
 */

interface Solving {
  /** The sketch that the rest is about. Right after a change that is still the one before. */
  sketch?: Sketch;
  loose: ReadonlySet<string>;
  /** In how many ways it can still move, unless it can't be solved. */
  freedoms?: number;
  /** Why it can't be solved, and what clashes. */
  problem?: string;
  clashing: string[];
  /** The constraints and dimensions to light up: what holds a thing, or what a new one clashes with. */
  holding: string[];
  /** How long the last look took, in milliseconds. */
  look?: number;
  /** How long the last pulls of a drag took. */
  pulls: number[];
}

export const useSolving = create<Solving>(() => ({
  loose: new Set(),
  clashing: [],
  holding: [],
  pulls: [],
}));
const { getState: get, setState: set } = useSolving;

/** How many pulls to judge by. */
const RECENT = 60;
export const notePull = (time: number) => set({ pulls: [...get().pulls, time].slice(-RECENT) });

/** Lights up nothing any more. */
export function dim() {
  if (get().holding.length) set({ holding: [] });
}

/** The part of a question that says which sketch it is about. */
export const aboutSketch = (sketch: Sketch) => ({
  sketch: { ...sketch },
  variables: (useServer.getState().file?.variables ?? []).map((variable) => ({ ...variable })),
  outside: outsideOf(sketch),
});

let isAsking = false;
let isStale = false;
let hasAnswered = false;

/** Asks about the open sketch. While an answer is on its way, that waits, and then only the newest counts. */
async function look() {
  isStale = isAsking;
  const sketch = openSketch();
  if (isAsking || !sketch) return;
  isAsking = true;
  const started = performance.now();
  const looked = await useServer.getState().askSketch("look", { ...aboutSketch(sketch) });
  isAsking = false;
  // The engine takes a moment to wake up, which says nothing about this sketch.
  const time = hasAnswered ? performance.now() - started : undefined;
  hasAnswered = true;
  if (isStale) void look();
  else if (openSketch()?.id === sketch.id && typeof looked !== "string") keep(sketch, looked, time);
}

function keep(sketch: Sketch, looked: Looked, time?: number) {
  const { place, freedoms, problem, clashing } = looked;
  useBuilt.setState({ looked: place && { sketch, place } });
  set({ sketch, loose: new Set(looked.loose), freedoms, problem, clashing, look: time });
}

/** The parts as they were before the open sketch, where it needs them. */
function keepUp() {
  const sketch = openSketch();
  if (sketch) keepBefore(sketch);
}
useBefore.subscribe(() => {
  const sketch = openSketch();
  if (sketch && Object.keys(outsideOf(sketch)).some(isOutside)) void look();
});
useServer.subscribe((now, before) => {
  if (!useSketch.getState().open) return;
  if (now.solids !== before.solids) keepUp();
  if (now.file !== before.file || (now.connection !== before.connection && !isAsking)) void look();
});
useSketch.subscribe((now, before) => {
  if (now.tool !== before.tool) dim();
  if (now.open?.id === before.open?.id) return;
  useBuilt.setState({ looked: undefined });
  set(useSolving.getInitialState(), true);
  void look();
  keepUp();
});
/** What was lit up is old news once something is selected, or nothing is. */
useEditing.subscribe((now, before) => {
  if (now.selected !== before.selected) dim();
});
useBuilt.subscribe((now, before) => {
  // An edge that it is tied to can be somewhere else now.
  const sketch = now.sketches === before.sketches ? undefined : openSketch();
  if (sketch && Object.keys(outsideOf(sketch)).some(isOutside)) void look();
});
