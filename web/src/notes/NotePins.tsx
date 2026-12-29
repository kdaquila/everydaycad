import { cn } from "cn";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Vector3 } from "three";

import { useBlend } from "@/blend/state";
import { useLoft } from "@/loft/state";
import { useShell } from "@/shell/state";
import { useHole } from "@/hole/state";
import { useQuick } from "@/quick/state";
import { useJoint } from "@/joint/state";
import { useGrouping } from "@/grouping/state";
import { useLinking } from "@/linking/state";
import { useExtrude } from "@/extrude/state";
import type { PartPlace } from "@/format";
import { isSame as isSameData } from "@/isSame";
import { usePlaces, useShownParts } from "@/model/open";
import { usePickAgain } from "@/model/pickAgain";
import { placingOf, pointIn } from "@/move/placing";
import type { Bounds } from "@/pieces/ToolPanel";
import { usePlane } from "@/plane/state";
import { cutNow, useVisibleParts, type VisiblePart } from "@/section/shown";
import { useSection } from "@/section/state";
import type { NotePlace, Place } from "@/server/messages";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { lensOf } from "@/view/lens";
import { canSee, type Lens } from "@/view/pick";
import { axes } from "@/view/orbit";
import { useView } from "@/view/view";

import { closeNote, leaveNote, moveNote, removeNote, selectNote, typeAtPin } from "./mode";
import { OpenNote, type Spot, TypedNote, Words } from "./NoteCard";
import { type Numbered, useNumbered } from "./open";
import { isInside } from "./placeCard";
import { type Flag, glide, type Stand, standAside, wayInView, wayOut } from "./standAside";
import { type Draft, useNotes } from "./state";

/** Where the notes are now. The engine only says where they are on their parts as those were drawn. */
function useNotePlaces(notes: Numbered[]) {
  const found = useServer((state) => state.solids?.notes);
  const placeOf = usePlaces();
  return useMemo(() => {
    const parts = new Map(notes.map(({ note }) => [note.id, note.spot.part]));
    return found?.map(({ id, at }) => ({ id, at: placed(at, placeOf(parts.get(id))) }));
  }, [found, notes, placeOf]);
}

const placed = (at: Place, place: PartPlace | undefined): Place =>
  place ? pointIn(placingOf(place), new Vector3(...at)).toArray() : at;

/** Where a place is in the view, in pixels. */
function pixelOf(at: Place, { camera, width, height }: Lens) {
  const { x, y, z } = new Vector3(...at).project(camera);
  if (z > 1) return undefined; // Behind the camera.
  return { left: ((x + 1) / 2) * width, top: ((1 - y) / 2) * height };
}

const STILL = 100; // milliseconds without the view moving

/** Whether a section view took away what is there. */
function isCutAway(at: Vector3) {
  const cut = cutNow();
  return cut !== undefined && at.clone().sub(cut.at).dot(cut.out) > 1e-3;
}

/**
 * The notes with a part in front of them, or on what a section view took away. On a part with many
 * faces that takes too long to work out for every picture while the view turns, so it waits until
 * that is over.
 */
function useHidden(element: HTMLElement, shown: VisiblePart[], places: NotePlace[] | undefined) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const solids = shown.map(({ solid }) => solid);
      const lens = lensOf(element);
      const behind = (places ?? []).filter((place) => {
        const at = new Vector3(...place.at);
        return isCutAway(at) || !canSee(solids, lens, at);
      });
      setHidden(new Set(behind.map(({ id }) => id)));
    };
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(look, STILL);
    };
    wait();
    const stop = useView.subscribe(wait);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [element, shown, places]);
  return hidden;
}

const pinLook = (isOn?: boolean) =>
  cn(
    "absolute flex h-5 min-w-5 -translate-1/2 items-center justify-center rounded-full border-[1.5px] border-bar px-1 text-small font-semibold tabular-nums",
    isOn ? "bg-selected text-on-tip" : "bg-tip text-on-tip",
  );

/** The spot that is being picked, which has no id yet if the note is new. */
const NEW = "";

interface LeaderProps {
  spot: Flag["spot"];
  pin: Flag["spot"];
  isOn?: boolean;
  /** Behind a part, like its pin. */
  isFaint?: boolean;
}

/** From the spot of a note to its pin. The mouse goes right through it, to what is there. */
function Leader({ spot, pin, isOn, isFaint }: LeaderProps) {
  const line = { x1: spot.left, y1: spot.top, x2: pin.left, y2: pin.top };
  return (
    <g className={cn(isFaint && "opacity-45")}>
      <line {...line} className="stroke-bar stroke-[3.5]" />
      <line {...line} className={cn("stroke-[1.5]", isOn ? "stroke-selected" : "stroke-tip")} />
      <circle
        cx={spot.left}
        cy={spot.top}
        r={3}
        className={cn("stroke-bar", isOn ? "fill-selected" : "fill-tip")}
      />
    </g>
  );
}

/** Long enough to get from a pin to its words, in milliseconds. */
const LINGER = 200;

interface PinProps extends Spot, Numbered {
  isHidden: boolean;
  /** Whether it is open, and lit up in the list. */
  isOn: boolean;
  /** What is being typed for it, right here. */
  draft?: Draft;
}

function Pin({ note, number, pixel, view, isLeft, isHidden, isOn, draft }: PinProps) {
  const { id, text, by } = note;
  const label = number ? String(number) : "✓";
  const [isAimed, setAimed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const aim = (aimed: boolean) => {
    clearTimeout(timer.current);
    if (aimed) setAimed(true);
    else timer.current = setTimeout(() => setAimed(false), LINGER);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  // Someone at the keyboard goes on from the pin. After a mouse, the view has the keyboard.
  const pin = useRef<HTMLButtonElement>(null);
  const isKeyed = useRef(false);
  const isOpenedByKey = useRef(false);
  const isQuiet = useRef(false);
  const isTyping = draft !== undefined;
  const wasTyping = useRef(isTyping);
  const byKey = () => {
    isKeyed.current = true;
    setTimeout(() => (isKeyed.current = false));
  };
  useEffect(() => {
    const goesBack = isKeyed.current && (!wasTyping.current || isOpenedByKey.current);
    wasTyping.current = isTyping;
    // What had the keyboard is gone.
    if (!goesBack || document.activeElement !== document.body) return;
    // After closing a note, its words shouldn't come right back.
    isQuiet.current = !isOn;
    pin.current?.focus();
  }, [isTyping, isOn]);

  /** The keyboard goes on to the next pin. */
  const remove = () => {
    const all = [...document.querySelectorAll<HTMLElement>("[data-pin]")];
    const next = all[(all.indexOf(pin.current!) + 1) % all.length];
    removeNote(id);
    if (isKeyed.current && next !== pin.current) next?.focus();
  };

  const isFront = isOn || isAimed || isTyping;
  const spot = { pixel, view, isLeft };
  return (
    <div
      role="presentation"
      className={cn("absolute", isFront && "z-10", isHidden && !isFront && "opacity-45")}
      style={{ left: pixel.left, top: pixel.top }}
      onPointerEnter={() => aim(true)}
      onPointerLeave={() => aim(false)}
      onFocus={() => {
        aim(!isQuiet.current);
        isQuiet.current = false;
      }}
      onBlur={(event) => {
        aim(false);
        const next = event.relatedTarget;
        // A question about leaving the file is about this note, so that waits for the answer.
        if (!next || event.currentTarget.contains(next) || next.closest("[role=dialog]")) return;
        // By now it can have another id, or be in the panel.
        if (useNotes.getState().draft?.id === id) leaveNote();
      }}
      onClickCapture={({ detail }) => {
        isOpenedByKey.current = detail === 0;
        if (detail === 0) byKey();
      }}
      // A press beside the field, such as on who wrote it, leaves the keyboard with the words.
      onMouseDown={(event) => {
        const { target } = event;
        const isForPress = target instanceof Element && target.closest("textarea, form button");
        if (isTyping && !isForPress) event.preventDefault();
      }}
      onKeyDown={({ key }) => {
        if (key !== "Escape" && key !== "Enter") return;
        byKey();
        if (key === "Escape" && !isTyping) setAimed(false);
      }}
    >
      <button
        ref={pin}
        type="button"
        data-pin
        aria-label={`Note ${label}: ${text}`}
        aria-expanded={isOn}
        className={cn(pinLook(isOn), "pointer-events-auto")}
        onClick={() => selectNote(id)}
        onDoubleClick={() => typeAtPin(id)}
      >
        {label}
      </button>
      {draft ? (
        <TypedNote draft={draft} by={by} {...spot} />
      ) : isOn ? (
        <OpenNote note={note} label={label} onRemove={remove} {...spot} />
      ) : (
        isAimed && <Words id={id} text={text} {...spot} />
      )}
    </div>
  );
}

/** Where the buttons over the view are, which would take the mouse from a pin under them. */
function buttonsOver(element: HTMLElement): Bounds[] {
  const view = element.getBoundingClientRect();
  const buttons = element.parentElement?.querySelectorAll("[data-over-view]") ?? [];
  return [...buttons].map((each) => {
    const { left, right, top, bottom } = each.getBoundingClientRect();
    return {
      left: left - view.left,
      right: right - view.left,
      top: top - view.top,
      bottom: bottom - view.top,
    };
  });
}

/** The pins in the last picture. There is only one view. */
let drawn: ReadonlyMap<string, Stand> = new Map();

/** Where to draw the pins. One that has to go to another side of its spot takes a few pictures. */
function useGliding(flags: Flag[], view: Spot["view"], buttons: Bounds[]) {
  const [, drawAgain] = useState({});
  const wanted = standAside(flags, view, buttons);
  const stands = new Map<string, Stand>();
  const pins = new Map<string, Spot["pixel"] & { isLeft: boolean }>();
  let isThere = true;
  for (const { id, spot } of flags) {
    const goal = wanted.get(id)!;
    const [x, y] = [goal.left - spot.left, goal.top - spot.top];
    const stand = glide(drawn.get(id), x, y);
    if (Math.hypot(x - stand.x, y - stand.y) > 0.01) isThere = false;
    stands.set(id, stand);
    pins.set(id, { left: spot.left + stand.x, top: spot.top + stand.y, isLeft: stand.isLeft });
  }
  useLayoutEffect(() => {
    drawn = stands;
  });
  useEffect(
    () => () => {
      drawn = new Map();
    },
    [],
  );
  useEffect(() => {
    if (isThere) return undefined;
    const frame = requestAnimationFrame(() => drawAgain({}));
    return () => cancelAnimationFrame(frame);
  });
  return pins;
}

function Pins({ element, notes }: { element: HTMLElement; notes: Numbered[] }) {
  // The view moving is what moves them.
  const pose = useView((state) => state.pose);
  useView();
  const parts = useShownParts();
  const placeOf = usePlaces();
  const found = useNotePlaces(notes);
  const hidden = useHidden(element, useVisibleParts(), found);
  const places = new Map(found?.map(({ id, at }) => [id, at] as const));
  const draft = useNotes((state) => state.draft);
  const selected = useNotes((state) => state.selected);
  const added = useNotes((state) => state.placed);
  if (added) {
    const part = notes.find(({ note }) => note.id === added.id)?.note.spot.part;
    places.set(added.id, placed(added.at, placeOf(part)));
  }
  const lens = lensOf(element);
  const at =
    (draft?.at && placed(draft.at, placeOf(draft.spot?.part))) ??
    (draft?.id && isSameData(draft.spot, draft.before?.spot) ? places.get(draft.id) : undefined);
  const pixel = at && pixelOf(at, lens);
  const isAtPin = draft?.isAtPin;
  // Without a pin to type beside, the panel goes on with it. It also says if the spot is gone.
  const isPinGone = isAtPin && !pixel;
  useEffect(() => {
    if (isPinGone && draft?.id) moveNote(draft.id);
  }, [isPinGone, draft?.id]);
  const view = { width: lens.width, height: lens.height };
  const facing = axes(pose);
  const flagOf = (id: string, place: Place, spot: Flag["spot"], part?: string): Flag => {
    const solid = parts.find((each) => each.solid.id === part)?.solid;
    return { id, at: place, spot, way: wayInView(wayOut(place, solid), facing) };
  };

  const shown = notes.flatMap(({ note, number }) => {
    const { id, spot, done } = note;
    const place = places.get(id);
    const isOn = selected === id;
    // Pins would only be in the way of picking a spot, and one that is done has had its use.
    if (!place || (draft && !isAtPin) || (done && !isOn)) return [];
    const typed = draft?.id === id ? draft : undefined;
    const there = pixelOf(place, lens);
    // One past the edge of the view takes its note along, but never while that is being typed.
    if (!there || !(typed || isInside(there, view))) return [];
    const isHidden = hidden.has(id);
    return [{ note, number, isOn, isHidden, typed, flag: flagOf(id, place, there, spot.part) }];
  });
  const picked = at && pixel && !isAtPin ? flagOf(NEW, at, pixel, draft?.spot?.part) : undefined;
  const flags = picked ? [picked] : shown.map(({ flag }) => flag);
  const pins = useGliding(flags, view, buttonsOver(element));
  const pickedPin = pins.get(NEW);
  return (
    <>
      <svg className="absolute size-full" aria-hidden="true">
        {picked && pickedPin && <Leader spot={picked.spot} pin={pickedPin} isOn />}
        {shown.map(({ flag, isOn, isHidden }) => (
          <Leader
            key={flag.id}
            spot={flag.spot}
            pin={pins.get(flag.id)!}
            isOn={isOn}
            isFaint={isHidden && !isOn}
          />
        ))}
      </svg>
      {shown.map(({ note, number, isOn, isHidden, typed }) => {
        const pin = pins.get(note.id)!;
        return (
          <Pin
            key={note.id}
            {...{
              note,
              number,
              pixel: pin,
              view,
              isLeft: pin.isLeft,
              isHidden,
              isOn,
              draft: typed,
            }}
          />
        );
      })}
      {picked && pickedPin && (
        <div
          className="absolute"
          style={{ left: pickedPin.left, top: pickedPin.top }}
          aria-hidden="true"
        >
          <span className={pinLook(true)} />
          {draft?.text.trim() && (
            <Words text={draft.text} pixel={pickedPin} view={view} isLeft={pickedPin.isLeft} />
          )}
        </div>
      )}
    </>
  );
}

const elementOf = ({ target }: Event) => (target instanceof Element ? target : undefined);

/** Whether a long note under the mouse has more to scroll to. */
function isScrolling(event: WheelEvent) {
  const long = elementOf(event)?.closest("textarea, [data-scrolls]");
  return !event.ctrlKey && long && long.scrollHeight > long.clientHeight;
}

/** What a press or click outside an open note does to it. The view itself is in `usePicking`. */
function useLeaving(element: HTMLElement | null) {
  useEffect(() => {
    const listeners = new AbortController();
    const options = { signal: listeners.signal, capture: true };
    const isElsewhere = (event: Event) => !elementOf(event)?.closest("main, [role=dialog]");
    // Before the click, so that it already goes by what was typed, such as Undo.
    window.addEventListener("pointerdown", (event) => isElsewhere(event) && leaveNote(), options);
    // Looking at the part from another side leaves it open. A click on its row opens it again.
    window.addEventListener("click", (event) => isElsewhere(event) && closeNote(), options);
    // Turning the view leaves the keyboard with the words.
    const keepKeyboard = (event: MouseEvent) => {
      const isInView = element?.previousElementSibling?.contains(elementOf(event) ?? null);
      if (isInView && useNotes.getState().draft?.isAtPin) event.preventDefault();
    };
    window.addEventListener("mousedown", keepKeyboard, options);
    return () => listeners.abort();
  }, [element]);
}

/** The notes on the parts, over the view. You see what one says by pointing at it, or opening it. */
export function NotePins() {
  const notes = useNumbered();
  const [element, setElement] = useState<HTMLElement | null>(null);
  useLeaving(element);
  useEffect(() => {
    // The wheel zooms the view, also when the mouse is on a pin.
    const passOn = (event: WheelEvent) => {
      if (isScrolling(event)) return;
      event.preventDefault();
      element?.previousElementSibling?.dispatchEvent(new WheelEvent(event.type, event));
    };
    element?.addEventListener("wheel", passOn, { passive: false });
    return () => element?.removeEventListener("wheel", passOn);
  }, [element]);
  // Pins would only be in the way of the mouse.
  const isSketching = useSketch((state) => state.isPicking || state.open !== undefined);
  const isPicking = usePickAgain((state) => state.where !== "");
  const isPlacing = usePlane((state) => state.draft !== undefined);
  const isExtruding = useExtrude((state) => state.draft !== undefined);
  const isBlending = useBlend((state) => state.draft !== undefined);
  const isLofting = useLoft((state) => state.draft !== undefined);
  const isShelling = useShell((state) => state.draft !== undefined);
  const isDrilling = useHole((state) => state.draft !== undefined);
  const isQuick = useQuick((state) => state.draft !== undefined);
  const isJointing = useJoint((state) => state.draft !== undefined);
  const isLinking = useLinking((state) => state.draft !== undefined);
  const isGrouping = useGrouping((state) => state.draft !== undefined);
  const isSectioning = useSection((state) => state.isOpen);
  const isNoting = useNotes((state) => state.draft !== undefined);
  const isInTheWay =
    isSketching ||
    isPicking ||
    isPlacing ||
    isExtruding ||
    isBlending ||
    isShelling ||
    isLofting ||
    isDrilling ||
    isQuick ||
    isJointing ||
    isLinking ||
    isGrouping ||
    isSectioning;
  return (
    <section
      ref={setElement}
      aria-label="Notes in the view"
      className="pointer-events-none absolute inset-0 overflow-clip"
    >
      {element && !isInTheWay && (notes.length > 0 || isNoting) && (
        <Pins element={element} notes={notes} />
      )}
    </section>
  );
}
