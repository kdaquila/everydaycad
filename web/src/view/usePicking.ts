import { type RefObject, useEffect } from "react";

import { aimArea, clickArea } from "@/area/pickArea";
import { aimArray, clickArray } from "@/array/pick";
import { isArraying, useArray } from "@/array/state";
import { aimMirror, clickMirror } from "@/mirror/pick";
import { isMirroring, useMirroring } from "@/mirror/state";
import { pickPart as pickCombined } from "@/combining/mode";
import { isCombining, useCombine } from "@/combining/state";
import { isPickingAreas, useAreas } from "@/area/state";
import { aimEdge, clickEdge } from "@/blend/pickEdge";
import { isBlending, useBlend } from "@/blend/state";
import { aimLoft, clickLoft } from "@/loft/picking";
import { isLofting, useLoft } from "@/loft/state";
import { aimFace, clickFace } from "@/shell/pickFace";
import { aimRound, clickRound } from "@/thread/pickRound";
import { isShelling, useShell } from "@/shell/state";
import { isThreading, useThread } from "@/thread/state";
import { useArrow } from "@/extrude/arrow";
import { chooseShown as chooseFace } from "@/extrude/mode";
import { aimAbout, clickAbout } from "@/extrude/pickAbout";
import { aimSketch, clickSketch } from "@/extrude/pickSketch";
import { goesRound, useExtrude } from "@/extrude/state";
import { aimSpot, clickSpot, type Mouse } from "@/hole/pickSpot";
import { isDrilling, useHole } from "@/hole/state";
import { aimStart, clickStart } from "@/quick/pickStart";
import { isQuick, pipeOf, useQuick } from "@/quick/state";
import { aimPlace, clickPlace } from "@/joint/pickPlace";
import { isJointing, useJoint } from "@/joint/state";
import { togglePart } from "@/grouping/mode";
import { useHiding } from "@/hiding/state";
import { isGrouping, useGrouping } from "@/grouping/state";
import { togglePart as toggleCopied } from "@/duplicating/mode";
import { isDuplicating, useDuplicate } from "@/duplicating/state";
import { chooseShown, isPickingAgain } from "@/model/pickAgain";
import { onParts } from "@/material/chosen";
import { hover, select, useSelection } from "@/model/selection";
import { whyNotWith } from "@/model/works";
import { isMoving, useMove } from "@/move/state";
import { openerOf, selectRow, showMenu } from "@/list/actions";
import { stepKey, stepThing } from "@/list/rows";
import { showThingMenu } from "@/list/ThingMenu";
import { rememberClick } from "@/model/lastClick";
import { currentDocument } from "@/state/file";
import { aimBase, clickBase } from "@/plane/pickBase";
import { isPlacing, usePlane } from "@/plane/state";
import { aimSection, clickSection } from "@/section/pickBase";
import { visibleSolids } from "@/section/shown";
import { isSectioning, useSection } from "@/section/state";
import { aimAxis, clickAxis } from "@/revolve/pickAxis";
import { aimPath, clickPath } from "@/sweep/pickPath";
import type { Sketch } from "@/format";
import { useServer } from "@/server/store";
import { sketchUnder } from "@/sketch/pickClosed";
import { isSketching, useSketch } from "@/sketch/state";
import { say } from "@/state/window";

import { lensOf, pixelIn } from "./lens";
import { castRay, pickFace, rayAt, spot } from "./pick";
import { SLIP } from "./useMouse";
import { isSeeThrough, useView } from "./view";

/** What is at a place in the window, and where on it. */
function spotAt(element: HTMLElement, mouse: { x: number; y: number }) {
  const { x, y } = pixelIn(element, mouse);
  return spot(visibleSolids(), lensOf(element), x, y, isSeeThrough());
}

function pickAt(element: HTMLElement, mouse: { x: number; y: number }) {
  return isPickingAgain() ? faceAt(element, mouse) : (spotAt(element, mouse)?.thing ?? null);
}

/** The sketch with a line at a place. It is drawn over the parts, so it comes before all of those. */
function sketchAt(element: HTMLElement, mouse: { x: number; y: number }) {
  if (isPickingAgain()) return undefined;
  const { x, y } = pixelIn(element, mouse);
  return sketchUnder(lensOf(element), x, y);
}

/** What a click there would select. */
function thingAt(element: HTMLElement, mouse: { x: number; y: number }) {
  const sketch = sketchAt(element, mouse);
  return sketch ? stepThing(sketch) : pickAt(element, mouse);
}

/** The row of a sketch in the Outline. The mouse does the same with both. */
const rowOf = (sketch: Sketch) => ({ key: stepKey(sketch.id), things: [stepThing(sketch)] });

/** The face at a place, also where an edge or a corner is near. */
function faceAt(element: HTMLElement, mouse: { x: number; y: number }) {
  const { x, y } = pixelIn(element, mouse);
  return pickFace(visibleSolids(), lensOf(element), x, y);
}

/* The face that an extrude goes up to. */
const aimTarget = (element: HTMLElement, mouse: { x: number; y: number } | undefined) =>
  hover(mouse ? faceAt(element, mouse) : null);
const clickTarget = (element: HTMLElement, mouse: { x: number; y: number }) =>
  chooseFace(faceAt(element, mouse));

/* The part to move. Dragging it is in `usePartMouse`. */
function partAt(element: HTMLElement, mouse: { x: number; y: number }) {
  const { x, y } = pixelIn(element, mouse);
  const part = castRay(visibleSolids(), rayAt(lensOf(element), x, y))?.thing.part;
  return part === undefined ? null : ({ kind: "part", part, name: "" } as const);
}
const aimPart = (element: HTMLElement, mouse: { x: number; y: number } | undefined) =>
  hover(mouse ? partAt(element, mouse) : null);
const clickPart = (element: HTMLElement, mouse: { x: number; y: number }) =>
  select(partAt(element, mouse));

const clickGrouped = (element: HTMLElement, mouse: { x: number; y: number }) =>
  togglePart(partAt(element, mouse)?.part);

const clickCopied = (element: HTMLElement, mouse: { x: number; y: number }) =>
  toggleCopied(partAt(element, mouse)?.part);

const clickCombined = (element: HTMLElement, mouse: { x: number; y: number }) =>
  pickCombined(partAt(element, mouse)?.part);

type ExtrudeDraft = NonNullable<ReturnType<typeof useExtrude.getState>["draft"]>;
function isPickingIn(whether: (draft: ExtrudeDraft) => boolean | undefined) {
  const { draft } = useExtrude.getState();
  return Boolean(draft && whether(draft));
}

/** What each tool would do with a part that is clicked, as `works.json` calls it. */
const USES = [
  [isBlending, useBlend, "blend"],
  [isLofting, useLoft, "build"],
  [isShelling, useShell, "shell"],
  [isThreading, useThread, "thread"],
  [isArraying, useArray, "array"],
  [isMirroring, useMirroring, "mirror"],
  [isCombining, useCombine, "combine"],
  [isDrilling, useHole, "build"],
  [() => Boolean(pipeOf(useQuick.getState())?.isPickingPath), useQuick, "line"],
  [isQuick, useQuick, "build"],
  [isJointing, useJoint, "joint"],
  [isPlacing, usePlane, "placeOn"],
  [isSectioning, useSection, "placeOn"],
  [() => isPickingIn((draft) => draft.isPickingTarget && goesRound(draft)), useExtrude, "line"],
  [() => isPickingIn((draft) => draft.isPickingTarget), useExtrude, "upTo"],
  [() => isPickingIn((draft) => draft.isPickingPath), useExtrude, "line"],
] as const;

/** Lets a tool have a click. If it finds nothing to use there, and that is on a mesh, it says why. */
function giveClick(click: () => void, element: HTMLElement, mouse: { x: number; y: number }) {
  const [, store, use] = USES.find(([isOn]) => isOn()) ?? [];
  const before = store?.getState();
  const part = use && partAt(element, mouse)?.part;
  click();
  if (!use || store?.getState() !== before) return;
  const whyNot = whyNotWith(part, use);
  if (whyNot) say(whyNot);
}

/** For a tool that has the mouse, but no use for it. */
const NOTHING = { aim: () => {}, click: () => {} };

/** What has the mouse instead of the selection, for tools that pick more than parts. */
function takerOf() {
  const { draft } = useExtrude.getState();
  // The arrow is in front of everything.
  if (useArrow.getState().isAimed) return NOTHING;
  if (isSectioning()) return { aim: aimSection, click: clickSection };
  if (draft?.isPickingTarget)
    return goesRound(draft)
      ? { aim: aimAxis, click: clickAxis }
      : { aim: aimTarget, click: clickTarget };
  if (draft?.isPickingAbout) return { aim: aimAbout, click: clickAbout };
  if (draft && !draft.sketch) return { aim: aimSketch, click: clickSketch };
  if (draft?.isPickingPath) return { aim: aimPath, click: clickPath };
  if (isBlending()) return { aim: aimEdge, click: clickEdge };
  if (isLofting()) return { aim: aimLoft, click: clickLoft };
  if (isShelling()) return { aim: aimFace, click: clickFace };
  if (isThreading()) return { aim: aimRound, click: clickRound };
  if (isArraying()) return { aim: aimArray, click: clickArray };
  if (isMirroring()) return { aim: aimMirror, click: clickMirror };
  if (isCombining()) return { aim: aimPart, click: clickCombined };
  if (isDrilling()) return { aim: aimSpot, click: clickSpot };
  if (isQuick()) {
    const pipe = pipeOf(useQuick.getState());
    if (!pipe) return { aim: aimStart, click: clickStart };
    return pipe.isPickingPath ? { aim: aimPath, click: clickPath } : NOTHING;
  }
  if (isJointing()) return { aim: aimPlace, click: clickPlace };
  if (isGrouping()) return { aim: aimPart, click: clickGrouped };
  if (isDuplicating()) return { aim: aimPart, click: clickCopied };
  if (isMoving()) return { aim: aimPart, click: clickPart };
  if (isPickingAreas()) return { aim: aimArea, click: clickArea };
  return isPlacing() ? { aim: aimBase, click: clickBase } : undefined;
}

/** Whether nothing asks for something in the view, so that a box can be drawn around parts. */
export const canBoxParts = () => !isSketching() && !isPickingAgain() && !takerOf();

/**
 * Hover lights things up. Click selects, with Shift to add, and a double click selects the whole
 * part. A sketch does what its row in the Outline does. While sketching, `useSketchMouse` has the mouse instead.
 */
export function usePicking(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    let mouse: Mouse | undefined;
    let pressed: { x: number; y: number } | undefined;
    let wasDragged = false;
    /** What the first click of a double click was on. That can hide it, or show another one there. */
    let clicked: Sketch | undefined;
    let frame = 0;

    /** Once per picture is enough, however many times the mouse moves. */
    const look = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // Without a mouse here, it or the keyboard may be on a row in a panel, which lights things up.
        if (!mouse || pressed || isSketching()) return;
        const taker = takerOf();
        if (taker) taker.aim(element, mouse);
        else hover(thingAt(element, mouse));
      });
    };
    const onMove = ({ clientX: x, clientY: y, buttons, pointerType, ctrlKey }: PointerEvent) => {
      if (buttons === 0) pressed = undefined;
      if (pressed && Math.hypot(x - pressed.x, y - pressed.y) >= SLIP) wasDragged = true;
      mouse = pointerType === "touch" ? undefined : { x, y, ctrlKey };
      look();
    };
    const onDown = ({ clientX: x, clientY: y }: PointerEvent) => {
      pressed = { x, y };
      wasDragged = false;
    };
    const onUp = () => {
      pressed = undefined;
      look();
    };
    const onOut = ({ relatedTarget }: PointerEvent) => {
      if (relatedTarget instanceof Node && element.contains(relatedTarget)) return;
      mouse = undefined;
      const taker = takerOf();
      if (taker) taker.aim(element, undefined);
      else if (!isSketching()) hover(null);
    };
    const onClick = (event: MouseEvent) => {
      // The second click of a double click is for the whole part.
      if (event.detail > 1) return;
      clicked = undefined;
      if (wasDragged || isSketching()) return;
      const taker = takerOf();
      if (taker) {
        giveClick(() => taker.click(element, event), element, event);
        return;
      }
      if (isPickingAgain()) {
        const thing = pickAt(element, event);
        const whyNot = thing ? undefined : whyNotWith(partAt(element, event)?.part, "placeOn");
        if (whyNot) say(whyNot);
        else chooseShown(thing);
        return;
      }
      clicked = sketchAt(element, event);
      if (clicked) {
        selectRow(rowOf(clicked), event.shiftKey);
        return;
      }
      const spotted = spotAt(element, event);
      select(spotted?.thing ?? null, event.shiftKey);
      // A hole can go there next.
      rememberClick(spotted);
    };
    const onDoubleClick = (event: MouseEvent) => {
      const isTaken = wasDragged || isSketching() || isPickingAgain() || Boolean(takerOf());
      if (clicked && !isTaken) {
        openerOf(clicked)?.();
        return;
      }
      const thing = isTaken ? null : pickAt(element, event);
      if (thing) select({ kind: "part", part: thing.part, name: "" });
    };
    const onMenu = (event: MouseEvent) => {
      if (isSketching() || isPickingAgain() || takerOf()) return;
      const { clientX: x, clientY: y } = event;
      const sketch = sketchAt(element, event);
      const thing = sketch ? null : pickAt(element, event);
      if (sketch) showMenu(rowOf(sketch), x, y);
      else if (thing) showThingMenu(thing, x, y);
    };
    /** The menu key, for what is selected. After a click in the view, no element has the keyboard. */
    const onMenuKey = (event: MouseEvent) => {
      if (event.target !== document.body || event.button === 2) return;
      if (isSketching() || isPickingAgain() || takerOf()) return;
      const { selected } = useSelection.getState();
      const thing = onParts(currentDocument(), selected).findLast(({ kind }) => kind !== "step");
      if (!thing) return;
      event.preventDefault();
      const { left, top, width, height } = element.getBoundingClientRect();
      const { x, y } = mouse ?? { x: left + width / 2, y: top + height / 2 };
      showThingMenu(thing, x, y);
    };

    const listeners = new AbortController();
    const { signal } = listeners;
    element.addEventListener("pointermove", onMove, { signal });
    element.addEventListener("pointerdown", onDown, { signal });
    element.addEventListener("pointerup", onUp, { signal });
    element.addEventListener("pointercancel", onUp, { signal });
    // Not `pointerleave`: React tells a row that the mouse is on it before that comes.
    element.addEventListener("pointerout", onOut, { signal });
    element.addEventListener("click", onClick, { signal });
    element.addEventListener("dblclick", onDoubleClick, { signal });
    element.addEventListener("contextmenu", onMenu, { signal });
    window.addEventListener("contextmenu", onMenuKey, { signal });
    // Things also move under a mouse that stays still.
    const stopView = useView.subscribe(look);
    const stopSketch = useSketch.subscribe((now, before) => {
      if (now.open !== before.open || now.isPicking !== before.isPicking) look();
    });
    const stopSolids = useServer.subscribe((now, before) => {
      if (now.solids !== before.solids) look();
    });
    // A sketch can show only while it is selected.
    const stopSelection = useSelection.subscribe((now, before) => {
      if (mouse && now.selected !== before.selected) look();
    });
    const stopPlane = usePlane.subscribe((now, before) => {
      if (now.draft !== before.draft) look();
    });
    const stopAreas = useAreas.subscribe((now, before) => {
      if (now.picking !== before.picking) look();
    });
    const stopExtrude = useExtrude.subscribe((now, before) => {
      const [draft, was] = [now.draft, before.draft];
      if (
        draft?.isPickingTarget !== was?.isPickingTarget ||
        draft?.isPickingAbout !== was?.isPickingAbout ||
        draft?.isPickingPath !== was?.isPickingPath
      )
        look();
    });
    const stopBlend = useBlend.subscribe((now, before) => {
      if (!now.draft !== !before.draft) look();
    });
    const stopShell = useShell.subscribe((now, before) => {
      if (!now.draft !== !before.draft) look();
    });
    const stopThread = useThread.subscribe((now, before) => {
      if (!now.draft !== !before.draft) look();
    });
    const stopArray = useArray.subscribe((now, before) => {
      if (now.draft !== before.draft) look();
    });
    const stopMirror = useMirroring.subscribe((now, before) => {
      if (now.draft !== before.draft) look();
    });
    const stopLoft = useLoft.subscribe((now, before) => {
      if (now.draft !== before.draft) look();
    });
    const stopCombine = useCombine.subscribe((now, before) => {
      if (now.draft !== before.draft) look();
    });
    const stopHole = useHole.subscribe((now, before) => {
      if (now.draft?.spots !== before.draft?.spots) look();
    });
    const stopQuick = useQuick.subscribe((now, before) => {
      if (now.draft !== before.draft) look();
    });
    const stopJoint = useJoint.subscribe((now, before) => {
      if (now.draft !== before.draft || now.look !== before.look) look();
    });
    const stopGrouping = useGrouping.subscribe((now, before) => {
      if (now.draft !== before.draft) look();
    });
    const stopCopying = useDuplicate.subscribe((now, before) => {
      if (now.draft !== before.draft) look();
    });
    const stopSection = useSection.subscribe(look);
    const stopHiding = useHiding.subscribe(look);
    const stopMove = useMove.subscribe(look);
    return () => {
      listeners.abort();
      stopBlend();
      stopShell();
      stopThread();
      stopArray();
      stopMirror();
      stopLoft();
      stopCombine();
      stopHole();
      stopQuick();
      stopJoint();
      stopGrouping();
      stopCopying();
      stopSection();
      stopHiding();
      stopMove();
      stopExtrude();
      stopAreas();
      stopPlane();
      stopSelection();
      stopView();
      stopSketch();
      stopSolids();
      cancelAnimationFrame(frame);
    };
  }, [ref]);
}
