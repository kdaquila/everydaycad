import type { EcadDocument } from "@/format";
import { rememberClick } from "@/model/lastClick";
import { refreshSelection } from "@/model/selection";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { currentDocument, useFile } from "@/state/file";
import { say } from "@/state/window";

import { needsAll, onNeedsAll, useEarlier } from "./leftOut";
import { type Marker, useHiding } from "./state";
import { leftOutFrom, stillMarked, versionsIn } from "./steps";

/*
 * Gets the parts as they are at the marker from the engine, whenever that or the file changes. While
 * someone drags it, one question is under way at a time, and the next one is about where the marker is by
 * then. So the view follows as fast as the engine can, and never falls behind. What it said is kept, and
 * once the marker rests, this asks ahead for the places around it.
 */

/** How many places around the marker are asked for ahead. */
const NEAREST = 16;
/** An answer that takes longer than this, in milliseconds, says that the engine has no time to spare. */
const SLOW = 1500;
/** How many parts are kept besides those of the last place. The oldest ones go first. */
const KEPT = 400;

/** What the engine said about these solids, by part and version. Nothing for a part that isn't there. */
let known: {
  solids?: Solids | null;
  parts: Map<string, Solid | undefined>;
  /** The steps that there is no answer for. */
  failed: Set<string>;
  /** Then nothing more is asked ahead, as whatever someone does next would have to wait for it. */
  isSlow?: boolean;
} = { parts: new Map(), failed: new Set() };

/** Whether someone is about to take hold of the marker. */
let isNear = false;
let isAsking = false;

const keyOf = ([part, version]: [string, string | undefined]) => `${part} ${version}`;

/** A place of the marker, with what is different there. */
function placeAt(document: EcadDocument, step: string) {
  const leftOut = leftOutFrom(document, step);
  return { documentId: document.id, step, leftOut, versions: versionsIn(document, leftOut) };
}
type Place = ReturnType<typeof placeAt>;

/** What the engine still has to say about it. */
const missingFor = ({ versions }: Place) =>
  [...versions].filter((it) => it[1] !== undefined && !known.parts.has(keyOf(it)));

/** Shows the document as it is there, all at once. */
function put({ documentId, step, leftOut, versions }: Place) {
  const { now } = useEarlier.getState();
  const parts = new Map(
    [...versions].map((it) => [
      it[0],
      it[1] === undefined ? undefined : known.parts.get(keyOf(it)),
    ]),
  );
  const isSame =
    now?.documentId === documentId &&
    now.leftOut.size === leftOut.size &&
    [...leftOut].every((id) => now.leftOut.has(id)) &&
    now.parts.size === parts.size &&
    [...parts].every(([id, solid]) => now.parts.has(id) && now.parts.get(id) === solid);
  if (!isSame) useEarlier.setState({ now: { documentId, step, leftOut, parts } });
}

/** Where the marker is now, if it isn't at the end. */
function wanted() {
  const document = currentDocument();
  const marker = document && useHiding.getState().markers.get(document.id);
  const place = marker && placeAt(document, marker.step);
  return place?.leftOut.size ? place : undefined;
}

/** Puts the marker back to where the view is. To the end, if there is no answer for that either now. */
function giveUp({ documentId }: Place) {
  const document = currentDocument();
  const markers = new Map(useHiding.getState().markers);
  const { now } = useEarlier.getState();
  const before = markers.get(documentId);
  const isThere =
    document?.id === documentId &&
    now?.documentId === documentId &&
    !missingFor(placeAt(document, now.step)).length;
  const marker: Marker | undefined =
    before && isThere ? { step: now.step, known: before.known } : undefined;
  if (marker) markers.set(documentId, marker);
  else markers.delete(documentId);
  useHiding.setState({ markers });
}

/** The nearest place that the engine hasn't said everything about, if there is time for that. */
function nextAhead(): Place | undefined {
  const document = currentDocument();
  const { isBuilding } = useServer.getState();
  const here = wanted();
  if (!document || isBuilding || known.isSlow || !(here || isNear)) return undefined;
  const { steps } = document;
  const at = here ? steps.findIndex(({ id }) => id === here.step) : steps.length;
  for (let index = 0; index < NEAREST; index++) {
    const step = steps[index % 2 ? at - (index + 1) / 2 : at + index / 2 + 1];
    if (!step || known.failed.has(step.id)) continue;
    const place = placeAt(document, step.id);
    if (missingFor(place).length) return place;
  }
  return undefined;
}

/** Asks for one place. Gives back whether to go on. */
async function ask(place: Place, isAhead: boolean) {
  const { solids } = useServer.getState();
  const mine = known;
  const missing = missingFor(place);
  const started = performance.now();
  const answer = await useServer.getState().showBefore(
    { document: place.documentId, step: place.step },
    missing.map(([part]) => part),
  );
  if (performance.now() - started > SLOW) mine.isSlow = true;
  // The file has changed since, or the connection is gone. Once that is over, this starts again.
  if (useServer.getState().solids !== solids) return true;
  if (answer === null) return false;
  if (typeof answer === "string") {
    mine.failed.add(place.step);
    if (!isAhead && wanted()?.step === place.step) {
      say(answer);
      giveUp(place);
    }
    return true;
  }
  const found = new Map(answer.parts.map((solid) => [solid.id, solid]));
  for (const it of missing) mine.parts.set(keyOf(it), found.get(it[0]));
  // The marker can be somewhere else by now, and this still is on the way there.
  const now = wanted();
  if (!isAhead && now?.documentId === place.documentId && !needsAll()) put(place);
  const [used, { parts }] = [new Set([...place.versions].map(keyOf)), mine];
  for (const key of parts.keys()) {
    if (parts.size <= KEPT + used.size) break;
    if (!used.has(key)) parts.delete(key);
  }
  return true;
}

async function goOn() {
  if (isAsking) return;
  isAsking = true;
  try {
    for (let isOn = true; isOn;) {
      const { connection, solids } = useServer.getState();
      if (needsAll() || !solids || connection !== "connected") return;
      const here = wanted();
      const isBehind = here !== undefined && missingFor(here).length > 0;
      // Maybe that was just asked ahead, before the marker came here.
      if (here && !isBehind) put(here);
      const next = isBehind ? here : nextAhead();
      if (!next) return;
      // oxlint-disable-next-line no-await-in-loop -- One at a time, so that the newest place goes first.
      isOn = await ask(next, !isBehind);
    }
  } finally {
    isAsking = false;
  }
}

function keepUp() {
  const { solids } = useServer.getState();
  if (known.solids !== solids) known = { solids, parts: new Map(), failed: new Set() };
  const here = wanted();
  if (!here) {
    const { now } = useEarlier.getState();
    if (now) useEarlier.setState({ now: undefined });
  } else if (!needsAll() && (!solids || !missingFor(here).length)) put(here);
  void goOn();
}

/** Someone is about to take hold of the marker, or has gone away from it. */
export function getReady(isOn: boolean) {
  isNear = isOn;
  if (isOn) void goOn();
}

/** With a new step, or without the one that was right after the marker. */
function settle() {
  const { file } = useServer.getState();
  const { markers } = useHiding.getState();
  if (!file || !markers.size || needsAll()) return;
  const left = stillMarked(file, markers);
  if (left !== markers) useHiding.setState({ markers: left });
}

/** Called once, when the app starts. */
export function keepUpWithMarker() {
  useHiding.subscribe((now, before) => {
    if (now.markers !== before.markers) keepUp();
  });
  useServer.subscribe((now, before) => {
    // A new sketch is in the file right before it is open. An empty one goes again, and is no new step.
    if (now.file !== before.file) queueMicrotask(settle);
    if (
      now.solids !== before.solids ||
      now.file !== before.file ||
      now.connection !== before.connection ||
      now.isBuilding !== before.isBuilding
    )
      keepUp();
  });
  useFile.subscribe((now, before) => {
    if (now.currentId !== before.currentId) keepUp();
  });
  useEarlier.subscribe(() => {
    if (needsAll()) return;
    refreshSelection();
    // It can be on what has just gone.
    rememberClick(null);
  });
  onNeedsAll(() => {
    if (!useHiding.getState().markers.size) return;
    refreshSelection();
    // A tool that gives up what it made does that right after it closes.
    queueMicrotask(() => {
      settle();
      keepUp();
    });
  });
}
