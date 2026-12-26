import { Canvas } from "@react-three/fiber";
import { useRef, useState } from "react";

import { useWindow } from "@/state/window";

import { Camera } from "./Camera";
import { Grid } from "./Grid";
import { Origin } from "./Origin";
import { useMouse } from "./useMouse";

const hasWebGL = () => Boolean(document.createElement("canvas").getContext("webgl2"));

/** The 3D view. It draws a new picture only when something in it changes. */
export function Viewport() {
  const ref = useRef<HTMLElement>(null);
  const showGrid = useWindow((state) => state.showGrid);
  const showOrigin = useWindow((state) => state.showOrigin);
  const [canDraw] = useState(hasWebGL);
  useMouse(ref);

  return (
    <section ref={ref} aria-label="3D view" className="absolute inset-0 touch-none bg-view">
      {canDraw ? (
        <Canvas frameloop="demand" flat>
          <Camera />
          {showGrid && <Grid />}
          {showOrigin && <Origin />}
        </Canvas>
      ) : (
        <p className="flex h-full items-center justify-center p-8 text-center text-muted">
          This browser can't show the 3D view, because WebGL is off or missing. Turn on graphics
          acceleration in its settings, or try another browser.
        </p>
      )}
    </section>
  );
}
