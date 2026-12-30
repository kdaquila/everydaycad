import { isBlending, useBlend, whyNotBesideBlend } from "@/blend/state";
import { isLofting, useLoft, whyNotBesideLoft } from "@/loft/state";
import { isArraying, useArray, whyNotBesideArray } from "@/array/state";
import { isMirroring, useMirroring, whyNotBesideMirror } from "@/mirror/state";
import { isShelling, useShell, whyNotBesideShell } from "@/shell/state";
import { awake } from "@/state/combining";
import { isCombining, useCombine, whyNotBesideCombine } from "@/combining/state";
import { isDeleting, useDeleting, whyNotBesideDeleting } from "@/deleting/state";
import { isExtruding, useExtrude, whyNotBesideExtrude } from "@/extrude/state";
import type { EcadDocument, Part } from "@/format";
import { isDrilling, useHole, whyNotBesideHole } from "@/hole/state";
import { isQuick, useQuick, whyNotBesideQuick } from "@/quick/state";
import { isJointing, useJoint, whyNotBesideJoint } from "@/joint/state";
import { isGrouping, useGrouping } from "@/grouping/state";
import { useImport } from "@/importing/state";
import { useDuplicate } from "@/duplicating/state";
import { useInsert } from "@/inserting/state";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { type Picked, useSelection } from "@/model/selection";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { isSectioning, useSection, whyNotBesideSection } from "@/section/state";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { isSketching, useSketch } from "@/sketch/state";
import { makesPart } from "@/state/edits";
import { currentDocument, useFile, whyNoDocument } from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { type Draft, isExporting, useExport } from "./state";

/* Making a file for other programs. It has what is in the open file, and changes nothing in that. */

const { getState: get, setState: set } = useExport;

/** Whether anything makes this part yet. */
const isMade = ({ steps }: EcadDocument, part: Part) =>
  steps.some((step) => makesPart(step) && step.part === part.id);

/** The parts of the document to export, and those it can't as there is nothing of them yet. */
export function partsFor(
  document: EcadDocument | undefined,
  selected: Picked[],
  { isOnlySelected }: Pick<Draft, "isOnlySelected">,
) {
  const ids = new Set(selected.map(({ part }) => part));
  const asked = document
    ? awake(document).parts.filter(({ id }) => !isOnlySelected || ids.has(id))
    : [];
  return {
    parts: asked.filter((part) => document && isMade(document, part)),
    empty: asked.filter((part) => document && !isMade(document, part)),
  };
}

/** What has to be finished first, if a tool or a sketch is open. */
export function whyNotBesideTool() {
  if (useSketch.getState().open) return "Finish the sketch first.";
  if (isPlacing()) return whyNotBesidePlacing();
  if (isExtruding()) return whyNotBesideExtrude();
  if (isBlending()) return whyNotBesideBlend();
  if (isLofting()) return whyNotBesideLoft();
  if (isShelling()) return whyNotBesideShell();
  if (isArraying()) return whyNotBesideArray();
  if (isMirroring()) return whyNotBesideMirror();
  if (whyNotBesideCombine()) return whyNotBesideCombine();
  if (isDrilling()) return whyNotBesideHole();
  if (isQuick()) return whyNotBesideQuick();
  if (whyNotBesideJoint()) return whyNotBesideJoint();
  if (isDeleting()) return whyNotBesideDeleting();
  if (isSectioning()) return whyNotBesideSection();
  if (hasDraft()) return "Finish the new variable first.";
  if (usePickAgain.getState().chosen) return "Finish picking the face first.";
  return undefined;
}

/** What someone is still busy with isn't in the file, so it wouldn't be in the export either. */
export function whyNotExport() {
  const reason = whyNoDocument() ?? whyNotBesideTool();
  if (reason) return reason;
  const document = currentDocument();
  return document?.parts.some((part) => isMade(document, part))
    ? undefined
    : "There's no part to export yet.";
}

/** Starts with what is selected, if that is on a part. */
export function startExport() {
  if (isExporting()) return;
  cancelPickAgain();
  stopPicking();
  useWindow.setState({ draft: undefined });
  const { selected } = useSelection.getState();
  const { parts } = partsFor(currentDocument(), selected, { isOnlySelected: true });
  set({ draft: { isOnlySelected: parts.length > 0, isBusy: false } });
}

export function choose(chosen: Partial<Omit<ReturnType<typeof get>, "draft">>) {
  set(chosen);
  forgetRefusal();
}

export function chooseOnlySelected(isOnlySelected: boolean) {
  const { draft } = get();
  if (draft?.isBusy) {
    say(BUSY);
    return;
  }
  if (draft) set({ draft: { ...draft, isOnlySelected } });
  forgetRefusal();
}

/** It was about another question. */
function forgetRefusal() {
  const { draft } = get();
  if (draft?.refusal) set({ draft: { ...draft, refusal: undefined } });
}

export const cancelExport = () => {
  const { draft } = get();
  if (draft?.isBusy) useServer.getState().stopExport();
  if (draft) set({ draft: undefined });
};

const BUSY = "It is being made. This can take a moment.";

export function whyNotReady(draft: Draft, parts: Part[]) {
  if (draft.isBusy) return BUSY;
  if (parts.length) return undefined;
  return draft.isOnlySelected
    ? "Select a part in the view or in the list. Hold Shift for more than one."
    : "There's no part to export yet.";
}

/** A name for the file on any computer, whatever the part is called. */
export function fileNameFor(name: string, format: string) {
  const plain = name
    .replaceAll(/[<>:"/\\|?*\p{Cc}]/gu, " ")
    .replaceAll(/\s+/g, " ")
    .replace(/^[ .]+/, "")
    .slice(0, 100)
    .replace(/[ .]+$/, "");
  return `${plain || "Parts"}.${format}`;
}

/** Hands it to the browser, which keeps it with other downloads and never replaces one. */
export function download(data: Uint8Array<ArrayBuffer> | Blob, name: string) {
  const url = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Not right away, as the browser may still have to read it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function finishExport() {
  const { draft, format, fineness } = get();
  const home = currentDocument();
  if (!draft || !home) return;
  const { parts } = partsFor(home, useSelection.getState().selected, draft);
  const [only, ...others] = parts;
  const problem = whyNotReady(draft, parts);
  if (problem || !only) {
    say(problem ?? "");
    return;
  }
  const busy = { ...draft, isBusy: true, refusal: undefined };
  set({ draft: busy });
  const made = await useServer.getState().exportParts({
    format,
    parts: [only.id, ...others.map(({ id }) => id)],
    ...(format !== "step" && { fineness: fineness[format] }),
  });
  // Closing the panel meanwhile means that nobody wants it any more.
  if (get().draft !== busy) return;
  if (!("data" in made)) {
    const about = made.about || "Nothing was exported, as another export took over.";
    set({ draft: { ...draft, refusal: { ...made, about } } });
    return;
  }
  const name = fileNameFor(!others.length ? only.name : home.name, format);
  download(made.data, name);
  set({ draft: undefined });
  const count = others.length ? `${parts.length} parts` : only.name;
  const size = made.triangles ? `, with ${made.triangles.toLocaleString("en")} triangles` : "";
  say(`Exported ${count}${size}. It's in your browser's downloads as ${name}.`);
}

// Keeping up

useServer.subscribe((now, before) => {
  if (now.name !== before.name && now.file !== before.file) cancelExport();
  else if (now.file !== before.file) forgetRefusal();
});
useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) cancelExport();
});
useSelection.subscribe(({ selected }, before) => {
  if (selected !== before.selected && get().draft?.isOnlySelected) forgetRefusal();
});

// One tool at a time. Nothing in this one is lost when another starts.
useWindow.subscribe(({ draft }) => {
  if (draft) cancelExport();
});
useSketch.subscribe(() => {
  if (isSketching()) cancelExport();
});
usePlane.subscribe(() => {
  if (isPlacing()) cancelExport();
});
useExtrude.subscribe(() => {
  if (isExtruding()) cancelExport();
});
useBlend.subscribe(() => {
  if (isBlending()) cancelExport();
});
useLoft.subscribe(() => {
  if (isLofting()) cancelExport();
});
useShell.subscribe(() => {
  if (isShelling()) cancelExport();
});
useArray.subscribe(() => {
  if (isArraying()) cancelExport();
});
useMirroring.subscribe(() => {
  if (isMirroring()) cancelExport();
});
useCombine.subscribe(() => {
  if (isCombining()) cancelExport();
});
useHole.subscribe(() => {
  if (isDrilling()) cancelExport();
});
useQuick.subscribe(() => {
  if (isQuick()) cancelExport();
});
useJoint.subscribe(() => {
  if (isJointing()) cancelExport();
});
useGrouping.subscribe(() => {
  if (isGrouping()) cancelExport();
});
useDeleting.subscribe(() => {
  if (isDeleting()) cancelExport();
});
useSection.subscribe(() => {
  if (isSectioning()) cancelExport();
});
usePickAgain.subscribe(({ where }) => {
  if (where) cancelExport();
});
useImport.subscribe(({ draft }) => {
  if (draft) cancelExport();
});
useInsert.subscribe(({ draft }) => {
  if (draft) cancelExport();
});
useDuplicate.subscribe(({ draft }) => {
  if (draft) cancelExport();
});
