import { Canvas } from "@react-three/fiber";
import { useRef } from "react";

import { useWindow } from "@/state/window";

import { Camera } from "./Camera";
import { Grid } from "./Grid";
import { Origin } from "./Origin";
import { useMouse } from "./useMouse";

/** The 3D view. It draws a new picture only when something in it changes. */
export function Viewport() {
  const ref = useRef<HTMLElement>(null);
  const showGrid = useWindow((state) => state.showGrid);
  const showOrigin = useWindow((state) => state.showOrigin);
  useMouse(ref);

  return (
    <section ref={ref} aria-label="3D view" className="absolute inset-0 touch-none bg-view">
      <Canvas frameloop="demand" flat>
        <Camera />
        {showGrid && <Grid />}
        {showOrigin && <Origin />}
      </Canvas>
    </section>
  );
}
