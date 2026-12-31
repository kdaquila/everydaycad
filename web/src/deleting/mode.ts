import type { EcadDocument, EcadFile } from "@/format";
import { compareBuilds, stepOf } from "@/model/effects";
import { hover, type Picked, select, useSelection } from "@/model/selection";
import { isOrigin, whyBuiltIn } from "@/model/origin";
import { useServer } from "@/server/store";
import { watchOthers } from "@/sketch/afterwards";
import { useBuilt } from "@/sketch/built";
import { useSketch } from "@/sketch/state";
import { type NewId, newIdOf } from "@/state/edits";
import * as files from "@/state/file";
import { addPanel, mustWait } from "@/saving/panels";
import { carryOut, carryOutCopies, planCopies, planRemoval } from "@/state/removing";
import { say } from "@/state/window";

import { type Deletion, isDeleting, useDeleting } from "./state";
import { copiesHere, inWords, listed } from "./words";

/*
 * Deleting steps and parts. If nothing else needs them they just go, as undo brings them back. If
 * something does, a panel names all of it first, and it lights up. The engine tries it too, because
 * some things only show then, such as an extrude that goes up to whatever comes next.
 */

const { getState: get, setState: set } = useDeleting;
const NOTHING: ReadonlySet<string> = new Set();

/** The steps, parts, joints and rigid groups among these. */
export const asked = (selected: Picked[]) => ({
  steps: selected.flatMap(({ kind, name }) => (kind === "step" ? [name] : [])),
  parts: selected.flatMap(({ kind, part }) => (kind === "part" ? [part] : [])),
  joints: selected.flatMap(({ kind, name }) => (kind === "joint" ? [name] : [])),
  groups: selected.flatMap(({ kind, name }) => (kind === "rigid_group" ? [name] : [])),
});

export function whyNotDelete(things = useSelection.getState().selected) {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (things.some(isOrigin)) return whyBuiltIn(things, "deleted");
  const { steps, parts, joints, groups } = asked(things);
  return steps.length || parts.length || joints.length || groups.length
    ? undefined
    : "Select a step, part or joint in the list first.";
}

/** How long to wait for the engine before showing the panel anyway, in milliseconds. */
const PATIENCE = 400;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Deletes these, or asks first if anything else has to do with them. */
export function startDeleting(things = useSelection.getState().selected) {
  const problem = whyNotDelete(things);
  const document = files.currentDocument();
  if (problem || !document) {
    say(problem ?? "");
    return;
  }
  if (mustWait(() => startDeleting(things))) return;
  useSketch.setState({ isPicking: false, aimed: undefined });
  hover(null);
  const wanted = asked(things);
  const planned = plan(document, wanted);
  const { dependents, joints, groups, back } = planned.removal;
  const others = joints.length > wanted.joints.length || groups.length > wanted.groups.length;
  const isShown =
    others ||
    [dependents, planned.copies].some(({ length }) => length > 0) ||
    // Whoever takes a combine out expects that, but not whoever takes out the part that it made.
    (back.length > 0 && wanted.parts.length > 0);
  put({ documentId: document.id, asked: wanted, ...planned, withDependents: true, isShown });
  clearTimeout(timer);
  // Nothing is ever built on a joint.
  if (!wanted.steps.length && !wanted.parts.length) {
    learn({ effects: { moved: [], reshaped: [], broken: [] } });
    return;
  }
  timer = setTimeout(() => {
    const { deletion } = get();
    if (deletion && !deletion.isShown) set({ deletion: { ...deletion, isShown: true } });
  }, PATIENCE);
  void tryOut();
}

/** What goes, here and in other documents. */
function plan(document: EcadDocument, wanted: Deletion["asked"]) {
  const file = files.openFile();
  return {
    removal: planRemoval(document, wanted),
    copies: file ? planCopies(file, wanted.parts, document.id, wanted) : [],
  };
}

/** Shows what goes, and what is hurt by that. */
function put(deletion: Deletion) {
  const { removal, effects } = deletion;
  const hurt = effects?.broken.flatMap((problem) => stepOf(problem) ?? []) ?? [];
  const along = deletion.copies.flatMap(({ removal: { steps, dependents } }) => [
    ...steps,
    ...dependents,
  ]);
  const doomed = new Set([...removal.steps, ...removal.dependents, ...along, ...hurt]);
  set({ deletion, doomed });
}

const without = (file: EcadFile, { documentId, removal, copies, withDependents }: Deletion) =>
  carryOutCopies(carryOut(file, documentId, removal, withDependents), withDependents ? copies : []);

/** Steps that go by how a part is after all of its steps, wherever they are in the list. */
const GO_BY_THE_END: ReadonlySet<string> = new Set(["insert", "array", "mirror"]);

/** Whether nothing that stays can turn out differently, as nothing comes after what goes. */
function isTheEnd(file: EcadFile, after: EcadFile, { documentId, copies }: Deletion) {
  if (copies.length) return false; // Those can be in front of steps in other documents.
  const [was, now] = [file, after].map(({ documents }) =>
    documents.find(({ id }) => id === documentId),
  );
  const left = new Set(now?.steps.map(({ id }) => id));
  const first = was?.steps.findIndex(({ id }) => !left.has(id)) ?? -1;
  return (
    first === left.size &&
    after.documents.every(
      ({ joints, steps }) =>
        joints.length === 0 && !steps.some(({ kind }) => GO_BY_THE_END.has(kind)),
    )
  );
}

let asking: { file: EcadFile; withDependents: boolean } | undefined;

/** Lets the engine build the file without it, once it has built the file as it is now. */
async function tryOut() {
  const { deletion } = get();
  const file = files.openFile();
  const { solids, connection, engine, showPreview } = useServer.getState();
  if (!deletion || !file || deletion.effects || deletion.unknown) return;
  const after = without(file, deletion);
  if (isTheEnd(file, after, deletion)) {
    learn({ effects: { moved: [], reshaped: [], broken: [] } });
    return;
  }
  if (connection !== "connected" || engine === "failed") {
    learn({ unknown: "The engine isn't running, so it can't say what else this changes." });
    return;
  }
  // Asked again when that is done.
  if (!solids || useBuilt.getState().file !== file) return;
  const { withDependents } = deletion;
  if (asking?.file === file && asking.withDependents === withDependents) return;
  const mine = { file, withDependents };
  asking = mine;
  const answer = await showPreview(after);
  if (asking !== mine) return;
  asking = undefined;
  if (files.openFile() !== file) return;
  if (answer === null || typeof answer === "string") {
    learn({ unknown: "The engine couldn't try this, so more may change than is said here." });
    return;
  }
  const document = after.documents.find(({ id }) => id === deletion.documentId);
  if (!document) return;
  const home = file.documents.find(({ id }) => id === deletion.documentId);
  const changed = new Set(home && whatChanges(home, deletion).parts);
  learn({ effects: compareBuilds(solids, answer, document, changed) });
}

/** The steps that go, and the parts that have another shape because of that. */
function whatChanges({ steps }: EcadDocument, deletion: Deletion) {
  const { removal, withDependents } = deletion;
  const here = copiesHere(deletion);
  const gone = new Set([
    ...removal.steps,
    ...(withDependents ? removal.dependents : []),
    ...(here ? [...here.steps, ...here.dependents] : []),
  ]);
  const parts = steps.flatMap(({ id, part }) => (part !== undefined && gone.has(id) ? [part] : []));
  return { steps: [...gone], parts };
}

/** Without anything to tell, it is deleted right away. */
function learn(found: Pick<Deletion, "effects" | "unknown">) {
  const { deletion } = get();
  if (!deletion) return;
  const { moved = [], reshaped = [], broken = [] } = found.effects ?? {};
  // Not knowing is something to tell too.
  const isMore =
    found.unknown !== undefined || moved.length > 0 || reshaped.length > 0 || broken.length > 0;
  put({ ...deletion, ...found, isShown: deletion.isShown || isMore });
  if (!deletion.isShown && !isMore) finishDeleting();
}

export function setWithDependents(withDependents: boolean) {
  const { deletion } = get();
  if (!deletion || deletion.withDependents === withDependents) return;
  asking = undefined;
  put({ ...deletion, withDependents, effects: undefined, unknown: undefined });
  void tryOut();
}

export function cancelDeleting() {
  if (!isDeleting()) return;
  clearTimeout(timer);
  asking = undefined;
  set({ deletion: undefined, doomed: NOTHING });
}

/** Says all that happened, also what was in the panel. */
export function finishDeleting() {
  const { deletion } = get();
  const document = files.currentDocument();
  cancelDeleting();
  if (!deletion || document?.id !== deletion.documentId) return;
  // Nobody has to wait for the engine. What it finds is told once it has built this.
  if (!deletion.effects)
    watchOthers({ ...whatChanges(document, deletion), told: deletion.removal.dependents });
  const before = files.openFile()?.documents ?? [];
  files.carryOut(deletion.removal, deletion.withDependents, deletion.copies);
  select(null);
  say(inWords(deletion, document, before));
}

addPanel({
  isOpen: isDeleting,
  // Nobody was asked anything yet, so it just goes on. Otherwise, everything stays.
  close: (isGivingWay) =>
    isGivingWay && !get().deletion?.isShown ? finishDeleting() : cancelDeleting(),
  enter: finishDeleting,
});

/** The file can change meanwhile, by an undo or by someone else. */
function keepUp() {
  const { deletion } = get();
  if (!deletion) return;
  const document = files.currentDocument();
  const steps = deletion.asked.steps.filter((id) => document?.steps.some((it) => it.id === id));
  const parts = deletion.asked.parts.filter((id) => document?.parts.some((it) => it.id === id));
  const joints = deletion.asked.joints.filter((id) => document?.joints.some((it) => it.id === id));
  const groups = deletion.asked.groups.filter((id) =>
    document?.rigid_groups?.some((it) => it.id === id),
  );
  const isLeft = steps.length || parts.length || joints.length || groups.length;
  if (document?.id !== deletion.documentId || !isLeft) {
    cancelDeleting();
    return;
  }
  const wanted = { steps, parts, joints, groups };
  asking = undefined;
  put({
    ...deletion,
    asked: wanted,
    ...plan(document, wanted),
    effects: undefined,
    unknown: undefined,
    isShown: true, // It isn't what was asked for any more, so it doesn't go without a word.
  });
  void tryOut();
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(ids: NewId[]) {
  const { deletion } = get();
  if (!deletion) return;
  const { documentId: old, asked: things } = deletion;
  set({
    deletion: {
      ...deletion,
      documentId: newIdOf(ids, "documents", old),
      asked: {
        steps: things.steps.map((id) => newIdOf(ids, "documents", old, "steps", id)),
        parts: things.parts.map((id) => newIdOf(ids, "documents", old, "parts", id)),
        joints: things.joints.map((id) => newIdOf(ids, "documents", old, "joints", id)),
        groups: things.groups.map((id) => newIdOf(ids, "documents", old, "rigid_groups", id)),
      },
    },
  });
}

let followed = useServer.getState().newIds;

useServer.subscribe((now, was) => {
  if (now.newIds && now.newIds !== followed) followIds(now.newIds);
  followed = now.newIds;
  // The ids can be the same in another file, such as a copy.
  if (now.name !== was.name && now.file !== was.file) cancelDeleting();
  else if (now.file !== was.file) keepUp();
  else if (now.connection !== was.connection || now.engine !== was.engine) {
    const { deletion } = get();
    if (deletion?.unknown) set({ deletion: { ...deletion, unknown: undefined } });
    void tryOut();
  }
});
files.useFile.subscribe((now, was) => {
  // With new ids, it gets those first.
  if (now.currentId !== was.currentId && useServer.getState().newIds === followed) keepUp();
});
useBuilt.subscribe(() => void tryOut());

export { isDeleting, listed };
