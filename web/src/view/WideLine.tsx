import { useEffect, useMemo } from "react";
import { Vector2 } from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import type { LineSegments2 } from "three/addons/lines/LineSegments2.js";

import { COVERED } from "./Covers";
import { halfHeight } from "./orbit";
import { themeColor } from "./themeColor";
import { useView } from "./view";

interface Props {
  points: number[] | Float32Array;
  /** A name from theme.css. */
  color: string;
  width: number;
  /** Draws it over everything, even what is in front of it. */
  onTop?: boolean;
  /** The same, but not where something that `Covers` was given is in front of it. */
  isCovered?: boolean;
  /** Of things that are drawn over everything, a higher one goes over a lower one. */
  order?: number;
  isDashed?: boolean;
}

/** In pixels, whatever the zoom. */
export const DASH = { dashSize: 7, gapSize: 4 };

/** Keeps the dashes of a line that size, also in a group with a scale. Its points have to be final. */
export function keepDashes(made: LineSegments2) {
  made.computeLineDistances();
  const prepare = made.onBeforeRender.bind(made);
  made.onBeforeRender = (renderer, ...rest) => {
    prepare(renderer, ...rest);
    const { y: height } = renderer.getSize(new Vector2());
    const scale = made.matrixWorld.getMaxScaleOnAxis();
    made.material.dashScale = (scale * height) / (2 * halfHeight(useView.getState().pose));
  };
}

/** A line with a width in pixels, which plain WebGL lines can't have. */
export function WideLine(props: Props) {
  const { points, color, width, isCovered = false, order = 1, isDashed = false } = props;
  const onTop = props.onTop || isCovered;
  const geometry = useMemo(() => new LineGeometry().setPositions(points), [points]);
  // Kept while only the points change, as a new one can cost a whole picture during a drag.
  const material = useMemo(
    () =>
      new LineMaterial({
        color: themeColor(color),
        linewidth: width,
        depthTest: !onTop || isCovered,
        depthWrite: !onTop,
        transparent: onTop,
        dashed: isDashed,
        ...DASH,
        // An edge of a part that lies on the same line is drawn in front.
        polygonOffset: !isCovered,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
    [color, width, onTop, isCovered, isDashed],
  );
  const line = useMemo(() => {
    const made = new Line2(geometry, material);
    if (isDashed) keepDashes(made);
    return Object.assign(made, { renderOrder: isCovered ? COVERED : onTop ? order : 0 });
  }, [geometry, material, onTop, isCovered, order, isDashed]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  return <primitive object={line} />;
}
