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
  choose,
  closeRender,
  findOut,
  goOn,
  isBusy,
  isSameAs,
  openRender,
  savePicture,
  stopRender,
  trace,
} from "./mode";
import { type Render, SAMPLES, useRender } from "./state";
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
  return (
    render && (
      <>
        <Controls render={render} />
        <ZoomedIn />
      </>
    )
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
  const denoise = useRender((state) => state.denoise);
  const now = useVisibleParts();
  const isOld = !isSameAs(render.parts, now);
  const isAgain = isOld || render.stage === "failed";
  return (
    <div
      role="toolbar"
      aria-label="Render"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control bg-bar py-1 pr-1 pl-2.5"
    >
      <output className="min-w-36 tabular-nums">{saying(render, wanted)}</output>
      <label className="flex items-center gap-2">
        Samples
        <select
          className="h-control rounded-control border border-border bg-input px-1.5 text-text"
          value={wanted}
          onChange={({ target }) => choose({ samples: Number(target.value) })}
        >
          {SAMPLES.map((samples) => (
            <option key={samples}>{samples}</option>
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
      <div className="flex items-center">
        {isAgain ? (
          <Tip
            name="Render again"
            help={isOld ? "The parts have changed since this picture was started." : undefined}
            side="bottom"
          >
            <Button className="text-link" onClick={openRender}>
              Render again
            </Button>
          </Tip>
        ) : render.stage === "stopping" ? undefined : isBusy(render) ? (
          <Tip name="Stop" shortcut="Esc" help="Keeps the best picture so far." side="bottom">
            <Button onClick={stopRender}>Stop</Button>
          </Tip>
        ) : (
          (render.shown ?? 0) < wanted && <Button onClick={goOn}>Go on</Button>
        )}
        <Tip
          name="Save PNG"
          whyNot={render.shown === undefined ? "There's no picture yet." : undefined}
          side="bottom"
        >
          <Button className="aria-disabled:text-unavailable" onClick={savePicture}>
            <Icon name="save" />
            Save PNG
          </Button>
        </Tip>
        <ToolButton compact icon="close" name="Close render" onClick={closeRender} />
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
        "absolute inset-0 touch-none overflow-hidden",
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
    if (isInWay) closeRender();
  }, [isInWay]);
  if (!render) return null;
  return <Picture render={render} />;
}
