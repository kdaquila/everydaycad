import { useMemo } from "react";
import { create } from "zustand";

import { useArray } from "@/array/state";
import { useBlend } from "@/blend/state";
import { useCombine } from "@/combining/state";
import { useDeleting } from "@/deleting/state";
import { useDuplicate } from "@/duplicating/state";
import { useExport } from "@/export/state";
import { useExtrude } from "@/extrude/state";
import type { EcadDocument } from "@/format";
import { useGrouping } from "@/grouping/state";
import { useHole } from "@/hole/state";
import { useImport } from "@/importing/state";
import { useInsert } from "@/inserting/state";
import { useJoint } from "@/joint/state";
import { useLoft } from "@/loft/state";
import { useMirroring } from "@/mirror/state";
import { usePickAgain } from "@/model/again";
import { useMove } from "@/move/state";
import { usePlane } from "@/plane/state";
import { useQuick } from "@/quick/state";
import type { Solid } from "@/server/shapes";
import { useShell } from "@/shell/state";
import { useSketch } from "@/sketch/state";
import { currentDocument, useCurrentDocument } from "@/state/file";
import { useThread } from "@/thread/state";

import { without } from "./steps";

/*
 * The document as it is at the marker of the Steps panel. `keepUp.ts` gets the parts from the engine.
 * Until all of them are there, everything shows as it did before, so the view never mixes two places.
 *
 * A tool puts what is picked in the file, where it has to be there at the end of the part. So while one is
 * open, all steps count.
 */

/** What shows of a document whose marker isn't at the end. */
export interface Earlier {
  documentId: string;
  /** The step right after the marker. */
  step: string;
  /** That one and all later ones. */
  leftOut: ReadonlySet<string>;
  /** The parts that aren't as they are in the end. One without a solid isn't there. */
  parts: ReadonlyMap<string, Solid | undefined>;
}

export const useEarlier = create<{ now?: Earlier }>(() => ({}));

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
  TOOLS.some((store) => store.getState().draft !== undefined) ||
  useMove.getState().isOn ||
  useDeleting.getState().deletion?.isShown === true;

/** Tells when a tool starts to need all of the steps, and when it is done. */
export function onNeedsAll(tell: () => void) {
  let before = needsAll();
  const look = () => {
    const now = needsAll();
    if (now === before) return;
    before = now;
    tell();
  };
  for (const store of [useSketch, usePickAgain, useMove, useDeleting, ...TOOLS])
    store.subscribe(look);
}

const useAll = create<{ now: boolean }>(() => ({ now: false }));
onNeedsAll(() => useAll.setState({ now: needsAll() }));
export const useNeedsAll = () => useAll(({ now }) => now);

/** What shows of the open document, unless it is all of it. */
export function earlierNow() {
  const { now } = useEarlier.getState();
  return now && now.documentId === currentDocument()?.id && !needsAll() ? now : undefined;
}

export function useEarlierNow() {
  const now = useEarlier((state) => state.now);
  const id = useCurrentDocument()?.id;
  const isAll = useNeedsAll();
  return now?.documentId === id && !isAll ? now : undefined;
}

/** This document, or a version of it, as the view shows it. */
export const seenAs = (document: EcadDocument | undefined, earlier: Earlier | undefined) =>
  document && earlier ? without(document, earlier.leftOut) : document;

/** The open document as the view shows it, without what is made after the marker. */
export const seenDocument = () => seenAs(currentDocument(), earlierNow());

export function useSeenDocument() {
  const document = useCurrentDocument();
  const earlier = useEarlierNow();
  return useMemo(() => seenAs(document, earlier), [document, earlier]);
}

/** These solids, with the parts as they show. */
export function asShownIn(solids: Solid[], earlier: Earlier | undefined) {
  if (!earlier) return solids;
  const { parts } = earlier;
  return [
    ...solids.filter(({ id }) => !parts.has(id)),
    ...[...parts.values()].flatMap((solid) => solid ?? []),
  ];
}

export function useAsShown(solids: Solid[] | undefined) {
  const earlier = useEarlierNow();
  return useMemo(() => solids && asShownIn(solids, earlier), [solids, earlier]);
}
