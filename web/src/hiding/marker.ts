import { useMemo } from "react";

import { useSelection } from "@/model/selection";
import { whyNotWhileRendering } from "@/render/state";
import { currentDocument, useCurrentDocument, whyNoDocument } from "@/state/file";
import { say } from "@/state/window";

import { needsAll, useNeedsAll } from "./leftOut";
import { useHiding } from "./state";
import { leftOutFrom } from "./steps";

/*
 * The marker in the Steps panel. What comes after it is left out of the view, in all parts, to see the
 * document as it was there. It is a place in the order of all steps, and only in this window.
 * Nothing here ever changes the file.
 */

const NONE: ReadonlySet<string> = new Set();

const markerIn = (documentId: string | undefined) =>
  documentId === undefined ? undefined : useHiding.getState().markers.get(documentId);

/** Whether the marker of the open document isn't at the end, also while a tool needs all steps. */
export function isMarked() {
  const document = currentDocument();
  return document !== undefined && leftOutFrom(document, markerIn(document.id)?.step).size > 0;
}

/** Whether this step of the open document is after the marker. */
export function isLeftOut(step: string) {
  const document = currentDocument();
  if (!document || needsAll()) return false;
  return leftOutFrom(document, markerIn(document.id)?.step).has(step);
}

/**
 * The steps after the marker. The view follows a moment later. While a tool needs all steps, the marker is
 * at the end.
 */
export function useLeftOut() {
  const document = useCurrentDocument();
  const marker = useHiding(({ markers }) => document && markers.get(document.id));
  const isAll = useNeedsAll();
  return useMemo(
    () => (document && !isAll ? leftOutFrom(document, marker?.step) : NONE),
    [document, marker, isAll],
  );
}

/** Puts it right before this step, or at the end. */
export function putMarker(step: string | undefined) {
  const document = currentDocument();
  if (!document || markerIn(document.id)?.step === step) return;
  const markers = new Map(useHiding.getState().markers);
  if (step === undefined) markers.delete(document.id);
  else markers.set(document.id, { step, known: document.steps.map(({ id }) => id) });
  useHiding.setState({ markers });
}

/** Why the marker has to stay where it is. */
export function whyNotMark() {
  const document = currentDocument();
  if (!document) return whyNoDocument();
  if (!document.steps.length) return "There are no steps yet.";
  if (needsAll()) return "An open tool or sketch works with all steps. Close it first.";
  return whyNotWhileRendering({ id: "showUpTo", menu: "View" });
}

/** The last of the selected steps. */
function lastSelected() {
  const names = new Set(
    useSelection.getState().selected.flatMap(({ kind, name }) => (kind === "step" ? name : [])),
  );
  const steps = currentDocument()?.steps ?? [];
  return steps.findLastIndex(({ id }) => names.has(id));
}

export const whyNotShowUpTo = () =>
  whyNotMark() ?? (lastSelected() < 0 ? "Select a step first." : undefined);

/** Puts the marker right after the last selected step. */
export function showUpTo() {
  const problem = whyNotShowUpTo();
  if (problem) say(problem);
  else putMarker(currentDocument()?.steps[lastSelected() + 1]?.id);
}

export const whyNotShowAllSteps = () =>
  whyNotMark() ?? (isMarked() ? undefined : "All steps show already.");

/** Puts the marker back at the end, and leaves everything else as it is. */
export function showAllSteps() {
  const problem = whyNotShowAllSteps();
  if (problem) say(problem);
  else putMarker(undefined);
}
