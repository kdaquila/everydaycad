import { useLayoutEffect } from "react";

import { closeRender } from "@/render/mode";
import { type Render, useRender } from "@/render/state";
import { useSketch } from "@/sketch/state";
import { useView, type View, wideOf } from "@/view/view";

import { ratioOf } from "./pose";
import { useActiveCamera, useCameras } from "./state";

/** How much of the view's height the picture of a camera takes. */
function shareOf(frame: number, { pose, aspect }: View, render: Render | undefined) {
  if (render?.shown === undefined) return 1 / (pose.wide ?? 1);
  // A render keeps its shape when the window changes, and all of it stays in the view.
  const shape = render.picture.width / render.picture.height;
  return Math.min(1, aspect / shape) / wideOf({ frame, aspect: shape });
}

/** Where the picture of the camera ends that someone went to. The view makes room for it. */
export function PictureEdge() {
  const camera = useActiveCamera();
  const showsEdge = useCameras((state) => state.showsEdge);
  const isDrawing = useSketch((state) => state.open !== undefined);
  const frame = camera && showsEdge && !isDrawing ? ratioOf(camera.shape) : undefined;
  useLayoutEffect(() => {
    // Such as after an undo. The view changes then, so a render is of another one.
    closeRender();
    useView.setState({ frame });
    return () => useView.setState({ frame: undefined });
  }, [frame]);
  const render = useRender((state) => state.render);
  const share = useView((view) => (frame ? shareOf(frame, view, render) : 0));
  if (!frame) return null;
  return (
    <div
      data-testid="picture-edge"
      className="pointer-events-none absolute top-1/2 left-1/2 -translate-1/2 outline-1 outline-text"
      style={{
        aspectRatio: frame,
        height: `${100 * share}%`,
        boxShadow: "0 0 0 100vmax var(--color-outside)",
      }}
    />
  );
}
