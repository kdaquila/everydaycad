import { hover } from "@/model/selection";
import type { AreaShape } from "@/server/messages";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { type NewId, newIdOf, newItemIdOf, oldDocumentId } from "@/state/edits";
import * as files from "@/state/file";
import { say, useWindow } from "@/state/window";
import { lengthsNow } from "@/units/now";

import { areasOf, describeAround, isUpToDate, keyOf } from "./areas";
import { isPickingAreas, type Picking, useAreas } from "./state";

/* Picking areas of a sketch. `showAreas` and `hideAreas` are for any panel that needs some. */

const { getState: get, setState: set } = useAreas;

const PICK_ONE = "Pick an area.";
const WAIT = "Still building the last change. Try again in a moment.";

/** Shows the areas of a sketch to pick from. Without any to start with, that is the whole sketch. */
export function showAreas(sketch: string, chosen?: string[][]) {
  hover(null);
  const documentId = files.currentDocument()?.id ?? "";
  set({ picking: { documentId, sketch, chosen, isChanged: false }, aimed: undefined });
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
  if (!isUpToDate(picking.sketch)) {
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
  const { area: sizeOf, unit } = lengthsNow();
  const name = area && `${sizeOf(area.size)} ${unit}² inside ${describeAround(area, sketch)}`;
  set({ aimed: area });
  useWindow.setState({ hovered: area?.problem ?? name ?? "" });
}

/** The areas that are picked and still there, in the order the engine lists them. */
export const chosenIn = (picking: Picking, areas = areasOf(picking.sketch)) =>
  areas.filter((area) => !area.problem && isChosen(area, picking)).map(({ around }) => around);

/** How many of those that were picked can't be found any more. Until it is built, nobody knows. */
export function countGone(
  picking: Picking,
  areas = areasOf(picking.sketch),
  isNew = isUpToDate(picking.sketch),
) {
  const { chosen } = picking;
  if (!chosen || !isNew) return 0;
  return new Set(chosen.map(keyOf)).size - new Set(chosenIn(picking, areas).map(keyOf)).size;
}

export function whyNotAreas(
  picking: Picking,
  areas = areasOf(picking.sketch),
  isNew = isUpToDate(picking.sketch),
) {
  if (!isNew) return WAIT;
  return chosenIn(picking, areas).length ? undefined : PICK_ONE;
}

// Keeping up with the file

let followed = useServer.getState().newIds;

/** Undo, another program or another document can take the sketch away. */
function follow() {
  const { picking } = get();
  if (!picking || useServer.getState().newIds !== followed) return; // It gets its new ids first.
  const document = files.currentDocument();
  if (document?.id !== picking.documentId || !files.sketchIn(document, picking.sketch)) hideAreas();
}

/** Something else can have used the same ids meanwhile. Then the ones from here get other ids. */
function followIds(ids: NewId[]) {
  const { picking } = get();
  if (!picking) return;
  const { sketch, chosen } = picking;
  const documentId = oldDocumentId(ids, picking.documentId);
  const change = (areas: string[][]) =>
    areas.map((around) =>
      around.map((name) => {
        const id = name.replace(/^-/, "");
        return name.slice(0, name.length - id.length) + newItemIdOf(ids, documentId, sketch, id);
      }),
    );
  set({
    picking: {
      ...picking,
      documentId: newIdOf(ids, "documents", documentId),
      sketch: newIdOf(ids, "documents", documentId, "steps", sketch),
      chosen: chosen && change(chosen),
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
