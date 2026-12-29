import { cn } from "cn";
import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { create } from "zustand";

import { say, useWindow } from "@/state/window";

import { Icon } from "./Icon";
import { afterEnter, onEnterTried } from "./refusal";
import { Said } from "./Said";
import { Tip } from "./Tip";

interface Props {
  title: string;
  /** Why OK can't be used yet, or nothing when it can. */
  whyNotOk?: string;
  onOk: () => void;
  onCancel: () => void;
  /** Leaves the keyboard with the view, instead of going to the first field. */
  keepsFocus?: boolean;
  /** Starts lower, clear of a panel that is already there. */
  isSecond?: boolean;
  /** Scrolls what doesn't fit in the window, for a panel that can get long. */
  scrolls?: boolean;
  children: ReactNode;
}

const WIDTH = 252;
const startingPlace = (isSecond?: boolean) => ({
  x: window.innerWidth - 640,
  y: isSecond ? 388 : 188,
});

export interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
/** Where the first panel is in the window, for what has to stay clear of it. */
export const usePanelBounds = create<{ bounds?: Bounds }>(() => ({}));
function measure(element: HTMLElement | null) {
  if (!element) return;
  const { left, right, top, bottom } = element.getBoundingClientRect();
  usePanelBounds.setState({ bounds: { left, right, top, bottom } });
}

/** Whether a panel already shows what is wrong, where it isn't scrolled away or below the window. */
function showsProblem(content: HTMLElement) {
  const box = content.getBoundingClientRect();
  return [...content.querySelectorAll("p.text-error-text")].some((each) => {
    const { top, bottom } = each.getBoundingClientRect();
    return top >= box.top && bottom <= Math.min(box.bottom, window.innerHeight);
  });
}

/** The floating panel for the current tool. Drag it by its title bar, or double-click that to put it back. */
export function ToolPanel(props: Props) {
  const { title, whyNotOk, onOk, onCancel, keepsFocus, isSecond, scrolls, children } = props;
  const [place, setPlace] = useState(() => startingPlace(isSecond));
  const grip = useRef({ x: 0, y: 0 });
  const form = useRef<HTMLFormElement>(null);
  const content = useRef<HTMLDivElement>(null);
  /** Why Enter did nothing, until that changes. */
  const [refusal, setRefusal] = useState<string>();
  if (refusal && refusal !== whyNotOk) setRefusal(undefined);
  useEffect(
    () =>
      onEnterTried(() => {
        // If it is about another panel, it is gone again before it is drawn.
        const { notice } = useWindow.getState();
        if (content.current && !showsProblem(content.current)) setRefusal(notice);
      }),
    [],
  );
  useEffect(() => {
    if (keepsFocus) return;
    const inputs = [...(form.current?.querySelectorAll("input") ?? [])];
    // Something to type in comes first, as choices already have one that is picked.
    const first = inputs.find(({ type }) => type !== "radio") ?? inputs[0];
    first?.focus();
    first?.select();
  }, [keepsFocus]);

  const isFirst = !isSecond;
  // After every drag of it.
  useEffect(() => {
    if (isFirst) measure(form.current);
  });
  useEffect(() => {
    const element = form.current;
    if (!isFirst || !element) return undefined;
    const again = () => measure(element);
    const size = new ResizeObserver(again);
    size.observe(element);
    window.addEventListener("resize", again);
    return () => {
      size.disconnect();
      window.removeEventListener("resize", again);
      usePanelBounds.setState({ bounds: undefined });
    };
  }, [isFirst]);

  function grab(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || event.target !== event.currentTarget) return;
    const box = event.currentTarget.getBoundingClientRect();
    grip.current = { x: event.clientX - box.left, y: event.clientY - box.top };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function drag(event: PointerEvent<HTMLElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    // Stopping at the window's edge here means dragging back takes effect at once.
    setPlace({
      x: Math.max(6, Math.min(event.clientX - grip.current.x, window.innerWidth - WIDTH - 6)),
      y: Math.max(6, Math.min(event.clientY - grip.current.y, window.innerHeight - 42)),
    });
  }

  return (
    <form
      ref={form}
      aria-label={title}
      // The tools say what is wrong. The browser would silently hold back a slider between two steps.
      noValidate
      className="fixed z-20 rounded-float bg-float shadow-float"
      style={{
        width: WIDTH,
        left: `clamp(6px, ${place.x}px, 100vw - ${WIDTH + 6}px)`,
        top: `clamp(6px, ${place.y}px, 100vh - 42px)`,
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!whyNotOk) {
          onOk();
          return;
        }
        say(whyNotOk);
        afterEnter();
      }}
    >
      <header
        className="flex h-tool cursor-grab touch-none items-center overflow-hidden rounded-t-float bg-input pl-3 font-semibold active:cursor-grabbing"
        onPointerDown={grab}
        onPointerMove={drag}
        onDoubleClick={() => setPlace(startingPlace(isSecond))}
      >
        {title}
        <Tip name="OK" shortcut="Enter" whyNot={whyNotOk}>
          <button
            type="submit"
            aria-label="OK"
            className="ml-auto flex h-full w-10 items-center justify-center bg-ok text-on-accent hover:brightness-110 aria-disabled:bg-raised aria-disabled:text-unavailable"
          >
            <Icon name="check" />
          </button>
        </Tip>
        <Tip name="Cancel">
          <button
            type="button"
            aria-label="Cancel"
            className="flex h-full w-10 items-center justify-center text-error-text hover:bg-error hover:text-on-accent"
            onClick={onCancel}
          >
            <Icon name="close" />
          </button>
        </Tip>
      </header>
      <div
        ref={content}
        className={cn(scrolls && "overflow-x-hidden overflow-y-auto [scrollbar-width:thin]")}
        // Below the title bar, but never too low to use when the panel is near the bottom.
        style={scrolls ? { maxHeight: `max(160px, 100vh - ${place.y + 48}px)` } : undefined}
      >
        {/* As wide as the panel, also beside a scrollbar. That goes over the padding, so nothing moves. */}
        <div className="flex flex-col gap-2.5 p-3" style={{ width: WIDTH }}>
          {refusal && (
            // It stays at the top, as the rest may be scrolled, or below the window.
            <p className="sticky top-0 z-10 -mx-3 -mt-3 bg-float px-3 pt-3 pb-1 text-small wrap-anywhere text-error-text">
              <Said text={refusal} />
            </p>
          )}
          {children}
        </div>
      </div>
    </form>
  );
}
