import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { commandOf, runCommand } from "@/commands/commands";
import type { EcadDocument, EcadFile, Part } from "@/format";
import { areHidden } from "@/hiding/mode";
import { isSame } from "@/isSame";
import { usePickAgain } from "@/model/again";
import { type Picked, select, useSelection } from "@/model/selection";
import { useMove } from "@/move/state";
import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { usePanelBounds, WIDTH } from "@/pieces/ToolPanel";
import { useRender } from "@/render/state";
import { useServer } from "@/server/store";
import { PanelAction } from "@/sketch/selected/PanelAction";
import { useSketch } from "@/sketch/state";
import { useCurrentDocument } from "@/state/file";
import { useAnswer, useCommandState } from "@/window/useCommandState";

import { chosenParts, onParts, titleOf } from "./chosen";
import { MaterialField } from "./MaterialField";
import { placeNow } from "./placing";

const HIDE = commandOf("hidePart");
/** What it needs with one line for each of the two things in it, in pixels. */
const HEIGHT = 140;
/** How far the mouse has to go for a click to be meant for the panel, in pixels. */
const AWAY = 8;

/** Whether something else has the view or the mouse, which the panel would be in the way of. */
function useIsBusy() {
  const isTool = usePanelBounds(({ bounds }) => bounds !== undefined);
  const isSketching = useSketch(({ isPicking, open }) => isPicking || open !== undefined);
  const isMoving = useMove(({ isOn }) => isOn);
  const isPickingAgain = usePickAgain(({ where }) => where !== "");
  const isRendering = useRender(({ render }) => render !== undefined);
  return isTool || isSketching || isMoving || isPickingAgain || isRendering;
}

/**
 * Lets the mouse through to the view while it is still where it was last pressed. The panel can open
 * right under it, and the second click of a double click is for the part.
 */
function useLetThrough() {
  const [isStill, setStill] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    let pressed: { x: number; y: number } | undefined;
    const listeners = new AbortController();
    const options = { signal: listeners.signal, capture: true };
    const onPress = ({ clientX: x, clientY: y, target, pointerType }: PointerEvent) => {
      if (target instanceof Node && panel.current?.contains(target)) return;
      // A finger doesn't move before its next tap, which can be for the panel.
      pressed = pointerType === "touch" ? undefined : { x, y };
      setStill(pressed !== undefined);
    };
    const onMove = ({ clientX, clientY }: PointerEvent) => {
      if (!pressed || Math.hypot(clientX - pressed.x, clientY - pressed.y) <= AWAY) return;
      pressed = undefined;
      setStill(false);
    };
    window.addEventListener("pointerdown", onPress, options);
    window.addEventListener("pointermove", onMove, options);
    return () => listeners.abort();
  }, []);
  return { panel, isStill };
}

/** What is selected on parts, with their material. It is there while no tool is in use. */
export function PartsPanel() {
  const file = useServer((state) => state.file);
  const document = useCurrentDocument();
  const selected = useSelection((state) => state.selected);
  const isBusy = useIsBusy();
  // From before it opens, as it opens because of a click.
  const { panel, isStill } = useLetThrough();
  if (!file || !document || isBusy) return null;
  const things = onParts(document, selected);
  const parts = chosenParts(document, selected);
  if (!parts.length) return null;
  return <Placed {...{ file, document, things, parts, panel, isStill }} />;
}

function Placed(props: {
  file: EcadFile;
  document: EcadDocument;
  things: Picked[];
  parts: Part[];
  panel: React.RefObject<HTMLElement | null>;
  isStill: boolean;
}) {
  const { file, document, things, parts, panel, isStill } = props;
  const [place, setPlace] = useState<ReturnType<typeof placeNow>>();
  // Before it is drawn, so that it never jumps.
  useLayoutEffect(() => {
    const again = () =>
      setPlace((before) => {
        const now = placeNow(HEIGHT);
        return isSame(before, now) ? before : now;
      });
    again();
    const size = new ResizeObserver(again);
    const view = window.document.querySelector("main");
    if (view) size.observe(view);
    // News comes and goes.
    for (const clear of view?.querySelectorAll("[data-keep-clear]") ?? []) size.observe(clear);
    window.addEventListener("resize", again);
    return () => {
      size.disconnect();
      window.removeEventListener("resize", again);
    };
  }, []);
  const { whyNot } = useCommandState(HIDE);
  const isHidden = useAnswer(() => areHidden());
  if (!place) return null;
  return (
    <section
      ref={panel}
      aria-label="Selected parts"
      className="fixed z-20 flex flex-col overflow-hidden rounded-float bg-float shadow-float"
      style={{
        width: WIDTH,
        left: place.x,
        top: place.y,
        pointerEvents: isStill ? "none" : undefined,
      }}
    >
      <header className="flex h-tool shrink-0 items-center bg-input pl-3 font-semibold">
        <span className="mr-auto truncate">{titleOf(things, parts)}</span>
        <Tip name="Deselect" shortcut="Esc">
          <button
            type="button"
            aria-label="Deselect"
            className="flex h-full w-10 items-center justify-center text-muted hover:bg-raised hover:text-text"
            onClick={() => select(null)}
          >
            <Icon name="close" />
          </button>
        </Tip>
      </header>
      <div className="flex flex-col gap-2 px-1.5 py-2">
        <div className="px-1.5">
          <MaterialField {...{ file, document, parts }} />
        </div>
        <PanelAction
          icon={isHidden ? "shown" : "hidden"}
          name={isHidden ? "Show" : "Hide"}
          shortcut={HIDE.keys?.[0]}
          whyNot={whyNot}
          onClick={() => runCommand(HIDE)}
        />
      </div>
    </section>
  );
}
