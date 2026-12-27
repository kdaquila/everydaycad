import { useEffect, useMemo } from "react";
import type { BufferGeometry } from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";

import { themeColor } from "./themeColor";

/** Wide orange lines along all edges of a selected part, in one go. The part keeps its own look. */
export function Outline({ edges }: { edges: BufferGeometry }) {
  const lines = useMemo(() => {
    const geometry = new LineSegmentsGeometry().setPositions(
      new Float32Array(edges.getAttribute("position").array),
    );
    return new LineSegments2(
      geometry,
      new LineMaterial({ color: themeColor("selected"), linewidth: 3 }),
    );
  }, [edges]);
  useEffect(
    () => () => {
      lines.geometry.dispose();
      lines.material.dispose();
    },
    [lines],
  );
  return <primitive object={lines} />;
}
