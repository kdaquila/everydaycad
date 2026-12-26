import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { say } from "@/state/window";

import { Icon } from "./Icon";
import { Tip } from "./Tip";

interface Props {
  title: string;
  /** Why OK can't be used yet, or nothing when it can. */
  whyNotOk?: string;
  onOk: () => void;
  onCancel: () => void;
  children: ReactNode;
}

const WIDTH = 252;
const startingPlace = () => ({ x: window.innerWidth - 640, y: 188 });

/** The floating panel for the current tool. Drag it by its title bar, or double-click that to put it back. */
export function ToolPanel({ title, whyNotOk, onOk, onCancel, children }: Props) {
  const [place, setPlace] = useState(startingPlace);
  const grip = useRef({ x: 0, y: 0 });
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector("input")?.focus(), []);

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
      className="fixed z-20 rounded-float bg-float shadow-float"
      style={{
        width: WIDTH,
        left: `clamp(6px, ${place.x}px, 100vw - ${WIDTH + 6}px)`,
        top: `clamp(6px, ${place.y}px, 100vh - 42px)`,
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (whyNotOk) say(whyNotOk);
        else onOk();
      }}
    >
      <header
        className="flex h-tool cursor-grab touch-none items-center overflow-hidden rounded-t-float bg-input pl-3 font-semibold active:cursor-grabbing"
        onPointerDown={grab}
        onPointerMove={drag}
        onDoubleClick={() => setPlace(startingPlace)}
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
      <div className="flex flex-col gap-2.5 px-3 py-3">{children}</div>
    </form>
  );
}
