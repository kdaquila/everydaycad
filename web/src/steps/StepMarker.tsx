import { cn } from "cn";
import {
  type PointerEvent as Press,
  type KeyboardEvent as KeyPress,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { EcadDocument } from "@/format";
import { getReady } from "@/hiding/keepUp";
import { putMarker, whyNotMark } from "@/hiding/marker";
import { say } from "@/state/window";

import type { Item } from "./rows";

/*
 * The marker between two steps. Everything after it is left out of the view, see `hiding/marker.ts`. Its
 * place is the number of steps before it, in the order of the document and over all parts. So it also
 * says where a new step could go.
 */

/** Where the marker is in the list, which can have some steps left out or folded away. */
export function placeIn(
  document: EcadDocument,
  items: Item[],
  folded: ReadonlySet<string>,
  count: number,
) {
  const later = new Set(document.steps.slice(count).map(({ id }) => id));
  for (const [index, item] of items.entries()) {
    if (item.kind !== "group") {
      if (later.has(item.id)) return { index };
      continue;
    }
    const shown = item.steps.findIndex(({ id }) => later.has(id));
    if (shown < 0) continue;
    if (!shown) return { index };
    // It can't be inside something that is folded, so it is right after that.
    return folded.has(item.key)
      ? { index: index + 1, within: item.key, shown }
      : { inside: item.steps[shown]!.id };
  }
  return { index: items.length };
}

/** What a row takes up: the number of steps before it, and with it. */
interface Slot {
  start: number;
  end: number;
  isHeading?: boolean;
}

/** The places that the marker can have in the list, one before each row and one at the end. */
function slotsIn(document: EcadDocument, items: Item[], folded: ReadonlySet<string>) {
  const places = new Map(document.steps.map(({ id }, place) => [id, place]));
  const of = (id: string) => places.get(id) ?? 0;
  const rows = items.flatMap((item): Slot[] => {
    if (item.kind !== "group") return [{ start: of(item.id), end: of(item.id) + 1 }];
    const [start, end] = [of(item.steps[0]!.id), of(item.steps.at(-1)!.id) + 1];
    if (folded.has(item.key)) return [{ start, end }];
    return [
      { start, end: start, isHeading: true },
      ...item.steps.map(({ id }) => ({ start: of(id), end: of(id) + 1 })),
    ];
  });
  // With a filter, it goes right after the step that it is put behind.
  const slots: number[] = [];
  for (const [index, { start }] of rows.entries()) {
    const before = rows[index - 1];
    // Right after the name of a group is the same place as right before it.
    slots.push((before?.isHeading ? slots.at(-1) : before?.end) ?? start);
  }
  return [...slots, places.size];
}

const EDGE = 28; // pixels from the edge of the list, where it starts to scroll
const SPEED = 0.35; // of how far it is past that, for each frame
const FASTEST = 24; // pixels for each frame

interface Around {
  document: EcadDocument;
  items: Item[];
  folded: ReadonlySet<string>;
  scroller: RefObject<HTMLDivElement | null>;
  /** How many steps are before it. */
  count: number;
  /** Whether the list is scrolled to its end, and stays there. */
  isAtEnd: RefObject<boolean>;
}

/** Moves the marker with the mouse and the keyboard. It is drawn somewhere else each time, so this isn't in it. */
export function useDrag(around: Around) {
  const { count, scroller } = around;
  const handle = useRef<HTMLDivElement>(null);
  const now = useRef(around);
  useLayoutEffect(() => {
    now.current = around;
  });
  const [isDragging, setDragging] = useState(false);
  // The ring around it is for the keys. After the mouse, it would only hide the shape.
  const [isByMouse, setByMouse] = useState(false);
  const stop = useRef<() => void>(undefined);
  useEffect(
    () => () => {
      stop.current?.();
      getReady(false);
    },
    [],
  );

  const goTo = (place: number) => putMarker(now.current.document.steps[place]?.id);

  // In a group, it is another element for React, which doesn't have the keyboard.
  const hasKeyboard = useRef(false);
  useLayoutEffect(() => {
    // With nothing in the list there is no marker, and a later one doesn't take the keyboard.
    if (!handle.current) hasKeyboard.current = false;
    if (!hasKeyboard.current || !handle.current) return;
    if (document.activeElement !== handle.current) handle.current.focus({ preventScroll: true });
  });
  const wasMoved = useRef(false);
  useLayoutEffect(() => {
    if (!wasMoved.current) return;
    wasMoved.current = false;
    now.current.isAtEnd.current = false;
    handle.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  const onPointerDown = (event: Press) => {
    if (event.button !== 0) return;
    const problem = whyNotMark();
    if (problem) {
      say(problem);
      return;
    }
    stop.current?.();
    // Or it would select text, and the focus would go by itself.
    event.preventDefault();
    setByMouse(true);
    handle.current?.focus({ preventScroll: true });
    const { pointerId } = event;
    const [before, home] = [now.current.count, now.current.document.id];
    const at = { x: event.clientX, y: event.clientY };
    let hasMoved = false;
    let frame = 0;
    /** To the gap that is nearest to the mouse. */
    const follow = () => {
      const { items, folded, document: open } = now.current;
      const rows = [...(scroller.current?.querySelectorAll("[data-whole]") ?? [])];
      const slots = slotsIn(open, items, folded);
      if (rows.length !== slots.length - 1) return;
      const index = rows.findIndex((row) => {
        const { left, right } = row.getBoundingClientRect();
        return at.x < (left + right) / 2;
      });
      goTo(slots[index < 0 ? slots.length - 1 : index]!);
    };
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      const box = scroller.current;
      if (!box || !hasMoved) return;
      const { left, right } = box.getBoundingClientRect();
      const past = at.x < left + EDGE ? at.x - left - EDGE : Math.max(0, at.x - right + EDGE);
      if (!past) return;
      const by = Math.sign(past) * Math.min(FASTEST, Math.max(1, Math.abs(past) * SPEED));
      const was = box.scrollLeft;
      box.scrollLeft += by;
      if (box.scrollLeft === was) return;
      now.current.isAtEnd.current = false;
      follow();
    };
    const move = (moved: PointerEvent) => {
      if (moved.pointerId !== pointerId) return;
      if (now.current.document.id !== home || whyNotMark()) {
        end();
        return;
      }
      hasMoved ||= Math.hypot(moved.clientX - at.x, moved.clientY - at.y) > 2;
      if (!hasMoved) return;
      at.x = moved.clientX;
      at.y = moved.clientY;
      follow();
    };
    const end = () => {
      cancelAnimationFrame(frame);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", letGo);
      removeEventListener("pointercancel", giveUp);
      removeEventListener("blur", end);
      removeEventListener("keydown", press, true);
      stop.current = undefined;
      setDragging(false);
    };
    const letGo = (up: PointerEvent) => {
      if (up.pointerId === pointerId) end();
    };
    const giveUp = () => {
      end();
      if (now.current.document.id === home) goTo(before);
    };
    const press = (key: KeyboardEvent) => {
      // Any other key would do something in the middle of this.
      key.preventDefault();
      key.stopPropagation();
      if (key.key === "Escape") giveUp();
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", letGo);
    addEventListener("pointercancel", giveUp);
    addEventListener("blur", end);
    addEventListener("keydown", press, true);
    frame = requestAnimationFrame(scroll);
    stop.current = end;
    setDragging(true);
  };

  const onKeyDown = (event: KeyPress) => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const { document: open, items, folded } = now.current;
    const slots = slotsIn(open, items, folded);
    const next = {
      ArrowLeft: () => slots.findLast((place) => place < count),
      ArrowUp: () => slots.findLast((place) => place < count),
      ArrowRight: () => slots.find((place) => place > count),
      ArrowDown: () => slots.find((place) => place > count),
      Home: () => slots[0],
      End: () => slots.at(-1),
    }[event.key];
    if (!next) return;
    event.preventDefault();
    setByMouse(false);
    const problem = whyNotMark();
    const place = next();
    if (problem) say(problem);
    else if (place !== undefined && place !== count) {
      wasMoved.current = true;
      goTo(place);
    }
  };

  return {
    handle,
    isDragging,
    isByMouse,
    onPointerDown,
    onKeyDown,
    onFocus: () => {
      hasKeyboard.current = true;
      getReady(true);
    },
    onBlur: () => {
      // One that is drawn somewhere else now is gone from the page, and that isn't someone leaving it.
      if (!handle.current?.isConnected) return;
      hasKeyboard.current = false;
      getReady(false);
      // It still has the focus if only the window has lost it.
      if (document.activeElement !== handle.current) setByMouse(false);
    },
  };
}

/** A thin line with a triangle at each end, both pointing to the middle. A handle there looks like a scroll bar. */
const SHAPE = `polygon(${[
  "0 0, 100% 0",
  "calc(50% + 1px) 10px, calc(50% + 1px) calc(100% - 10px)",
  "100% 100%, 0 100%",
  "calc(50% - 1px) calc(100% - 10px), calc(50% - 1px) 10px",
].join(", ")})`;

export function StepMarker({
  document,
  count,
  handle,
  isDragging,
  isByMouse,
  ...does
}: { document: EcadDocument; count: number } & ReturnType<typeof useDrag>) {
  const { length } = document.steps;
  const last = document.steps[count - 1]?.name;
  const isOut = count < length;
  return (
    <div
      ref={handle}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- An input can't be between two steps.
      role="slider"
      tabIndex={0}
      aria-label="Steps that show"
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={length}
      aria-valuenow={count}
      aria-valuetext={
        isOut
          ? `${last === undefined ? "Before all steps" : `After ${last}`}, ${count} of ${length} steps`
          : "At the end, all steps"
      }
      title={
        isDragging
          ? undefined
          : "Drag this to see the document as it was there. Steps after it are left out of the view, and stay in the file."
      }
      className={cn(
        // As high as what is in a tile that also names its part. The tiles themselves fill a high panel.
        "group/marker relative z-10 -mx-1.5 scroll-mx-28 flex h-21 max-h-full w-4 shrink-0 cursor-ew-resize touch-none justify-center self-start rounded-control",
        isByMouse ? "outline-none" : "focus-visible:outline-link focus-visible:outline-offset-0",
      )}
      onPointerEnter={() => getReady(true)}
      onPointerLeave={() => {
        if (!isDragging) getReady(false);
      }}
      {...does}
    >
      <span
        className={cn(
          "w-3 group-hover/marker:bg-link",
          isOut || isDragging ? "bg-link" : "bg-muted",
          !isByMouse && "group-focus-visible/marker:bg-link",
        )}
        style={{ clipPath: SHAPE }}
      />
    </div>
  );
}
