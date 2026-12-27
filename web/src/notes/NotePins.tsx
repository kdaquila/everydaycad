import { cn } from "cn";
import { useState } from "react";
import { Vector3 } from "three";

import { useShownParts } from "@/model/open";
import type { Place } from "@/server/messages";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { lensOf } from "@/view/lens";
import { canSee, type Lens } from "@/view/pick";
import { useView } from "@/view/view";

import { editNote, selectNote } from "./mode";
import { type Numbered, useNumbered } from "./open";
import { useNotes } from "./state";

/** Where a place is in the view, in pixels, and whether something is in front of it. */
function pixelOf(at: Place, lens: Lens, solids: Solid[]) {
  const place = new Vector3(...at);
  const { x, y, z } = place.clone().project(lens.camera);
  if (z > 1) return undefined; // Behind the camera.
  return {
    left: ((x + 1) / 2) * lens.width,
    top: ((1 - y) / 2) * lens.height,
    isHidden: !canSee(solids, lens, place),
  };
}

interface PinProps {
  pixel: { left: number; top: number; isHidden: boolean };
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

function Pin({ id, pixel, label, text = "", isOn }: PinProps & { id: string }) {
  const [isAimed, setAimed] = useState(false);
  const isOpen = isOn || isAimed;
  return (
    <div
      className={cn("absolute", isOpen && "z-10", pixel.isHidden && !isOpen && "opacity-45")}
      style={{ left: pixel.left, top: pixel.top }}
    >
      <button
        type="button"
        aria-label={`Note ${label}: ${text}`}
        aria-pressed={isOn}
        className={cn(pinLook(isOn), "pointer-events-auto")}
        onClick={() => selectNote(id)}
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
  const solids = useShownParts().map(({ solid }) => solid);
  const places = new Map(
    useServer((state) => state.solids?.notes)?.map(({ id, at }) => [id, at] as const),
  );
  const draft = useNotes((state) => state.draft);
  const selected = useNotes((state) => state.selected);
  const lens = lensOf(element);
  const at = draft?.at ?? (draft?.spot && draft.id ? places.get(draft.id) : undefined);
  const spot = at && pixelOf(at, lens, solids);
  return (
    <>
      {notes.map(({ note, number }) => {
        const place = places.get(note.id);
        const isOn = selected === note.id;
        // Pins would only be in the way of picking a spot, and one that is done has had its use.
        if (!place || draft || (note.done && !isOn)) return null;
        const pixel = pixelOf(place, lens, solids);
        if (!pixel) return null;
        const label = number ? String(number) : "✓";
        return <Pin key={note.id} {...{ id: note.id, pixel, label, text: note.text, isOn }} />;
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
  const isSketching = useSketch((state) => state.open !== undefined);
  const isNoting = useNotes((state) => state.draft !== undefined);
  return (
    <section
      ref={setElement}
      aria-label="Notes in the view"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {element && !isSketching && (notes.length > 0 || isNoting) && (
        <Pins element={element} notes={notes} />
      )}
    </section>
  );
}
