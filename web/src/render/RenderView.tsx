import { isPanelOpen } from "@/saving/panels";
import { cn } from "cn";
import { useEffect, useLayoutEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { ToolButton } from "@/pieces/ToolButton";
import { useVisibleParts } from "@/section/shown";
import { dragOf, isForTools } from "@/view/mouse";
import { onMouse } from "@/view/useMouse";
import { useAnswer } from "@/window/useCommandState";

import {
  backgroundOf,
  canStop,
  choose,
  closeSnapshot,
  findOut,
  finish,
  goOn,
  isBusy,
  isSameAs,
  openRender,
  savePicture,
  startFromSettings,
  stopRender,
  trace,
  whyNotRender,
} from "./mode";
import { MOST_EXPOSURE, type Render, SAMPLES, useRender } from "./state";
import { showWholePicture, slidePicture, useZoom, zoomPicture } from "./zoom";

const count = (samples: number) => `${samples} ${samples === 1 ? "sample" : "samples"}`;

/** What it is doing, in a few words. */
function saying({ stage, samples, shown }: Render, wanted: number) {
  switch (stage) {
    case "preparing":
      return "Getting ready…";
    case "rendering":
      return `${samples} of ${count(wanted)}`;
    case "denoising":
      return "Removing the grain…";
    case "stopping":
      return "Stopping…";
    case "stopped":
      return `Stopped at ${count(shown ?? samples)}`;
    case "done":
      return `Done, ${count(shown ?? samples)}`;
    default:
      return "The graphics chip gave up.";
  }
}

/** What there is to do with a render. It is in the view, so there is no panel for it. */
export function RenderBar() {
  const render = useRender((state) => state.render);
  const isSettingUp = useRender((state) => state.isSettingUp);
  if (isSettingUp) return <Settings />;
  return (
    render && (
      <>
        <Controls render={render} />
        <ZoomedIn />
      </>
    )
  );
}

const BAR = "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control bg-bar py-1 pr-1 pl-2.5";
const ACTION = "text-text aria-disabled:text-unavailable";

/** How good the picture gets, which can be chosen before Start and at any time after it. */
function Quality() {
  const samples = useRender((state) => state.samples);
  const denoise = useRender((state) => state.denoise);
  return (
    <>
      <label className="flex items-center gap-2">
        Samples
        <select
          className="h-control rounded-control border border-border bg-input px-1.5 text-text"
          value={samples}
          onChange={({ target }) => choose({ samples: Number(target.value) })}
        >
          {SAMPLES.map((each) => (
            <option key={each}>{each}</option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="accent-accent"
          checked={denoise}
          onChange={({ target }) => choose({ denoise: target.checked })}
        />
        Denoise
      </label>
    </>
  );
}

/** What is behind the parts, which can change at any time, also once the picture is done. */
function Background() {
  const background = useRender((state) => state.background);
  return (
    <div className="flex items-center gap-1">
      <label className="flex items-center gap-2">
        Background
        <input
          type="color"
          className="h-6 w-9 cursor-pointer rounded-control border border-border bg-input p-0.5"
          value={backgroundOf(background)}
          onChange={({ target }) => finish({ background: target.value })}
        />
      </label>
      {background !== undefined && (
        <ToolButton
          compact
          icon="undo"
          name="Gray background"
          help="The gray of the 3D view, as at first."
          onClick={() => finish({ background: undefined })}
        />
      )}
    </div>
  );
}

const signed = new Intl.NumberFormat("en", { signDisplay: "exceptZero" });

/** How bright the parts are, which can change at any time too. */
function Exposure() {
  const exposure = useRender((state) => state.exposure);
  const shown = signed.format(exposure);
  return (
    <div className="flex items-center gap-1">
      <Tip
        name="Exposure"
        help="Makes the parts darker or brighter, and leaves the background as it is. Each whole step halves or doubles the light."
        side="bottom"
      >
        <label className="flex items-center gap-2">
          Exposure
          <input
            type="range"
            aria-valuetext={`${shown} stops`}
            className="w-24 accent-accent"
            min={-MOST_EXPOSURE}
            max={MOST_EXPOSURE}
            step={0.25}
            value={exposure}
            onChange={({ target }) => finish({ exposure: Number(target.value) })}
          />
          <span aria-hidden className="w-9 text-right tabular-nums">
            {shown}
          </span>
        </label>
      </Tip>
      {/* It keeps its place, or the slider would move away under the mouse. */}
      <div style={{ visibility: exposure ? undefined : "hidden" }}>
        <ToolButton
          compact
          icon="undo"
          name="Normal exposure"
          help="Back to 0, as at first."
          onClick={() => finish({ exposure: 0 })}
        />
      </div>
    </div>
  );
}

const CloseButton = ({ shortcut }: { shortcut?: string }) => (
  <ToolButton
    compact
    icon="close"
    name="Close snapshot"
    shortcut={shortcut}
    onClick={closeSnapshot}
  />
);

/** Before the start. The view is free, to set up the picture. */
function Settings() {
  const start = useRef<HTMLButtonElement>(null);
  const whyNot = useAnswer(whyNotRender);
  useEffect(() => {
    // The click that opened this still takes the focus from any button, and so does a closing menu.
    const timer = setTimeout(() => start.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);
  // It has the focus, so a card about what it does would cover the view cube.
  const button = (
    <Button ref={start} variant="main" onClick={startFromSettings}>
      Start
    </Button>
  );
  return (
    <div role="toolbar" aria-label="Snapshot" data-starts className={BAR}>
      <Quality />
      <Background />
      <Exposure />
      <div className="flex items-center gap-1">
        {whyNot ? (
          <Tip name="Start" whyNot={whyNot} side="bottom">
            {button}
          </Tip>
        ) : (
          button
        )}
        <CloseButton shortcut="Esc" />
      </div>
    </div>
  );
}

/** How far the picture is zoomed in, and the way back. */
function ZoomedIn() {
  const { scale } = useZoom();
  if (scale === 1) return null;
  return (
    <div className="flex items-center gap-2 rounded-control bg-bar py-1 pr-1 pl-2.5">
      <span data-testid="zoom" className="tabular-nums">
        {scale.toFixed(scale < 10 ? 1 : 0)}×
      </span>
      <Tip name="Whole picture" shortcut="Home" side="bottom">
        <Button className="text-link" onClick={showWholePicture}>
          Whole picture
        </Button>
      </Tip>
    </div>
  );
}

function Controls({ render }: { render: Render }) {
  const wanted = useRender((state) => state.samples);
  const now = useVisibleParts();
  const isOld = !isSameAs(render.parts, now);
  const isAgain = isOld || render.stage === "failed";
  return (
    <div role="toolbar" aria-label="Snapshot" className={BAR}>
      <output className="min-w-36 tabular-nums">{saying(render, wanted)}</output>
      <Quality />
      <Background />
      <Exposure />
      <div className="flex items-center">
        {isAgain ? (
          <Tip
            name="Take again"
            help={isOld ? "The parts have changed since this picture was started." : undefined}
            side="bottom"
          >
            <Button className="text-link" onClick={openRender}>
              Take again
            </Button>
          </Tip>
        ) : canStop(render) ? (
          <Tip name="Stop" shortcut="Esc" help="Keeps the picture so far." side="bottom">
            <Button className={ACTION} onClick={stopRender}>
              Stop
            </Button>
          </Tip>
        ) : (
          !isBusy(render) &&
          (render.shown ?? 0) < wanted && (
            <Button className={ACTION} onClick={goOn}>
              Go on
            </Button>
          )
        )}
        <Tip
          name="Save picture…"
          whyNot={render.shown === undefined ? "There's no picture yet." : undefined}
          side="bottom"
        >
          <Button className={ACTION} onClick={savePicture}>
            <Icon name="save" />
            Save picture…
          </Button>
        </Tip>
        <CloseButton />
      </div>
    </div>
  );
}

/**
 * The picture, over the 3D view that it was made of. It takes the mouse, as the view is locked.
 * While the edge of a camera's picture shows, it is only what is inside that, and nothing is around.
 * The drags and the wheel that slide and zoom the view do that with the picture, and a plain drag too.
 */
function Picture({ render }: { render: Render }) {
  const view = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const { scale, place } = useZoom();
  const { picture, shown } = render;
  useEffect(() => {
    if (!view.current) return undefined;
    box.current?.replaceChildren(picture);
    const { width, height } = view.current.getBoundingClientRect();
    const pixels = window.devicePixelRatio;
    return trace({
      width: Math.max(Math.round(width * pixels), 1),
      height: Math.max(Math.round(height * pixels), 1),
    });
  }, [picture]);
  useEffect(() => {
    const element = view.current;
    if (!element) return undefined;
    return onMouse(element, {
      isWanted: (event) => isForTools(event) || dragOf(event) === "slide",
      onMove: (dx, dy) => {
        const half = element.clientHeight / 2;
        slidePicture(-dx / half, dy / half);
      },
      onZoom: zoomPicture,
    });
  }, []);
  // Larger pixels are shown as they are. Smaller ones have to be mixed, or thin lines would break.
  useLayoutEffect(() => {
    if (!box.current) return;
    const height = box.current.getBoundingClientRect().height * window.devicePixelRatio;
    box.current.style.imageRendering = scale > 1 && height > picture.height ? "pixelated" : "";
  });
  return (
    <div
      ref={view}
      data-testid="render"
      className={cn(
        "absolute inset-0 touch-none overflow-clip",
        shown !== undefined && "bg-view",
        scale > 1 && "cursor-grab active:cursor-grabbing",
      )}
    >
      <div
        ref={box}
        data-testid="render-picture"
        className={cn("absolute top-1/2 left-1/2", shown === undefined && "invisible")}
        style={place}
      />
    </div>
  );
}

export function RenderView() {
  const render = useRender((state) => state.render);
  useEffect(() => void findOut(), []);
  // A tool can also be opened from the list. It needs the view.
  const isInWay = useAnswer(() => isPanelOpen());
  useEffect(() => {
    if (isInWay) closeSnapshot();
  }, [isInWay]);
  if (!render) return null;
  return <Picture render={render} />;
}
