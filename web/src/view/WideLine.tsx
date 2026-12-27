import { useEffect, useMemo } from "react";
import { Vector2 } from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";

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
  /** Of things that are drawn over everything, a higher one goes over a lower one. */
  order?: number;
  isDashed?: boolean;
}

/** In pixels, whatever the zoom. */
const DASH = { dashSize: 7, gapSize: 4 };

/** A line with a width in pixels, which plain WebGL lines can't have. */
export function WideLine(props: Props) {
  const { points, color, width, onTop = false, order = 1, isDashed = false } = props;
  const geometry = useMemo(() => new LineGeometry().setPositions(points), [points]);
  // Kept while only the points change, as a new one can cost a whole picture during a drag.
  const material = useMemo(
    () =>
      new LineMaterial({
        color: themeColor(color),
        linewidth: width,
        depthTest: !onTop,
        transparent: onTop,
        dashed: isDashed,
        ...DASH,
        // An edge of a part that lies on the same line is drawn in front.
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
    [color, width, onTop, isDashed],
  );
  const line = useMemo(() => {
    const made = new Line2(geometry, material);
    if (isDashed) {
      made.computeLineDistances();
      const prepare = made.onBeforeRender.bind(made);
      made.onBeforeRender = (renderer, ...rest) => {
        prepare(renderer, ...rest);
        const { y: height } = renderer.getSize(new Vector2());
        made.material.dashScale = height / (2 * halfHeight(useView.getState().pose));
      };
    }
    return Object.assign(made, { renderOrder: onTop ? order : 0 });
  }, [geometry, material, onTop, order, isDashed]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  return <primitive object={line} />;
}
