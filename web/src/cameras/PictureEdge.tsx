import { useLayoutEffect } from "react";

import { useSketch } from "@/sketch/state";
import { useView } from "@/view/view";

import { ratioOf } from "./pose";
import { useActiveCamera, useCameras } from "./state";

/** Where the picture of the camera ends that someone went to. The view makes room for it. */
export function PictureEdge() {
  const camera = useActiveCamera();
  const showsEdge = useCameras((state) => state.showsEdge);
  const isDrawing = useSketch((state) => state.open !== undefined);
  const wide = useView((view) => view.pose.wide ?? 1);
  const frame = camera && showsEdge && !isDrawing ? ratioOf(camera.shape) : undefined;
  useLayoutEffect(() => {
    useView.setState({ frame });
    return () => useView.setState({ frame: undefined });
  }, [frame]);
  if (!frame) return null;
  return (
    <div
      data-testid="picture-edge"
      className="pointer-events-none absolute top-1/2 left-1/2 -translate-1/2 outline-1 outline-text"
      style={{
        aspectRatio: frame,
        height: `${100 / wide}%`,
        boxShadow: "0 0 0 100vmax var(--color-outside)",
      }}
    />
  );
}
