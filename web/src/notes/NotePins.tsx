import { cn } from "cn";
import { useEffect, useRef, useState } from "react";
import { Vector3 } from "three";

import { useExtrude } from "@/extrude/state";
import { isSame as isSameData } from "@/isSame";
import { usePickAgain } from "@/model/pickAgain";
import { usePlane } from "@/plane/state";
import { cutNow, useVisibleParts, type VisiblePart } from "@/section/shown";
import { useSection } from "@/section/state";
import type { NotePlace, Place } from "@/server/messages";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { lensOf } from "@/view/lens";
import { canSee, type Lens } from "@/view/pick";
import { useView } from "@/view/view";

import { closeNote, leaveNote, moveNote, selectNote, typeAtPin } from "./mode";
import { OpenNote, type Spot, TypedNote, Words } from "./NoteCard";
import { type Numbered, useNumbered } from "./open";
import { isInside } from "./placeCard";
import { type Draft, useNotes } from "./state";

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

/** Long enough to get from a pin to its words, in milliseconds. */
const LINGER = 200;

interface PinProps extends Spot, Numbered {
  isHidden: boolean;
  /** Whether it is open, and lit up in the list. */
  isOn: boolean;
  /** What is being typed for it, right here. */
  draft?: Draft;
}

function Pin({ note, number, pixel, view, isHidden, isOn, draft }: PinProps) {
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

  // One past the edge of the view takes its note along, but never while that is being typed.
  const isSeen = isInside(pixel, view);
  const isFront = isOn || isAimed || isTyping;
  const spot = { pixel, view };
  return (
    <div
      role="presentation"
      className={cn("absolute", isFront && "z-10", isHidden && !isFront && "opacity-45")}
      style={pixel}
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
      onKeyDown={({ key }) => {
        if (key !== "Escape" && key !== "Enter") return;
        byKey();
        if (key === "Escape" && !isTyping) setAimed(false);
      }}
    >
      <button
        ref={pin}
        type="button"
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
        isSeen && <OpenNote note={note} label={label} {...spot} />
      ) : (
        isAimed && <Words id={id} text={text} {...spot} />
      )}
    </div>
  );
}

function Pins({ element, notes }: { element: HTMLElement; notes: Numbered[] }) {
  // The view moving is what moves them.
  useView();
  const found = useServer((state) => state.solids?.notes);
  const hidden = useHidden(element, useVisibleParts(), found);
  const places = new Map(found?.map(({ id, at }) => [id, at] as const));
  const draft = useNotes((state) => state.draft);
  const selected = useNotes((state) => state.selected);
  const placed = useNotes((state) => state.placed);
  if (placed) places.set(placed.id, placed.at);
  const lens = lensOf(element);
  const at =
    draft?.at ??
    (draft?.id && isSameData(draft.spot, draft.before?.spot) ? places.get(draft.id) : undefined);
  const spot = at && pixelOf(at, lens);
  const isAtPin = draft?.isAtPin;
  // Without a pin to type beside, the panel goes on with it. It also says if the spot is gone.
  const isPinGone = isAtPin && !spot;
  useEffect(() => {
    if (isPinGone && draft?.id) moveNote(draft.id);
  }, [isPinGone, draft?.id]);
  const view = { width: lens.width, height: lens.height };
  return (
    <>
      {notes.map(({ note, number }) => {
        const place = places.get(note.id);
        const isOn = selected === note.id;
        // Pins would only be in the way of picking a spot, and one that is done has had its use.
        if (!place || (draft && !isAtPin) || (note.done && !isOn)) return null;
        const pixel = pixelOf(place, lens);
        if (!pixel) return null;
        const typed = draft?.id === note.id ? draft : undefined;
        const isHidden = hidden.has(note.id);
        return (
          <Pin key={note.id} {...{ note, number, pixel, view, isHidden, isOn, draft: typed }} />
        );
      })}
      {spot && !isAtPin && (
        <div className="absolute" style={spot} aria-hidden="true">
          <span className={pinLook(true)} />
          {draft?.text.trim() && <Words text={draft.text} pixel={spot} view={view} />}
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
  const isSectioning = useSection((state) => state.isOpen);
  const isNoting = useNotes((state) => state.draft !== undefined);
  const isInTheWay = isSketching || isPicking || isPlacing || isExtruding || isSectioning;
  return (
    <section
      ref={setElement}
      aria-label="Notes in the view"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {element && !isInTheWay && (notes.length > 0 || isNoting) && (
        <Pins element={element} notes={notes} />
      )}
    </section>
  );
}
