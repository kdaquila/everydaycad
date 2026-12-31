import { Canvas } from "@react-three/fiber";
import { cn } from "cn";
import { useRef, useState } from "react";

import { AreaView } from "@/area/AreaView";
import { useAreas } from "@/area/state";
import { BlendView } from "@/blend/BlendView";
import { LoftView } from "@/loft/LoftView";
import { ArrayView } from "@/array/ArrayView";
import { ShellView } from "@/shell/ShellView";
import { ThreadView } from "@/thread/ThreadView";
import { isArrowHeld, useArrow, useArrowMouse } from "@/extrude/arrow";
import { ExtrudeView } from "@/extrude/ExtrudeView";
import { useAimed } from "@/extrude/pickSketch";
import { HoleView } from "@/hole/HoleView";
import { useHole } from "@/hole/state";
import { QuickView } from "@/quick/QuickView";
import { useQuick } from "@/quick/state";
import { JointView } from "@/joint/JointView";
import { useJoint } from "@/joint/state";
import { useSelection } from "@/model/selection";
import { isPartHeld, usePartMouse } from "@/move/usePartMouse";
import { PlaneView } from "@/plane/PlaneView";
import { usePlane } from "@/plane/state";
import { SectionView } from "@/section/SectionView";
import { useSection } from "@/section/state";
import { useAimedAbout } from "@/extrude/pickAbout";
import { useAimedAxis } from "@/revolve/pickAxis";
import { useAimed as useAimedArray } from "@/array/pick";
import { MirrorView } from "@/mirror/MirrorView";
import { useAimedPlane } from "@/mirror/state";
import { useAimedPath } from "@/sweep/pickPath";
import { SketchView } from "@/sketch/SketchView";
import { useSketch } from "@/sketch/state";
import { isPressTaken, useSketchMouse } from "@/sketch/useSketchMouse";
import { useWindow } from "@/state/window";

import { BoxView } from "./BoxView";
import { Camera } from "./Camera";
import { Grid } from "./Grid";
import { Axes } from "./Axes";
import { Parts } from "./Parts";
import { PivotDot } from "./PivotDot";
import { useBoxSelect } from "./useBoxSelect";
import { useMouse } from "./useMouse";
import { usePicking } from "./usePicking";

const hasWebGL = () => Boolean(document.createElement("canvas").getContext("webgl2"));

/** Whether the drag under way is for a tool, instead of moving the view. */
const isTaken = () => isPressTaken() || isArrowHeld() || isPartHeld();

/** The 3D view. It draws a new picture only when something in it changes. */
export function Viewport() {
  const ref = useRef<HTMLElement>(null);
  const showGrid = useWindow((state) => state.showGrid);
  const showAxes = useWindow((state) => state.showAxes);
  const [canDraw] = useState(hasWebGL);
  useSketchMouse(ref);
  useArrowMouse(ref);
  usePartMouse(ref);
  useMouse(ref, isTaken);
  usePicking(ref);
  useBoxSelect(ref);
  const isOverPart = useSelection((state) => state.hovered !== null);
  const isOverStart = useSketch((state) => state.aimed !== undefined);
  const isOverBase = usePlane((state) => state.aimed !== undefined);
  const isOverPlane = useSection((state) => state.aimed !== undefined);
  const isOverArea = useAreas((state) => state.aimed !== undefined);
  const isOverSketch = useAimed((state) => state.aimed !== undefined);
  const isOverAxis = useAimedAxis((state) => state.aimed !== undefined);
  const isOverPath = useAimedPath((state) => state.aimed.length > 0);
  const isOverArray = useAimedArray(({ aimed }) => Object.keys(aimed).length > 0);
  const isOverMirror = useAimedPlane((state) => state.aimed !== undefined);
  const isOverAbout = useAimedAbout((state) => state.aimed !== undefined);
  const isOverSpot = useHole((state) => state.aimed !== undefined);
  const isOverStartOfQuick = useQuick((state) => state.aimed !== undefined);
  const isOverPlace = useJoint((state) => state.aimed !== undefined);
  const isOverArrow = useArrow((state) => state.isAimed || state.isHeld);
  const isDrawing = useSketch((state) => state.tool !== undefined);

  return (
    <section
      ref={ref}
      aria-label="3D view"
      className={cn(
        "absolute inset-0 touch-none bg-view",
        (isOverPart ||
          isOverStart ||
          isOverBase ||
          isOverPlane ||
          isOverArea ||
          isOverSketch ||
          isOverSpot ||
          isOverStartOfQuick ||
          isOverPlace ||
          isOverAxis ||
          isOverPath ||
          isOverArray ||
          isOverMirror ||
          isOverAbout) &&
          "cursor-pointer",
        isDrawing && "cursor-crosshair",
        isOverArrow && "cursor-grab",
      )}
    >
      {canDraw ? (
        // Colors are mixed the way the mockup did, not the way light really adds up.
        // `Edges` needs the stencil.
        <Canvas frameloop="demand" flat linear legacy shadows="percentage" gl={{ stencil: true }}>
          <Camera />
          {showGrid && <Grid />}
          {showAxes && <Axes />}
          <Parts />
          <SketchView />
          <PlaneView />
          <AreaView />
          <ExtrudeView />
          <BlendView />
          <ShellView />
          <ThreadView />
          <ArrayView />
          <MirrorView />
          <LoftView />
          <HoleView />
          <QuickView />
          <JointView />
          <SectionView />
          <PivotDot />
        </Canvas>
      ) : (
        <p className="flex h-full items-center justify-center p-8 text-center text-muted">
          This browser can't show the 3D view, because WebGL is off or missing. Turn on graphics
          acceleration in its settings, or try another browser.
        </p>
      )}
      <BoxView />
    </section>
  );
}
