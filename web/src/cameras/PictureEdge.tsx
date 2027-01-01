import { useLayoutEffect } from "react";

import { closeRender } from "@/render/mode";
import { useZoom } from "@/render/zoom";
import { useSketch } from "@/sketch/state";
import { useView } from "@/view/view";

import { ratioOf } from "./pose";
import { useActiveCamera, useCameras } from "./state";

/** Where the picture of the camera ends that you look through. The view makes room for it. */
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
  // It stays around the picture when a render is zoomed.
  const { place } = useZoom();
  if (!frame) return null;
  return (
    // Clipped and not hidden, or the browser could scroll all of the view to what sticks out.
    <div className="pointer-events-none absolute inset-0 overflow-clip">
      <div
        data-testid="picture-edge"
        className="absolute top-1/2 left-1/2 outline-1 outline-text"
        style={{
          ...place,
          boxShadow: "0 0 0 100vmax var(--color-outside)",
        }}
      />
    </div>
  );
}
