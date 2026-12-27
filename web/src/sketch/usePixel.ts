import type { Position } from "@/format";
import { lensOf } from "@/view/lens";
import { useView } from "@/view/view";

import { toPixel } from "./plane";
import { useSketch } from "./state";

/** Where a place in the open sketch is in the view, for putting a control beside it. */
export function usePixel(at: Position) {
  // The view moving is what moves it.
  useView();
  const place = useSketch((state) => state.open?.place);
  const element = useSketch((state) => state.element);
  return place && element && toPixel(place.plane, at, lensOf(element));
}
