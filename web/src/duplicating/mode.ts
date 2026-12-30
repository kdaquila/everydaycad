import { isBlending, useBlend } from "@/blend/state";
import { isLofting, useLoft } from "@/loft/state";
import { isArraying, useArray } from "@/array/state";
import { isMirroring, useMirroring } from "@/mirror/state";
import { isShelling, useShell } from "@/shell/state";
import { isThreading, useThread } from "@/thread/state";
import { awake } from "@/state/combining";
import { isCombining, useCombine } from "@/combining/state";
import { isDeleting, useDeleting } from "@/deleting/state";
import { listed } from "@/deleting/words";
import { useExport } from "@/export/state";
import { holdPreview } from "@/extrude/look";
import { isExtruding, useExtrude } from "@/extrude/state";
import { isGrouping, useGrouping } from "@/grouping/state";
import { isDrilling, useHole } from "@/hole/state";
import { isImporting, useImport } from "@/importing/state";
import { whyNotNow } from "@/inserting/mode";
import { isInserting, useInsert } from "@/inserting/state";
import { isSame } from "@/isSame";
import { isJointing, useJoint } from "@/joint/state";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, type Picked, useSelection } from "@/model/selection";
import { numberFor, partsWith } from "@/move/mode";
import { isMoving, useMove } from "@/move/state";
import { isPlacing, usePlane } from "@/plane/state";
import { isQuick, useQuick } from "@/quick/state";
import { isSectioning, useSection } from "@/section/state";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { type NewId, newIdOf, toSize } from "@/state/edits";
import * as files from "@/state/file";
import { say, useWindow } from "@/state/window";

import { planFor, settledHome } from "./choices";
import { builtNow, isWaiting, lookNow, want } from "./look";
import { AXES, type Axis, type Draft, type Far, isDuplicating, useDuplicate } from "./state";

/*
 * Copies of the selected parts, together with the joints between them. Parts can be picked while the
 * panel is open. Nothing is in the file until OK.
 */

const { getState: get, setState: set } = useDuplicate;

// Starting

export const whyNotDuplicate = () =>
  whyNotNow() ??
  (files.currentDocument()?.parts.length ? undefined : "There's no part to copy yet.");

/** The parts of the document that something is selected on, in the order of the list. */
function chosenIn(selected: Picked[]) {
  const chosen = new Set(partsWith(selected));
  const document = files.currentDocument();
  // One that a combine used up is copied with the part that it is in now.
  return document ? awake(document).parts.flatMap(({ id }) => (chosen.has(id) ? [id] : [])) : [];
}

export function startDuplicating() {
  const problem = whyNotDuplicate();
  if (problem) {
    say(problem);
    return;
  }
  cancelPickAgain();
  stopPicking();
  hover(null);
  useWindow.setState({ draft: undefined });
  const parts = chosenIn(useSelection.getState().selected);
  const documentId = files.currentDocument()?.id ?? "";
  set({
    draft: {
      documentId,
      parts,
      outside: {},
      groups: {},
      hadParts: parts.length > 0,
      isTouched: false,
    },
  });
}

// Choosing

function change(chosen: Partial<Draft>) {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...chosen, isTouched: true } });
}

/** Adds a part that is clicked in the view, or takes it out. Copies that are only shown aren't there yet. */
export function togglePart(id: string | undefined) {
  const { draft } = get();
  const isThere = files.currentDocument()?.parts.some((part) => part.id === id);
  if (!draft || id === undefined || !isThere) return;
  const parts = draft.parts.includes(id)
    ? draft.parts.filter((part) => part !== id)
    : [...draft.parts, id];
  useSelection.setState({ selected: parts.map((part) => ({ kind: "part", part, name: "" })) });
}

export function switchOutside(joint: string, isOn: boolean) {
  const { draft } = get();
  if (draft) change({ outside: { ...draft.outside, [joint]: isOn } });
}

export function switchGroup(group: string, isOn: boolean) {
  const { draft } = get();
  if (draft) change({ groups: { ...draft.groups, [group]: isOn } });
}

/** Everything that the panel shows about the parts that are chosen now. */
export function planNow() {
  const { draft } = get();
  const file = files.openFile();
  if (!draft?.parts.length || !file) return undefined;
  const built = builtNow();
  const there = settledHome(file, draft.documentId, built.placed);
  return there && planFor(draft, there.file, there.home, built);
}

// How far

function farOf(typed: string): Far {
  if (!typed.trim()) return { typed, value: 0 };
  const size = toSize(typed);
  return typeof size === "number" ? { typed, value: size } : { typed };
}

export function typeFar(axis: Axis, typed: string) {
  const [x = 0, y = 0, z = 0] = planNow()?.by ?? [];
  const now = get().draft?.far ?? { X: farOf(`${x}`), Y: farOf(`${y}`), Z: farOf(`${z}`) };
  change({ far: { ...now, [axis]: farOf(typed) } });
  void workOutFar();
}

/** Lets the engine work out the formulas among them. The copies keep only the number. */
async function workOutFar() {
  const { far } = get().draft ?? {};
  if (!far) return;
  const open = AXES.filter((axis) => typeof toSize(far[axis].typed) === "string");
  await Promise.all(
    open.map(async (axis) => {
      const { typed } = far[axis];
      if (!typed.trim()) return;
      const found = await numberFor(typed, false);
      const { draft } = get();
      if (!draft?.far || draft.far[axis].typed !== typed) return;
      const next = typeof found === "string" ? { typed, problem: found } : { typed, value: found };
      if (!isSame(next, draft.far[axis]))
        set({ draft: { ...draft, far: { ...draft.far, [axis]: next } } });
    }),
  );
}

// Leaving

export function whyNotReady({ parts, far }: Draft) {
  if (!parts.length) return "Select the parts to copy first.";
  const each = AXES.map((axis) => far?.[axis]);
  const problem = each.find((it) => it?.problem)?.problem;
  if (problem) return problem;
  if (each.some((it) => it && it.value === undefined))
    return "The distance is still being worked out. Try again in a moment.";
  const { connection, engine } = useServer.getState();
  if (connection !== "connected") return "There's no connection to EverydayCAD right now.";
  if (engine === "failed") return "The engine isn't running, so nothing can be copied now.";
  if (isWaiting()) return "The parts are still being built. Try again in a moment.";
  return lookNow()?.problem;
}

export function cancelDuplicate() {
  if (!isDuplicating()) return;
  hover(null);
  set({ draft: undefined });
}

export function finishDuplicate() {
  const { draft } = get();
  if (!draft) return;
  const problem = whyNotReady(draft);
  const done = problem ? undefined : want();
  if (!done) {
    say(problem ?? "");
    return;
  }
  const next = holdPreview(done.file);
  cancelDuplicate(); // First, or it would follow its own change.
  files.saveExtrude(() => next);
  const made = new Set(done.ids.part.values());
  useSelection.setState({
    selected: [...made].map((part) => ({ kind: "part", part, name: "" })),
  });
  const names = (files.currentDocument()?.parts ?? []).flatMap(({ id, name }) =>
    made.has(id) ? [name] : [],
  );
  say(`Added ${names.length > 4 ? `${names.length} parts` : listed(names)}.`);
}

// Keeping up

let followed = useServer.getState().newIds;

/** While this is open, what is selected is what gets copied. A joint or a loose step is no part. */
useSelection.subscribe(({ selected }, was) => {
  const { draft } = get();
  if (!draft || selected === was.selected) return;
  if (useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const parts = chosenIn(selected);
  if ((selected.length && !parts.length) || isSame(parts, draft.parts)) return;
  set({ draft: { ...draft, parts } });
});

/** The file can change meanwhile, by an undo or by someone else. */
function keepUp() {
  const { draft } = get();
  if (!draft) return;
  const document = files.currentDocument();
  if (document?.id !== draft.documentId) {
    cancelDuplicate();
    return;
  }
  const parts = draft.parts.filter((id) => document.parts.some((part) => part.id === id));
  if (parts.length < draft.parts.length) set({ draft: { ...draft, parts } });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(ids: NewId[]) {
  const { draft } = get();
  if (!draft) return;
  const { documentId, parts, outside, groups } = draft;
  const at = (list: string, id: string) => newIdOf(ids, "documents", documentId, list, id);
  const moved = (list: string, chosen: Record<string, boolean>) =>
    Object.fromEntries(Object.entries(chosen).map(([id, on]) => [at(list, id), on]));
  set({
    draft: {
      ...draft,
      documentId: newIdOf(ids, "documents", documentId),
      parts: parts.map((id) => at("parts", id)),
      outside: moved("joints", outside),
      groups: moved("rigid_groups", groups),
    },
  });
}

useServer.subscribe((now, was) => {
  if (now.newIds && now.newIds !== followed) followIds(now.newIds);
  followed = now.newIds;
  if (now.name !== was.name && now.file !== was.file) cancelDuplicate();
  else if (now.file !== was.file) keepUp();
  // A variable in a formula can be another one by now.
  if (now.file?.variables !== was.file?.variables || now.connection !== was.connection)
    void workOutFar();
});
files.useFile.subscribe((now, was) => {
  // With new ids, it gets those first.
  if (now.currentId !== was.currentId && useServer.getState().newIds === followed) keepUp();
});

// One tool at a time.
const stopFor = (isBusy: () => boolean) => () => {
  if (isBusy()) cancelDuplicate();
};
useWindow.subscribe(stopFor(() => Boolean(useWindow.getState().draft)));
useSketch.subscribe((now, before) => {
  if (now.isPicking || now.open?.id !== before.open?.id) cancelDuplicate();
});
usePlane.subscribe(stopFor(isPlacing));
useExtrude.subscribe(stopFor(isExtruding));
useBlend.subscribe(stopFor(isBlending));
useLoft.subscribe(stopFor(isLofting));
useShell.subscribe(stopFor(isShelling));
useThread.subscribe(stopFor(isThreading));
useArray.subscribe(stopFor(isArraying));
useMirroring.subscribe(stopFor(isMirroring));
useCombine.subscribe(stopFor(isCombining));
useHole.subscribe(stopFor(isDrilling));
useQuick.subscribe(stopFor(isQuick));
useJoint.subscribe(stopFor(isJointing));
useGrouping.subscribe(stopFor(isGrouping));
useDeleting.subscribe(stopFor(isDeleting));
useSection.subscribe(stopFor(isSectioning));
useExport.subscribe(stopFor(() => useExport.getState().draft !== undefined));
useImport.subscribe(stopFor(isImporting));
useInsert.subscribe(stopFor(isInserting));
useMove.subscribe(stopFor(isMoving));
usePickAgain.subscribe(stopFor(() => Boolean(usePickAgain.getState().where)));
