import { addPanel, mustWait } from "@/saving/panels";
import { awake } from "@/state/combining";
import type { EcadDocument, Part } from "@/format";
import { describe } from "@/model/names";
import { shownParts } from "@/model/open";
import { lengthsNow } from "@/units/now";
import { type Picked, useSelection } from "@/model/selection";
import { whyNotAs, whyNotWith } from "@/model/works";
import type { Outlined } from "@/server/messages";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { makesPart } from "@/state/edits";
import { currentDocument, useFile, whyNoDocument } from "@/state/file";
import { say } from "@/state/window";

import {
  type Draft,
  type Flat,
  type FlatFormat,
  type Format,
  isExporting,
  isFlat,
  isMesh,
  useExport,
} from "./state";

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

export function whyNotExport() {
  const reason = whyNoDocument();
  if (reason) return reason;
  const document = currentDocument();
  return document && (hasPart(document) || document.steps.some(({ kind }) => kind === "sketch"))
    ? undefined
    : "There's nothing to export yet.";
}

const hasPart = (document: EcadDocument) => document.parts.some((part) => isMade(document, part));

/** What is selected, if it has an outline, or what to do about it. */
export function outlineOf(document: EcadDocument, selected: Picked[]): Outlined | string {
  const [only, ...others] = selected;
  if (!only) return "Click a flat face in the view, or a sketch in the list.";
  if (others.length) return "Select only one sketch or flat face.";
  if (only.kind === "step" && document.steps.find(({ id }) => id === only.name)?.kind === "sketch")
    return { kind: "sketch", name: only.name };
  const whyNot = whyNotWith(only.part, "exportOutline");
  if (whyNot) return whyNot;
  if (only.kind !== "face") return "Select a flat face in the view, or a sketch in the list.";
  const solid = shownParts().find((each) => each.solid.id === only.part)?.solid;
  const face = solid?.faces.find(({ name }) => name === only.name);
  if (face && !face.plane) return "That face is round. Pick a flat one.";
  return { kind: "face", part: only.part, name: only.name };
}

/** Starts with what is selected, if that is on a part. */
export function startExport() {
  if (isExporting() || mustWait(startExport)) return;
  stopPicking();
  const { selected } = useSelection.getState();
  const document = currentDocument();
  const { parts } = partsFor(document, selected, { isOnlySelected: true });
  set({ draft: { isOnlySelected: parts.length > 0, isBusy: false } });
  if (!document || isFlat(get().format)) lookAtOutline();
  // A sketch only has an outline.
  else if (!hasPart(document) || isSketch(outlineOf(document, selected))) choose({ format: "svg" });
}

const isSketch = (of: Outlined | string) => typeof of === "object" && of.kind === "sketch";

export function choose(chosen: { format?: Format; fineness?: ReturnType<typeof get>["fineness"] }) {
  if (chosen.format && get().draft?.isBusy) {
    say(BUSY);
    return;
  }
  set(chosen);
  forgetRefusal();
  if (chosen.format) lookAtOutline();
}

/** Has the engine make the outline of what is selected, as that says how big it is. */
function lookAtOutline() {
  const { draft, format } = get();
  const document = currentDocument();
  if (!draft) return;
  const of = document && isFlat(format) && outlineOf(document, useSelection.getState().selected);
  const { file, stopExport } = useServer.getState();
  const flat = draft.flat;
  const isAsked = isSameOutline(flat?.of, of) && flat?.format === format && flat.file === file;
  // The selection is also set anew when a rebuild finds the same things again.
  if (isAsked && !flat.refusal) return;
  if (flat && !flat.made && !flat.refusal) stopExport();
  if (!of || typeof of === "string" || !isFlat(format)) {
    if (draft.flat) set({ draft: { ...draft, flat: undefined } });
    return;
  }
  void makeOutline({ of, format, file });
}

const isSameOutline = (a: Outlined | undefined, b: Outlined | string | false | undefined) =>
  a !== undefined &&
  typeof b === "object" &&
  a.kind === b.kind &&
  a.part === b.part &&
  a.name === b.name;

async function makeOutline(flat: Flat) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, flat } });
  const { of, format } = flat;
  const made = await useServer.getState().exportParts({ format, outline: of });
  const { draft: now } = get();
  // Something else may be picked by now.
  if (now?.flat !== flat) return;
  const about = "Nothing was exported, as another export took over.";
  const found = "data" in made ? { made } : { refusal: { ...made, about: made.about || about } };
  set({ draft: { ...now, flat: { ...flat, ...found } } });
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
  const isMaking = draft?.flat && !draft.flat.made && !draft.flat.refusal;
  if (draft?.isBusy || isMaking) useServer.getState().stopExport();
  if (draft) set({ draft: undefined });
};

const BUSY = "It is being made. This can take a moment.";

export function whyNotReady(draft: Draft, parts: Part[]) {
  if (draft.isBusy) return BUSY;
  if (parts.length) return whyNotAs(parts, get().format);
  return draft.isOnlySelected
    ? "Select a part in the view or in the list. Hold Shift for more than one."
    : "There's no part to export yet.";
}

export function whyNotOutline({ flat }: Draft, document: EcadDocument, selected: Picked[]) {
  if (flat?.refusal) return flat.refusal.about;
  if (flat) return flat.made ? undefined : BUSY;
  const of = outlineOf(document, selected);
  return typeof of === "string" ? of : BUSY;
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
  if (isFlat(format)) {
    finishOutline(draft, home, format);
    return;
  }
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
    ...(isMesh(format) && { fineness: fineness[format] }),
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

function finishOutline(draft: Draft, home: EcadDocument, format: FlatFormat) {
  const { selected } = useSelection.getState();
  const problem = whyNotOutline(draft, home, selected);
  const [thing] = selected;
  const made = draft.flat?.made;
  if (problem || !made || !thing) {
    say(problem ?? "");
    return;
  }
  const called = describe(thing, home);
  const name = fileNameFor(called, format);
  download(made.data, name);
  set({ draft: undefined });
  const size = made.size ? `, ${inUnit(made.size)}` : "";
  say(`Exported ${called}${size}. It's in your browser's downloads as ${name}.`);
}

/** Such as "80 × 50 mm", in the unit of the open file. What is exported is always in mm. */
export function inUnit(size: [number, number]) {
  const lengths = lengthsNow();
  return `${size.map((each) => lengths.size(each, true)).join(" × ")} ${lengths.unit}`;
}

addPanel({ isOpen: isExporting, close: cancelExport, enter: () => void finishExport() });

// Keeping up

useServer.subscribe((now, before) => {
  if (now.name !== before.name && now.file !== before.file) cancelExport();
  else if (now.file !== before.file) {
    forgetRefusal();
    lookAtOutline();
  }
});
useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) cancelExport();
});
useSelection.subscribe(({ selected }, before) => {
  if (selected === before.selected) return;
  if (get().draft?.isOnlySelected) forgetRefusal();
  lookAtOutline();
});
