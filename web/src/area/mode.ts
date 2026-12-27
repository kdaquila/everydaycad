import { isSame } from "@/isSame";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { hover, select } from "@/model/selection";
import { isNoting } from "@/notes/state";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import type { AreaShape } from "@/server/messages";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { isSketching, useSketch } from "@/sketch/state";
import { type NewId, newIdOf, newItemIdOf, oldDocumentId } from "@/state/edits";
import * as files from "@/state/file";
import { hasDraft, say, useWindow } from "@/state/window";

import { areasOf, describeAround, describeSize, isUpToDate, keyOf } from "./areas";
import { isPickingAreas, type Picking, useAreas, whyNotBesideAreas } from "./state";

/*
 * Picking areas of a sketch. `showAreas` and `hideAreas` are for any panel that needs some. Below
 * them is what changes the areas of an extrude that is there already.
 */

const { getState: get, setState: set } = useAreas;

const PICK_ONE = "Pick an area.";
const WAIT = "Still building the last change. Try again in a moment.";

/** Shows the areas of a sketch to pick from. Without any to start with, that is the whole sketch. */
export function showAreas(sketch: string, chosen?: string[][]) {
  begin({
    documentId: files.currentDocument()?.id ?? "",
    sketch,
    chosen,
    isChanged: false,
  });
}

function begin(picking: Picking) {
  cancelPickAgain();
  hover(null);
  // Only one thing at a time can be picked for.
  useSketch.setState({ isPicking: false, aimed: undefined });
  set({ picking, aimed: undefined });
}

export function hideAreas() {
  if (!isPickingAreas()) return;
  set({ picking: undefined, aimed: undefined });
  useWindow.setState({ hovered: "" });
}

const isIn = (names: string[][], { around }: AreaShape) =>
  names.some((each) => keyOf(each) === keyOf(around));

export const isChosen = (area: AreaShape, { chosen }: Picking) =>
  chosen ? isIn(chosen, area) : area.is_in_whole;

/** Picks an area, or leaves it out again. */
export function toggleArea(area: AreaShape) {
  const { picking } = get();
  if (!picking) return;
  if (area.problem) {
    say(area.problem);
    return;
  }
  if (!isUpToDate()) {
    say(WAIT);
    return;
  }
  const names = picking.chosen ?? chosenIn(picking);
  const chosen = isIn(names, area)
    ? names.filter((each) => keyOf(each) !== keyOf(area.around))
    : [...names, area.around];
  set({ picking: { ...picking, chosen, isChanged: true } });
}

/** Lights up an area, and says which one it is. */
export function aimAt(area: AreaShape | undefined) {
  const { picking, aimed } = get();
  if (area === aimed) return;
  const sketch = files.sketchIn(files.currentDocument(), picking?.sketch);
  const name = area && `${describeSize(area)} inside ${describeAround(area, sketch)}`;
  set({ aimed: area });
  useWindow.setState({ hovered: area?.problem ?? name ?? "" });
}

/** The areas that are picked and still there, in the order the engine lists them. */
export const chosenIn = (picking: Picking, areas = areasOf(picking.sketch)) =>
  areas.filter((area) => !area.problem && isChosen(area, picking)).map(({ around }) => around);

/** How many of those that were picked can't be found any more. Until it is built, nobody knows. */
export function countGone(picking: Picking, areas = areasOf(picking.sketch), isNew = isUpToDate()) {
  const { chosen } = picking;
  if (!chosen || !isNew) return 0;
  return new Set(chosen.map(keyOf)).size - new Set(chosenIn(picking, areas).map(keyOf)).size;
}

export function whyNotAreas(
  picking: Picking,
  areas = areasOf(picking.sketch),
  isNew = isUpToDate(),
) {
  if (!isNew) return WAIT;
  return chosenIn(picking, areas).length ? undefined : PICK_ONE;
}

// Changing the areas of an extrude

const extrudeAt = (id: string | undefined) =>
  files.currentDocument()?.steps.find((step) => step.kind === "extrude" && step.id === id);

const listedIn = (id: string | undefined) => {
  const step = extrudeAt(id);
  return step?.kind === "extrude" ? step.areas?.map(({ around }) => around) : undefined;
};

export function whyNotEditAreas(id: string | undefined) {
  if (files.whyNoDocument()) return files.whyNoDocument();
  if (useSketch.getState().open) return "Finish the sketch first.";
  if (isPlacing()) return whyNotBesidePlacing();
  if (isNoting()) return "Finish the note first.";
  if (hasDraft()) return "Finish the new variable first.";
  if (isPickingAreas()) return whyNotBesideAreas();
  const step = extrudeAt(id);
  if (step?.kind !== "extrude") return "Select an extrude or a cut in the list first.";
  if (!isUpToDate()) return WAIT;
  const areas = useBuilt.getState().sketches.get(step.sketch)?.areas;
  if (areas?.length) return undefined;
  const name = files.sketchIn(files.currentDocument(), step.sketch)?.name ?? "Its sketch";
  return areas ? `${name} has no closed areas.` : `${name} has a problem. Fix that first.`;
}

/** Asks which areas of its sketch an extrude takes. */
export function editAreas(id: string | undefined) {
  const problem = whyNotEditAreas(id);
  const step = extrudeAt(id);
  if (problem || step?.kind !== "extrude") {
    say(problem ?? "");
    return;
  }
  useWindow.setState({ draft: undefined });
  select(null);
  const before = listedIn(step.id);
  begin({
    documentId: files.currentDocument()?.id ?? "",
    sketch: step.sketch,
    chosen: before,
    step: step.id,
    before,
    isChanged: false,
  });
}

export function finishAreas() {
  const { picking } = get();
  if (!picking?.step) return;
  const problem = whyNotAreas(picking);
  if (problem) {
    say(problem);
    return;
  }
  const { step: id, before } = picking;
  const chosen = chosenIn(picking);
  const was = before?.map(keyOf) ?? chosenIn({ ...picking, chosen: undefined }).map(keyOf);
  const isKept = isSame([...new Set(was)].toSorted(), chosen.map(keyOf).toSorted());
  hideAreas(); // First, or it would follow its own change.
  if (!isKept) files.pickAreas(id, chosen);
  const step = extrudeAt(id);
  if (step) select({ kind: "step", part: step.part ?? "", name: step.id });
}

/** Esc keeps what was picked, like in every other tool. Gives back whether it was for this. */
export function escapeAreas() {
  const { picking } = get();
  if (!picking?.step) return false;
  say("");
  if (picking.isChanged) finishAreas();
  else hideAreas();
  return true;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take the sketch or the extrude away. */
function follow() {
  const { picking } = get();
  if (!picking || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  const { step: id, before } = picking;
  const step = extrudeAt(id);
  const isOther = id !== undefined && (step?.kind !== "extrude" || step.sketch !== picking.sketch);
  if (document?.id !== picking.documentId || !files.sketchIn(document, picking.sketch) || isOther) {
    hideAreas();
    return;
  }
  const now = listedIn(id);
  if (id === undefined || isSame(now, before)) return;
  // What was picked here stays, and otherwise the panel shows what is in the file by now.
  const chosen = picking.isChanged ? picking.chosen : now;
  set({ picking: { ...picking, before: now, chosen } });
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(ids: NewId[]) {
  const { picking } = get();
  if (!picking) return;
  const { sketch, step, chosen, before } = picking;
  const documentId = oldDocumentId(ids, picking.documentId);
  const change = (areas: string[][]) =>
    areas.map((around) =>
      around.map((name) => {
        const id = name.replace(/^-/, "");
        return name.slice(0, name.length - id.length) + newItemIdOf(ids, documentId, sketch, id);
      }),
    );
  const stepId = (id: string) => newIdOf(ids, "documents", documentId, "steps", id);
  set({
    picking: {
      ...picking,
      documentId: newIdOf(ids, "documents", documentId),
      sketch: stepId(sketch),
      step: step && stepId(step),
      chosen: chosen && change(chosen),
      before: before && change(before),
    },
  });
}

useServer.subscribe((now, before) => {
  // Another file can have a step with the same id.
  if (now.name !== before.name && now.file !== before.file) hideAreas();
  else {
    if (now.newIds && now.newIds !== before.newIds) followIds(now.newIds);
    followed = now.newIds;
    if (now.file !== before.file) follow();
  }
});
files.useFile.subscribe(follow);

/** Every build has its areas anew. The one under the mouse may be gone, or in another place. */
useBuilt.subscribe(() => {
  const { picking, aimed } = get();
  if (!aimed) return;
  const [same, ...others] = areasOf(picking?.sketch).filter(
    ({ around }) => keyOf(around) === keyOf(aimed.around),
  );
  aimAt(others.length ? undefined : same);
});

// One tool at a time. They ask first, but nothing may be left half open.
useWindow.subscribe(({ draft }) => {
  if (draft) hideAreas();
});
useSketch.subscribe(() => {
  if (isSketching()) hideAreas();
});
usePlane.subscribe(() => {
  if (isPlacing()) hideAreas();
});
usePickAgain.subscribe(({ where }) => {
  if (where) hideAreas();
});
