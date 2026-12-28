import { useEffect, useMemo } from "react";
import type { BufferGeometry } from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";

import { themeColor } from "./themeColor";

/** Wide lines along all edges of a part, in one go. The part keeps its own look. */
export function Outline({
  edges,
  color = "selected",
  width = 3,
}: {
  edges: BufferGeometry;
  /** A name from theme.css. */
  color?: string;
  width?: number;
}) {
  const geometry = useMemo(
    () =>
      new LineSegmentsGeometry().setPositions(
        new Float32Array(edges.getAttribute("position").array),
      ),
    [edges],
  );
  const material = useMemo(
    () => new LineMaterial({ color: themeColor(color), linewidth: width }),
    [color, width],
  );
  const lines = useMemo(() => new LineSegments2(geometry, material), [geometry, material]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  return <primitive object={lines} />;
}
