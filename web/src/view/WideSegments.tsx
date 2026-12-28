import { useEffect, useMemo } from "react";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";

import { themeColor } from "./themeColor";

/** Many lines at once, over everything, with a width in pixels. `points` has two for each piece. */
export function WideSegments({
  points,
  color,
  width,
}: {
  points: Float32Array;
  /** A name from theme.css. */
  color: string;
  width: number;
}) {
  const lines = useMemo(() => {
    const material = new LineMaterial({
      color: themeColor(color),
      linewidth: width,
      depthTest: false,
      transparent: true,
    });
    const made = new LineSegments2(new LineSegmentsGeometry().setPositions(points), material);
    return Object.assign(made, { renderOrder: 1 });
  }, [points, color, width]);
  useEffect(
    () => () => {
      lines.geometry.dispose();
      lines.material.dispose();
    },
    [lines],
  );
  return <primitive object={lines} />;
}
