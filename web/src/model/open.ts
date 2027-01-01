import { baseDocument } from "@/saving/made";
import { builtBefore } from "@/saving/solidsBefore";
import { useMemo } from "react";

import { isMoved } from "@/move/placing";
import { isSame } from "@/isSame";
import { isRepeatingSteps, useArray } from "@/array/state";
import { isBlending, useBlend } from "@/blend/state";
import { isLofting, useLoft } from "@/loft/state";
import { isMirroringAsDrawn, useMirroring } from "@/mirror/state";
import { isShelling, useShell } from "@/shell/state";
import { isThreading, useThread } from "@/thread/state";
import { isExtruding, useExtrude } from "@/extrude/state";
import { asShownIn, type Earlier, earlierNow, useAsShown, useEarlierNow } from "@/hiding/leftOut";
import { hiddenNow, useHidden } from "@/hiding/look";
import type { EcadDocument, EcadFile, Part, PartPlace } from "@/format";
import { isDrilling, useHole } from "@/hole/state";
import { isQuick, useQuick } from "@/quick/state";
import { joinedPlaces, useJoint } from "@/joint/state";
import { placedSolid } from "@/move/placedSolid";
import { type Places, useMove } from "@/move/state";
import { isPlacing, usePlane } from "@/plane/state";
import type { Problem } from "@/server/messages";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { awake, placesInWholes, usedUp } from "@/state/combining";
import { currentDocument, useCurrentDocument } from "@/state/file";
import { type Look, lookOf, materialOn } from "@/state/materials";
import { isMirrorImage, withArrayCopies } from "@/state/repeating";

import { usePreview } from "./preview";
import { atWork, hiddenTwins, useAtWork } from "./twins";

/* What the window shows of the open document: its solids, and what is wrong with it. */

/** A part that can be drawn. */
export interface ShownPart {
  /** Where the view has it. */
  solid: Solid;
  /** The same, where its steps drew it. */
  drawn: Solid;
  /** How it got from there to where it is. Nothing if it is where it was drawn. */
  place?: PartPlace;
  index: number;
  look: Look;
}

// Where the parts are

/** Where a part is in the view, by its id. */
type PlaceOf = (part: string | undefined) => PartPlace | undefined;

/**
 * Whether something is being made that goes by the parts as they were drawn. Moving a part never
 * changes a shape, so until that is done the view has all of them where they were drawn.
 */
export const isAsDrawn = () =>
  useSketch.getState().open !== undefined ||
  isPlacing() ||
  isExtruding() ||
  isBlending() ||
  isRepeatingSteps() ||
  isMirroringAsDrawn() ||
  isShelling() ||
  isThreading() ||
  isLofting() ||
  isDrilling() ||
  isQuick();

export function useAsDrawn() {
  const isSketching = useSketch((state) => state.open !== undefined);
  const isPlacingNow = usePlane((state) => state.draft !== undefined);
  const isExtrudingNow = useExtrude((state) => state.draft !== undefined);
  const isBlendingNow = useBlend((state) => state.draft !== undefined);
  const isRepeatingNow = useArray(({ draft }) => draft?.of === "steps");
  const isMirroringNow = useMirroring(({ draft }) => draft !== undefined && !draft.isNew);
  const isLoftingNow = useLoft((state) => state.draft !== undefined);
  const isShellingNow = useShell((state) => state.draft !== undefined);
  const isThreadingNow = useThread((state) => state.draft !== undefined);
  const isDrillingNow = useHole((state) => state.draft !== undefined);
  const isQuickNow = useQuick((state) => state.draft !== undefined);
  return (
    isSketching ||
    isPlacingNow ||
    isExtrudingNow ||
    isBlendingNow ||
    isRepeatingNow ||
    isMirroringNow ||
    isShellingNow ||
    isThreadingNow ||
    isLoftingNow ||
    isDrillingNow ||
    isQuickNow
  );
}

/** Tells when the parts go to where they were drawn, or back to their places. */
export function onAsDrawn(tell: () => void) {
  let before = isAsDrawn();
  const look = () => {
    const now = isAsDrawn();
    if (now === before) return;
    before = now;
    tell();
  };
  const stores = [
    useSketch,
    usePlane,
    useExtrude,
    useBlend,
    useArray,
    useMirroring,
    useShell,
    useThread,
    useLoft,
    useHole,
    useQuick,
  ];
  for (const store of stores) store.subscribe(look);
}

/**
 * Where they are, also while the view has them where they were drawn. Joints can have put a part
 * somewhere else than the file says. That counts until the file says something new about that part.
 */
function placesIn(
  document: EcadDocument | undefined,
  moving: Places | undefined,
  placed: Solids["placed"],
): PlaceOf {
  // The copies that arrays make of a part go along with it.
  const dragged = moving && document ? withArrayCopies(document, moving) : moving;
  const solved = new Map(placed?.map((it) => [it.id, it]));
  const saved = new Map(
    document?.parts.map((part) => {
      const now = solved.get(part.id);
      if (now && isSame(now.was, part.place)) return [part.id, now.place];
      return [part.id, isMoved(part) ? part.place : undefined];
    }),
  );
  const placeOf: PlaceOf = (part = "") =>
    dragged && part in dragged ? dragged[part] : saved.get(part);
  if (!document || !usedUp(document).size) return placeOf;
  // One that is used up is only a piece of another part, so it is where that has it.
  const inWholes = placesInWholes(document, placeOf);
  return (part = "") => (inWholes.has(part) ? inWholes.get(part) : placeOf(part));
}

const AS_DRAWN: PlaceOf = () => undefined;

export function usePlaces(): PlaceOf {
  const document = useCurrentDocument();
  const dragged = useMove((state) => state.moving);
  const joined = useJoint(joinedPlaces);
  const moving = dragged ?? joined;
  const placed = useServer((state) => state.solids?.placed);
  const asDrawn = useAsDrawn();
  return useMemo(
    () => (asDrawn ? AS_DRAWN : placesIn(document, moving, placed)),
    [document, moving, placed, asDrawn],
  );
}

/** The parts that aren't where they were drawn, once nothing asks for them to be there. */
export function useMovedParts(): Part[] {
  const document = useCurrentDocument();
  const placed = useServer((state) => state.solids?.placed);
  return useMemo(() => {
    const placeOf = placesIn(document, undefined, placed);
    return document ? awake(document).parts.filter(({ id }) => placeOf(id)) : [];
  }, [document, placed]);
}

export const places = (): PlaceOf =>
  isAsDrawn()
    ? AS_DRAWN
    : placesIn(
        currentDocument(),
        useMove.getState().moving ?? joinedPlaces(useJoint.getState()),
        useServer.getState().solids?.placed,
      );

/** Where they are without what is being made, such as a joint. */
export const savedPlaces = (): PlaceOf =>
  placesIn(baseDocument(), undefined, builtBefore()?.placed);

// What there is to see

const ALL_STEPS: ReadonlyMap<string, Earlier> = new Map();

function show(
  file: EcadFile | null,
  document: EcadDocument | undefined,
  solids: Solids | null,
  placeOf: PlaceOf,
  earlier: ReadonlyMap<string, Earlier> = ALL_STEPS,
): ShownPart[] {
  if (!document || !solids) return [];
  const byId = new Map(asShownIn(solids.parts, earlier).map((solid) => [solid.id, solid]));
  return document.parts.flatMap((part, index) => {
    const { id } = part;
    const look = lookOf(file, materialOn(file, id));
    const drawn = byId.get(id);
    const place = placeOf(id);
    return drawn ? [{ solid: placedSolid(drawn, place), drawn, place, index, look }] : [];
  });
}

type Preview = NonNullable<ReturnType<typeof usePreview.getState>["preview"]>;

/** Materials and places are those of the open file, as they can change under a preview. */
function showPreview(
  { file, solids, step }: Preview,
  open: EcadFile | null,
  document: EcadDocument | undefined,
  placeOf: PlaceOf,
): ShownPart[] {
  const looks = new Map(document?.parts.map((part) => [part.id, part]));
  const home = file.documents.find(({ id }) => id === document?.id);
  // A part that isn't in the open file yet, such as a copy, is where the preview has it.
  const news = new Map(home?.parts.flatMap((it) => (looks.has(it.id) ? [] : [[it.id, it]])));
  // So is a mirror image that goes across something else now.
  const made = home?.steps.find(({ id }) => id === step);
  const image = isMirrorImage(made) ? home?.parts.find(({ id }) => id === made.part) : undefined;
  if (image && !isSame(image.place, looks.get(image.id)?.place)) news.set(image.id, image);
  const parts = show(file, home, solids, (id = "") =>
    news.has(id) ? news.get(id)?.place : placeOf(id),
  );
  return parts.map((shown) => {
    const part = looks.get(shown.solid.id);
    return part ? { ...shown, look: lookOf(open, materialOn(open, part.id)) } : shown;
  });
}

/** Without the parts that are right inside another one now. `work` is what the open tool is about. One
 * that someone hid doesn't count, or it would stand for the others and nothing would show. */
function apart(
  parts: ShownPart[],
  file: EcadFile | null,
  document: EcadDocument | undefined,
  work: string,
  gone: ReadonlySet<string>,
) {
  if (!file || !document) return parts;
  const ids = parts.flatMap(({ solid }) => (gone.has(solid.id) ? [] : [solid.id]));
  const hidden = hiddenTwins(file, document, ids, work);
  return hidden.size ? parts.filter(({ solid }) => !hidden.has(solid.id)) : parts;
}

/** Whether copies are left out of the view now, as they are right inside each other. */
export function useHidesTwins() {
  const document = useCurrentDocument();
  const file = useServer((state) => state.file);
  const solids = useServer((state) => state.solids);
  const work = useAtWork();
  const gone = useHidden();
  const asDrawn = useAsDrawn();
  return useMemo(() => {
    const parts = asDrawn ? show(file, document, solids, AS_DRAWN) : [];
    return apart(parts, file, document, work, gone).length < parts.length;
  }, [file, document, solids, work, gone, asDrawn]);
}

/** What there is in the view, also what is hidden: the parts as they are, or as they would be after what is being done. */
export function useShownParts() {
  const document = useCurrentDocument();
  const file = useServer((state) => state.file);
  const solids = useServer((state) => state.solids);
  const preview = usePreview((state) => state.preview);
  const placeOf = usePlaces();
  const work = useAtWork();
  const gone = useHidden();
  const earlier = useEarlierNow();
  return useMemo(() => {
    const parts = preview
      ? showPreview(preview, file, document, placeOf)
      : show(file, document, solids, placeOf, earlier);
    return placeOf === AS_DRAWN ? apart(parts, file, document, work, gone) : parts;
  }, [file, document, solids, preview, placeOf, work, gone, earlier]);
}

export function shownParts() {
  const { preview } = usePreview.getState();
  const [file, document] = [useServer.getState().file, currentDocument()];
  const parts = preview ? showPreview(preview, file, document, places()) : shownNow();
  return isAsDrawn() ? apart(parts, file, document, atWork(), hiddenNow()) : parts;
}

/**
 * Whether there is a part for a tool to start with. While a panel has something in it that can't work,
 * its preview can have none, but the file still does.
 */
export const hasParts = () => shownParts().length > 0 || allNow().length > 0;

/** Which of these solids can be clicked: not those of copies that are left out of the view now. */
export function notInside(solids: Solid[]) {
  const [file, document] = [useServer.getState().file, currentDocument()];
  if (!file || !document || !isAsDrawn()) return solids;
  const gone = hiddenNow();
  const ids = solids.flatMap(({ id }) => (gone.has(id) ? [] : [id]));
  const hidden = hiddenTwins(file, document, ids, atWork());
  return hidden.size ? solids.filter(({ id }) => !hidden.has(id)) : solids;
}

const savedNow = (earlier?: ReadonlyMap<string, Earlier>) => {
  const { file, solids } = useServer.getState();
  return show(file, currentDocument(), solids, places(), earlier);
};

/** The parts as they are saved, without what a preview adds. */
export const shownNow = () => savedNow(earlierNow());

/** The same with all their steps, also those that are left out of the view. */
export const allNow = () => savedNow();

/** The parts for a tool to start with. All of their steps count, as what it makes goes after those. */
export const partsAtEnd = () => (earlierNow().size ? allNow() : shownParts());

/** The saved solids, as far as they show, where the view has them. For what doesn't go by a preview. */
export function usePlacedSolids() {
  const solids = useAsShown(useServer((state) => state.solids?.parts));
  const placeOf = usePlaces();
  return useMemo(
    () => solids?.map((solid) => placedSolid(solid, placeOf(solid.id))),
    [solids, placeOf],
  );
}

/** What is good to know about a step of the document on screen, if it is built. */
export function useNote(step: string | undefined) {
  const home = useCurrentDocument()?.id;
  const where = `documents/${home}/steps/${step}`;
  return useServer((state) => state.solids?.notes?.find((note) => note.where === where)?.message);
}

/** Everything wrong with the file. The rebuild finds more than opening does, so it wins. */
export function useProblems(): Problem[] {
  const found = useServer((state) => state.problems);
  const built = useServer((state) => state.solids?.problems);
  return built ?? found;
}
