import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { useView, type View } from "@/view/view";

import type { Size } from "./size";
import { useRender, WHOLE, type Zoom } from "./state";

/* How the picture of a render is looked at. It changes neither the 3D view nor what is saved. */

/** At most, so few rows of pixels are as high as the view. Single ones are clear to see then. */
const FEWEST_ROWS = 48;

const between = (least: number, value: number, most: number) =>
  Math.min(Math.max(value, least), most);

/** The place in the picture for the middle of the view, so that nothing empty shows needlessly. */
const inside = (middle: number, length: number) =>
  // `length` is how many times as long as the view the picture is.
  length <= 1 ? 0.5 : between(0.5 / length, middle, 1 - 0.5 / length);

type Seen = Pick<View, "frame" | "aspect" | "pose">;

/** The whole picture in the view: how wide it is to how high, and its height in view heights. */
function wholeOf(view: Seen, size: Size | undefined) {
  if (view.frame !== undefined) return { ratio: view.frame, height: 1 / (view.pose.wide ?? 1) };
  const ratio = size ? size.width / size.height : view.aspect;
  // The view may have another shape by now than when the picture was started.
  return { ratio, height: Math.min(1, view.aspect / ratio) };
}

/** The nearest zoom to this one that the picture and the view allow. */
export function allowed(zoom: Zoom, view: Seen, size: Size | undefined): Zoom {
  const { ratio, height } = wholeOf(view, size);
  const most = size ? Math.max(1, size.height / FEWEST_ROWS / height) : 1;
  const scale = between(1, zoom.scale, most);
  const high = height * scale;
  return {
    scale,
    x: inside(zoom.x, (high * ratio) / view.aspect),
    y: inside(zoom.y, high),
  };
}

/** How the picture shows now. Without one, the 3D view does, and that isn't zoomed. */
const shownZoom = ({
  render,
  zoom,
}: Pick<ReturnType<typeof useRender.getState>, "render" | "zoom">) =>
  render?.shown === undefined ? WHOLE : zoom;

export const hasPicture = () => useRender.getState().render?.shown !== undefined;

/**
 * Makes the picture smaller by this factor, or larger if it is under 1. What is at `pointer` stays
 * there. That and `by`, how far the view moves over the picture, are in halves of the view's height.
 */
function change(factor: number, pointer: { right: number; up: number }, by = { right: 0, up: 0 }) {
  if (!hasPicture()) return;
  const view = useView.getState();
  const { size, zoom } = useRender.getState();
  const { ratio, height } = wholeOf(view, size);
  const from = allowed(zoom, view, size);
  const { scale } = allowed({ ...from, scale: from.scale / factor }, view, size);
  /** From the middle of the view, in parts of the picture. */
  const away = (at: { right: number; up: number }, of: number) => ({
    x: at.right / 2 / (height * of * ratio),
    y: -at.up / 2 / (height * of),
  });
  const [before, after, moved] = [away(pointer, from.scale), away(pointer, scale), away(by, scale)];
  const x = from.x + before.x - after.x + moved.x;
  const y = from.y + before.y - after.y + moved.y;
  useRender.setState({ zoom: allowed({ scale, x, y }, view, size) });
}

export const zoomPicture = (factor: number, pointer = { right: 0, up: 0 }) =>
  change(factor, pointer);
export const slidePicture = (right: number, up: number) =>
  change(1, { right: 0, up: 0 }, { right, up });
export const showWholePicture = () => useRender.setState({ zoom: WHOLE });

/**
 * The zoom that shows, also after the view got another shape. With it comes where the picture is in
 * the view, for an element that starts in its middle. That is also where the edge of a camera's is.
 */
export function useZoom() {
  const zoom = useRender(shownZoom);
  const size = useRender((state) => state.size);
  const view = useView(useShallow(({ frame, aspect, pose }) => ({ frame, aspect, pose })));
  return useMemo(() => {
    const { scale, x, y } = allowed(zoom, view, size);
    const { ratio, height } = wholeOf(view, size);
    const place = {
      aspectRatio: ratio,
      height: `${height * scale * 100}%`,
      translate: `${-x * 100}% ${-y * 100}%`,
    };
    return { scale, place };
  }, [zoom, view, size]);
}
