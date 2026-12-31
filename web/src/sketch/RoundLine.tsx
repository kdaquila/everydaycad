import { type ComponentProps, useMemo } from "react";

import type { Position } from "@/format";
import { WideLine } from "@/view/WideLine";

import { useFiner } from "./eye";
import { flat } from "./Planes";

/** A line on the plane that this is in. Something round has as many places as it takes to look round. */
export function RoundLine({
  points,
  ...look
}: Omit<ComponentProps<typeof WideLine>, "points"> & { points: Position[] }) {
  const fine = useFiner(points);
  const line = useMemo(() => flat(fine), [fine]);
  return <WideLine points={line} {...look} />;
}
