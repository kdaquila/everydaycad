import type { EcadDocument, EcadFile } from "@/format";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";

import { isSameShape } from "./isSameShape";

/*
 * While a step is being changed, the engine can end at it, as the rest of the file would take too long.
 * Then only its part is new. Everything else stays in the view as it was, and what later steps made of
 * the part is faded, until the engine has caught up.
 */

/** All that the engine built of this file, if it has done so already. */
export function builtNow(wanted: EcadFile): Solids | undefined {
  const { file, solids, saved, isBuilding } = useServer.getState();
  return solids && saved && !isBuilding && isSameShape(file, wanted) ? solids : undefined;
}

const homeOf = (file: EcadFile, step: string): EcadDocument | undefined =>
  file.documents.find(({ steps }) => steps.some(({ id }) => id === step));

/** New ones take the place of old ones with the same id. */
function merged<Item extends { id: string }>(old: Item[] = [], news: Item[] = []) {
  const byId = new Map(news.map((item) => [item.id, item]));
  const ids = new Set(old.map(({ id }) => id));
  return [
    ...old.map((item) => byId.get(item.id) ?? item),
    ...news.filter(({ id }) => !ids.has(id)),
  ];
}

/** What later steps had made of the part, if there are any. */
function fadedIn(home: EcadDocument, end: number, [part]: Solid[], old: Solid[]) {
  const isLater = home.steps
    .slice(end + 1)
    .some((step) => "part" in step && step.part === part?.id && step.kind !== "sketch");
  return isLater ? old.find(({ id }) => id === part?.id) : undefined;
}

/** An answer that ended early, with the rest as it was the last time. */
export function withRest(file: EcadFile, early: Solids): Solids {
  const { solids: old } = useServer.getState();
  const home = early.ends_at === undefined ? undefined : homeOf(file, early.ends_at);
  if (!old || !home) return early;
  const end = home.steps.findIndex(({ id }) => id === early.ends_at);
  const later = new Set(home.steps.slice(end + 1).map(({ id }) => id));
  const isLater = (where: string) => {
    const [, document, list, id = ""] = where.split("/");
    return document !== home.id || list !== "steps" || later.has(id);
  };
  const faded = fadedIn(home, end, early.parts, old.parts);
  return {
    ...old,
    ...early,
    parts: merged(old.parts, early.parts),
    sketches: merged(old.sketches, early.sketches),
    planes: merged(old.planes, early.planes),
    axes: merged(old.axes, early.axes),
    points: merged(old.points, early.points),
    ucs: merged(old.ucs, early.ucs),
    lofts: merged(old.lofts, early.lofts),
    arrays: merged(old.arrays, early.arrays),
    problems: [...early.problems, ...old.problems.filter(({ where }) => isLater(where))],
    ...(faded && { faded }),
  };
}
