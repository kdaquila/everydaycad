import { useMemo } from "react";
import { create } from "zustand";

import { useArray } from "@/array/state";
import { useBlend } from "@/blend/state";
import { useCombine } from "@/combining/state";
import { useDuplicate } from "@/duplicating/state";
import { useExport } from "@/export/state";
import { useExtrude } from "@/extrude/state";
import { useGrouping } from "@/grouping/state";
import { useHole } from "@/hole/state";
import { useImport } from "@/importing/state";
import { useInsert } from "@/inserting/state";
import { useJoint } from "@/joint/state";
import { useLoft } from "@/loft/state";
import { useMirroring } from "@/mirror/state";
import { usePickAgain } from "@/model/again";
import { usePlane } from "@/plane/state";
import { useQuick } from "@/quick/state";
import type { StepAt } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import { useShell } from "@/shell/state";
import { useSketch } from "@/sketch/state";
import { useThread } from "@/thread/state";

/*
 * The parts that show without their last steps. `keepUp.ts` gets their solids from the engine, which
 * still has them. Until one is there, its part shows as it did before.
 *
 * A tool puts what is picked in the file, where it has to be there at the end of the part. So while one is
 * open, all parts show with all of their steps.
 */

/** A part without its last steps. */
export interface Earlier {
  /** The step that it shows up to. Without one, nothing of it is left. */
  at?: StepAt;
  /** What there is then. Nothing if those steps made nothing. */
  solid?: Solid;
}

export const useEarlier = create<{ parts: ReadonlyMap<string, Earlier> }>(() => ({
  parts: new Map(),
}));

/** Every tool that puts what is picked in the file, or in a file of its own. */
const TOOLS = [
  usePlane,
  useExtrude,
  useBlend,
  useArray,
  useMirroring,
  useLoft,
  useShell,
  useThread,
  useHole,
  useQuick,
  useCombine,
  useJoint,
  useGrouping,
  useDuplicate,
  useInsert,
  useImport,
  useExport,
] as const;

/** Whether an open tool or sketch needs the parts with all of their steps. */
export const needsAll = () =>
  useSketch.getState().open !== undefined ||
  useSketch.getState().isPicking ||
  usePickAgain.getState().where !== "" ||
  TOOLS.some((store) => store.getState().draft !== undefined);

/** Tells when a tool starts to need all of the steps, and when it is done. */
export function onNeedsAll(tell: () => void) {
  let before = needsAll();
  const look = () => {
    const now = needsAll();
    if (now === before) return;
    before = now;
    tell();
  };
  for (const store of [useSketch, usePickAgain, ...TOOLS]) store.subscribe(look);
}

const useNeedsAll = create<{ now: boolean }>(() => ({ now: false }));
onNeedsAll(() => useNeedsAll.setState({ now: needsAll() }));

const NONE: ReadonlyMap<string, Earlier> = new Map();

/** The parts that show without their last steps right now. */
export const earlierNow = () => (needsAll() ? NONE : useEarlier.getState().parts);

export function useEarlierNow() {
  const parts = useEarlier((state) => state.parts);
  const isAll = useNeedsAll(({ now }) => now);
  return isAll ? NONE : parts;
}

/** These solids, with those parts as they show. */
export function asShownIn(solids: Solid[], earlier: ReadonlyMap<string, Earlier>) {
  if (!earlier.size) return solids;
  return solids.flatMap((solid) => {
    const at = earlier.get(solid.id);
    return at ? (at.solid ?? []) : [solid];
  });
}

export function useAsShown(solids: Solid[] | undefined) {
  const earlier = useEarlierNow();
  return useMemo(() => solids && asShownIn(solids, earlier), [solids, earlier]);
}
