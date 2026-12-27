import { cn } from "cn";
import { useEffect, useState } from "react";
import { Vector3 } from "three";

import { useBlend } from "@/blend/state";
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
import { bringToFront } from "@/state/window";
import { useView } from "@/view/view";

import { editNote, selectNote } from "./mode";
import { type Numbered, useNumbered } from "./open";
import { useNotes } from "./state";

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

interface PinProps {
  pixel: { left: number; top: number };
  isHidden: boolean;
  label: string;
  text?: string;
  /** The one that is selected, or being written. */
  isOn?: boolean;
}

const pinLook = (isOn?: boolean) =>
  cn(
    "absolute flex h-5 min-w-5 -translate-1/2 items-center justify-center rounded-full border-[1.5px] border-bar px-1 text-small font-semibold tabular-nums",
    isOn ? "bg-selected text-on-tip" : "bg-tip text-on-tip",
  );

/** What the note says, beside its pin. */
const Words = ({ text }: { text: string }) => (
  <span className="absolute top-3 left-3 line-clamp-6 w-max max-w-60 rounded-control bg-float px-2 py-1.5 text-small whitespace-pre-line shadow-float wrap-anywhere">
    {text}
  </span>
);

function Pin({ id, pixel, isHidden, label, text = "", isOn }: PinProps & { id: string }) {
  const [isAimed, setAimed] = useState(false);
  const isOpen = isOn || isAimed;
  return (
    <div
      className={cn("absolute", isOpen && "z-10", isHidden && !isOpen && "opacity-45")}
      style={{ left: pixel.left, top: pixel.top }}
    >
      <button
        type="button"
        aria-label={`Note ${label}: ${text}`}
        aria-pressed={isOn}
        className={cn(pinLook(isOn), "pointer-events-auto")}
        onClick={() => {
          selectNote(id);
          // It doesn't unfold them, as the pin would then move away before a second click.
          bringToFront("notes");
        }}
        onDoubleClick={() => editNote(id)}
        onPointerEnter={() => setAimed(true)}
        onPointerLeave={() => setAimed(false)}
        onFocus={() => setAimed(true)}
        onBlur={() => setAimed(false)}
      >
        {label}
      </button>
      {isOpen && <Words text={text} />}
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
  return (
    <>
      {notes.map(({ note, number }) => {
        const place = places.get(note.id);
        const isOn = selected === note.id;
        // Pins would only be in the way of picking a spot, and one that is done has had its use.
        if (!place || draft || (note.done && !isOn)) return null;
        const pixel = pixelOf(place, lens);
        if (!pixel) return null;
        const label = number ? String(number) : "✓";
        const isHidden = hidden.has(note.id);
        return (
          <Pin key={note.id} {...{ id: note.id, pixel, isHidden, label, text: note.text, isOn }} />
        );
      })}
      {spot && (
        <div className="absolute" style={{ left: spot.left, top: spot.top }} aria-hidden="true">
          <span className={pinLook(true)} />
          {draft?.text.trim() && <Words text={draft.text} />}
        </div>
      )}
    </>
  );
}

/** The notes on the parts, over the view. Only the one you point at or select shows what it says. */
export function NotePins() {
  const notes = useNumbered();
  const [element, setElement] = useState<HTMLElement | null>(null);
  useEffect(() => {
    // The wheel zooms the view, also when the mouse is on a pin.
    const passOn = (event: WheelEvent) => {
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
  const isSectioning = useSection((state) => state.isOpen);
  const isNoting = useNotes((state) => state.draft !== undefined);
  const isInTheWay =
    isSketching || isPicking || isPlacing || isExtruding || isBlending || isSectioning;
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
