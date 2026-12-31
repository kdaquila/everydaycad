import type { EcadDocument, Loft } from "@/format";
import { useServer } from "@/server/store";
import { onOriginal } from "@/state/copies";
import { drawnIn, isMarker, makesSolid } from "@/state/edits";
import { isMirror, offArrays } from "@/state/repeating";

import { originName } from "./origin";
import type { Picked } from "./selection";

/**
 * The steps that a face, edge or corner is named after: base and hole in `hole/o1 & base/top`. On a
 * copy of a part it is only the copy's own step, as the others are those of its original.
 */
export const stepsIn = (name: string) =>
  [...name.matchAll(/(?<![a-z\d/-])([a-z\d]+(?:-[a-z\d]+)*)\//g)].map((match) => match[1]);

/** Whether every step that a name goes by is there, so that there are words for all of it. */
export const isKnown = (name: string, document: EcadDocument | undefined) =>
  stepsIn(name).every((step) => document?.steps.some(({ id }) => id === step));

/**
 * Which width of an extrude it is on, as in `hole/o1(w1)`, or which piece of a path. Or which side of
 * the axis of a revolve.
 */
const TAG = /\((?:[a-z]+\d+(?:-[a-z]+\d+)?|back|start|middle|end|left|right|above|below)\)$/;

/** What the engine calls the faces of an imported part, such as `motor/flat z 4`. */
const SURFACES: [RegExp, string][] = [
  [/^flat /, "Flat face"],
  [/^hole /, "Hole"],
  [/^round /, "Round face"],
  [/^(?:inner )?cone /, "Cone"],
  [/^(?:inner )?ball /, "Ball"],
  [/^(?:inner )?ring /, "Ring"],
];

/** Which end of a loft a flat end is, as in `end(s1)`. */
const endOf = ({ sections: [first] }: Loft, name = "") =>
  name.endsWith(`end(${first.id})`) ? "Start" : "End";

/** The name of the part that this is on, by the step in front. */
function partOn(name: string, document: EcadDocument | undefined) {
  const step = document?.steps.find(({ id }) => id === name.split("/")[0]);
  return document?.parts.find(({ id }) => id === step?.part)?.name;
}

/** What a combine calls something on a part that it keeps, as in `combine-1/from(peg/top)`. */
const FROM_OTHER = /[a-z\d-]+\/from\(/;

/** The same name without that: what it is called on the part that it comes from. */
export function onOther(name: string): string {
  const start = FROM_OTHER.exec(name);
  if (!start) return name;
  const from = start.index + start[0].length;
  let depth = 1;
  let end = from;
  for (; end < name.length && depth; end++)
    depth += Number(name[end] === "(") - Number(name[end] === ")");
  return onOther(name.slice(0, start.index) + name.slice(from, end - 1) + name.slice(end));
}

/** What to add for something on copies that arrays and mirrors made. */
const onCopies = (
  copies: ReturnType<typeof offArrays>["copies"],
  document: EcadDocument | undefined,
) =>
  copies
    .map(({ array, copy }) => {
      const step = document?.steps.find(({ id }) => id === array);
      if (!step) return ", on a copy";
      return isMirror(step) ? `, other side of ${step.name}` : `, copy ${copy} of ${step.name}`;
    })
    .join("");

/** Nothing for a part that is only being made, as it has no name yet. */
const of = (name: string) => (name ? ` of ${name}` : "");

/**
 * What to call something, such as "Top of Base plate". Two things can have the same words. Everything
 * that people read uses this, and never the engine's name: only Copy name gives that.
 */
export function describe(
  { kind, part, name: called }: Picked,
  document: EcadDocument | undefined,
): string {
  const own = onOther(called);
  const name = kind === "edge" ? facesOf(own).join(" & ") : own;
  const partName = document?.parts.find(({ id }) => id === part)?.name ?? "";
  if (kind === "origin") return originName(called);
  if (kind === "part") return partName || "New part";
  if (kind === "joint") return document?.joints.find(({ id }) => id === name)?.name ?? name;
  if (kind === "rigid_group")
    return document?.rigid_groups?.find(({ id }) => id === name)?.name ?? name;
  if (kind === "corner") return `Corner${of(partName)}`;
  if (kind === "spot") return partName ? `Point on ${partName}` : "Point";
  if (kind !== "step") {
    const original = onOriginal(useServer.getState().file, document, name);
    if (original.document && original.name !== name) {
      const said = describe({ kind, part, name: original.name }, original.document);
      const copy = partOn(name, document) ?? partName;
      return !copy || said.endsWith(` of ${copy}`) ? said : `${said} on ${copy}`;
    }
    // What a fillet made says which edge it went on, and that is on the copy.
    const { name: first, copies } = offArrays(name);
    if (copies.length && (kind === "edge" || first.split("/")[0] !== name.split("/")[0]))
      return describe({ kind, part, name: first }, document) + onCopies(copies, document);
  }
  const round = document?.steps.find(({ id }) => id === name.split("/")[0]);
  if (kind === "edge" && !isMarker(round)) return describeEdge(name, partName, document);
  if (kind === "face" && (round?.kind === "fillet" || round?.kind === "chamfer"))
    return `Face of ${round.name}`;
  if (kind === "face" && round?.kind === "shell") {
    const way = /^[^/]+\/(inside|outside)\(/.exec(name)?.[1];
    // What goes round a corner as an arc is neither.
    return `${way === "inside" ? "Inside" : way === "outside" ? "Outside" : "Face"} of ${round.name}`;
  }
  const [stepId, tagged] = name.replace(/\[.*| \(\d+ of \d+\)$/, "").split("/");
  const side = tagged?.replace(TAG, "");
  const step = document?.steps.find(({ id }) => id === stepId);
  if (kind === "step" || isMarker(step)) return step?.name ?? name;
  if (step?.kind === "import") {
    const what = SURFACES.find(([start]) => start.test(tagged ?? ""))?.[1] ?? "Curved face";
    // By its step, as not everyone who asks knows the part.
    return `${what} of ${document?.parts.find(({ id }) => id === step.part)?.name ?? step.name}`;
  }
  const made = makesSolid(step) ? step : undefined;
  const isCut = made?.operation === "cut";
  const ends: Record<string, string> =
    made?.kind === "loft"
      ? { end: endOf(made, tagged) }
      : made && made.kind !== "extrude"
        ? { start: "Start", end: "End" }
        : {};
  const where = ends[side ?? ""]
    ? ends[side ?? ""]
    : side?.startsWith("top")
      ? "Top"
      : side?.startsWith("bottom")
        ? isCut
          ? "Floor"
          : "Bottom"
        : side === "ledge"
          ? "Ledge"
          : isCut
            ? "Wall"
            : "Side";
  const drawn = made && drawnIn({ steps: [made] })(made.id, tagged?.slice(side?.length ?? 0) ?? "");
  const sketch = document?.steps.find(({ id }) => id === drawn);
  const line = sketch?.kind === "sketch" ? sketch.shapes.find(({ id }) => id === side) : undefined;
  if (line?.name) return line.name + of(step?.name ?? partName);
  return where + of(step?.name ?? partName);
}

/** The end of a step that an edge goes around. */
const END = /\/(top|bottom|start|end|ledge)(?:\(|$)/;

/** Where an outer bracket or a count starts, as in `plate/top[near hole/o1] (1 of 2)`. */
const AFTER = /(?:\[.*\]| \(\d+ of \d+\))+$/;

/** The faces that an edge is between, without what tells it apart from others like it. */
function facesOf(edge: string) {
  const faces: string[] = [];
  let [from, depth] = [0, 0];
  for (let at = 0; at < edge.length; at++) {
    if ("([".includes(edge[at]!)) depth++;
    else if (")]".includes(edge[at]!)) depth--;
    else if (!depth && edge.startsWith(" & ", at)) {
      faces.push(edge.slice(from, at));
      from = at + 3;
    }
  }
  return [...faces, edge.slice(from)].map((face) => face.replace(AFTER, ""));
}

const PLACES: Record<string, string> = {
  top: "Top",
  bottom: "Bottom",
  start: "Start",
  end: "End",
  ledge: "Ledge",
};

/** Such as "Top of Base" for an edge around the top, or "Between Base and Hole". */
function describeEdge(name: string, partName: string, document: EcadDocument | undefined): string {
  const sides = facesOf(name);
  const [first, second] = sides.map((side) =>
    document?.steps.find(({ id }) => id === side.split("/")[0]),
  );
  // What an open panel only shows so far isn't in the document yet.
  if (!first || (sides.length > 1 && !second)) return `Edge${of(partName)}`;
  if (first.kind === "sketch") return `Line of ${first.name}`;
  // Like its faces, which go by the part.
  if (first.kind === "import" && (!second || first === second))
    return `Edge of ${document?.parts.find(({ id }) => id === first.part)?.name ?? first.name}`;
  // A corner of the outline goes round, so it isn't a corner of the part.
  if (!second)
    return `${["revolve", "sweep"].includes(first.kind) ? "Edge" : "Corner"} of ${first.name}`;
  if (first !== second) return `Between ${first.name} and ${second.name}`;
  const ended = sides.find((side) => END.test(side));
  const end = END.exec(ended ?? "")?.[1];
  if (first.kind === "loft" && end) return `${endOf(first, ended)} of ${first.name}`;
  return `${PLACES[end ?? ""] ?? "Edge"} of ${first.name}`;
}
