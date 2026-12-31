import { useEffect, useState } from "react";

import { useEarlierNow } from "@/hiding/leftOut";
import type { Measured, Thing } from "@/server/messages";
import type { Solid, Solids } from "@/server/shapes";
import { useServer } from "@/server/store";

import { spotPlace } from "@/view/pick";
import { lengthsNow } from "@/units/now";

import type { Picked } from "./selection";

export interface Fact {
  label: string;
  value: number;
  unit?: string;
  /** At most this many decimals. */
  decimals: number;
}

const length = (label: string, value: number) => ({ label, value, unit: "mm", decimals: 3 });
const area = (label: string, value: number) => ({ label, value, unit: "mm²", decimals: 2 });

/** Only the number, in the unit of the file. */
export function show({ value, unit, decimals }: Fact, grouped = true, lengths = lengthsNow()) {
  if (lengths.isInches && unit === "mm") return lengths.size(value, grouped);
  if (unit === "mm²") return lengths.area(value, grouped);
  if (unit === "cm³") return lengths.volume(value * 1000, grouped);
  return value.toLocaleString("en-US", { maximumFractionDigits: decimals, useGrouping: grouped });
}

/** What comes after the number. */
export function unitOf({ unit }: Fact, lengths = lengthsNow()) {
  if (unit === "mm") return ` ${lengths.unit}`;
  if (unit === "mm²") return ` ${lengths.unit}²`;
  if (unit === "cm³") return ` ${lengths.volumeUnit}`;
  return unit ?? "";
}

const sum = (values: (number | undefined)[]) =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0);

/** Two parts, faces, edges or corners are measured against each other. */
export function pairOf(selected: Picked[]): [Thing, Thing] | undefined {
  const things = selected.filter(
    (each) =>
      each.kind !== "step" &&
      each.kind !== "joint" &&
      each.kind !== "rigid_group" &&
      each.kind !== "origin",
  );
  const [a, b] = things;
  return a && b && selected.length === 2 && things.length === 2 ? [a, b] : undefined;
}

/** Whether what is measured is on a mesh, which is only about as big as what it was made from. */
export const isApproximate = (selected: Picked[], solids: Solid[] | undefined) =>
  selected.some(({ part }) => solids?.some(({ id, mesh }) => id === part && mesh));

/** What to say about the selection. All of it was measured by the engine, not on the triangles. Only
 * a mesh has nothing else. */
export function factsOf(selected: Picked[], solids: Solid[] | undefined, gap?: Measured): Fact[] {
  const found = selected.map((thing) => {
    const solid = solids?.find(({ id }) => id === thing.part);
    const named = <Item extends { name: string }>(list?: Item[]) =>
      list?.find(({ name }) => name === thing.name);
    return {
      volume: thing.kind === "part" && solid?.mesh?.closed !== false ? solid?.volume : undefined,
      spot: thing.kind === "spot" && solid ? spotPlace(solid, thing.name) : undefined,
      face: thing.kind === "face" ? named(solid?.faces) : undefined,
      edge: thing.kind === "edge" ? named(solid?.edges) : undefined,
      corner: thing.kind === "corner" ? named(solid?.corners) : undefined,
    };
  });
  const [first] = found;
  if (!first) return [];

  if (found.length === 1) {
    const { volume, face, edge, corner, spot } = first;
    if (volume !== undefined)
      return [{ label: "Volume", value: volume / 1000, unit: "cm³", decimals: 3 }];
    if (face)
      return [...(face.radius ? [length("Radius", face.radius)] : []), area("Area", face.area)];
    if (edge) {
      const { radius, closed } = edge;
      const round = closed ? length("Diameter", (radius ?? 0) * 2) : length("Radius", radius ?? 0);
      return [...(radius ? [round] : []), length("Length", edge.length)];
    }
    return (corner?.at ?? spot ?? []).map((value, axis) => length("XYZ".charAt(axis), value));
  }

  const facts: Fact[] = [];
  if (gap?.distance !== undefined) facts.push(length("Distance", gap.distance));
  if (gap?.angle) facts.push({ label: "Angle", value: gap.angle, unit: "°", decimals: 2 });
  if (found.every(({ edge }) => edge))
    facts.push(length("Total length", sum(found.map(({ edge }) => edge?.length))));
  if (found.every(({ face }) => face))
    facts.push(area("Total area", sum(found.map(({ face }) => face?.area))));
  return facts;
}

/** Asks the engine how far apart two selected things are. */
export function useGap(selected: Picked[]) {
  const solids = useServer((state) => state.solids);
  const earlier = useEarlierNow();
  const [gap, setGap] = useState<{
    selected: Picked[];
    solids: Solids;
    earlier: typeof earlier;
    measured: Measured;
  }>();
  useEffect(() => {
    const pair = pairOf(selected);
    if (!pair || !solids) return undefined;
    const parts = pair.flatMap(({ part }) => earlier.get(part) ?? []);
    // Nothing is left of one of them.
    if (parts.some(({ solid }) => !solid)) return undefined;
    let isWanted = true;
    void useServer
      .getState()
      .measure(
        pair,
        parts.flatMap(({ at }) => at ?? []),
      )
      .then((measured) => {
        if (isWanted && measured) setGap({ selected, solids, earlier, measured });
      });
    return () => {
      isWanted = false;
    };
  }, [selected, solids, earlier]);
  const isNow = gap?.selected === selected && gap.solids === solids && gap.earlier === earlier;
  return isNow ? gap.measured : undefined;
}
