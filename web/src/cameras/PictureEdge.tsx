import { useLayoutEffect } from "react";
import { useShallow } from "zustand/react/shallow";

import { closeRender } from "@/render/mode";
import { useSketch } from "@/sketch/state";
import { placeOf, useView } from "@/view/view";

import { ratioOf } from "./pose";
import { useActiveCamera, useCameras } from "./state";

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
  const place = useView(useShallow(placeOf));
  if (!frame) return null;
  return (
    <div
      data-testid="picture-edge"
      className="pointer-events-none absolute top-1/2 left-1/2 -translate-1/2 outline-1 outline-text"
      style={{
        ...place,
        aspectRatio: frame,
        boxShadow: "0 0 0 100vmax var(--color-outside)",
      }}
    />
  );
}
