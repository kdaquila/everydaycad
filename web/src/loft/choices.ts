import { areasOf, isUpToDate, keyOf } from "@/area/areas";
import { madeBefore } from "@/extrude/choices";
import type { EcadDocument, EcadFile, LoftMatch, OutlinePlace, OutlineSection } from "@/format";
import { itemIn, nameOf } from "@/plane/bases";
import type { AreaShape } from "@/server/messages";
import {
  addLoft,
  changeLoft,
  type Lofted,
  loftPart,
  type LoftSection,
  outlinesOf,
} from "@/state/edits";
import { nextName, sketchIn } from "@/state/file";

import type { Draft } from "./state";

/* What the choices in the panel come to, and what the file would be with them. */

export const PICK_POINT = "Click a corner, a point, or something round for its center.";

/** What a click in the view is for. */
export function askForMore({ active, first, sections }: Draft) {
  if (active === "point") return PICK_POINT;
  if (active === "corners")
    return first
      ? "Click the place that it meets, on the outline before or after it."
      : "Click a corner of an outline, or a place on its lines.";
  if (!sections.length) return "Click an area of the first sketch.";
  return sections.length === 1
    ? "Click an area of the next sketch."
    : "Click more areas, one of these to take it out, or a dot to change what meets.";
}

/** The areas that an outline takes. */
export const areasIn = ({ sketch, areas }: OutlineSection, all = areasOf(sketch)): AreaShape[] => {
  if (!areas) return all.filter((area) => area.is_in_whole);
  const names = new Set(areas.map(({ around }) => keyOf(around)));
  return all.filter(({ around }) => names.has(keyOf(around)));
};

// Names

export function nameOfSection(section: LoftSection, document: EcadDocument | undefined) {
  if (section.kind === "outline")
    return sketchIn(document, section.sketch)?.name ?? "A sketch that is gone";
  const { kind: at, on } = section.at;
  return nameOf({ as: "spot", at, on }, document);
}

/** What to call a place on an outline, such as "Corner of Foot". */
export function nameOfPlace(
  { section: id, item, along }: OutlinePlace,
  { sections }: Pick<Draft, "sections">,
  document: EcadDocument | undefined,
) {
  const section = outlinesOf({ sections }).find((each) => each.id === id);
  const sketch = sketchIn(document, section?.sketch)?.name ?? "a sketch that is gone";
  if (along === undefined) return `Corner of ${sketch}`;
  const on = `${section?.sketch}/${item}`;
  const line = itemIn(on, document) ? nameOf({ on }, document) : `Line of ${sketch}`;
  return `${line}, ${Math.round(along * 1000) / 10}% along`;
}

export const isSamePlace = (one: OutlinePlace, other: OutlinePlace) =>
  one.section === other.section && one.item === other.item && one.along === other.along;

/** Whether what they say counts now. Between outlines that aren't neighbors it rests. */
export function isResting({ places: [one, other] }: LoftMatch, { sections }: Draft) {
  const [a, b] = [one, other].map(({ section }) => sections.findIndex(({ id }) => id === section));
  return Math.abs(a! - b!) !== 1;
}

// The file

/** What still has to be chosen, or nothing when that is all of it. */
export function whyNotReady({ sections }: Draft, document: EcadDocument | undefined) {
  const outlines = outlinesOf({ sections });
  if (!outlines.length) return "Pick two outlines or more, each in a sketch of its own.";
  if (sections.length < 2) return "Pick another outline, or a point to end in.";
  const gone = outlines.some(({ sketch }) => !sketchIn(document, sketch));
  if (gone) return "One of its sketches is gone. Take that out, or bring it back.";
  const empty = outlines.find(({ sketch }) => isUpToDate() && !areasOf(sketch).length);
  return empty && `${sketchIn(document, empty.sketch)?.name} has no closed areas.`;
}

const loftedFrom = (draft: Draft): Omit<Lofted, "part" | "operation"> => ({
  sections: draft.sections,
  smooth: draft.smooth,
  matches: draft.matches,
  keep_lines: draft.keepsLines,
});

/** What the file would be with this, and which step it is there. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, document: EcadDocument) {
  if (whyNotReady(draft, document)) return undefined;
  const { id, before, operation, part } = draft;
  const lofted = loftedFrom(draft);
  if (id) {
    const own = part ?? before?.part ?? "";
    return { file: changeLoft(file, id, { ...lofted, part: own, operation }), step: id };
  }
  const name = nextName(document, "Loft");
  const into = operation === "new" ? emptyPart(draft, document) : part;
  if (operation !== "new" && !into) return undefined;
  const next = into
    ? addLoft(file, document.id, { ...lofted, name, part: into, operation })
    : loftPart(file, document.id, { ...lofted, name, partName: nextName(document, "Part") });
  const step = next.documents.find((each) => each.id === document.id)?.steps.at(-1)?.id ?? "";
  return { file: next, step };
}

/** The part that one of its sketches is in, if nothing makes that yet. */
function emptyPart({ sections }: Draft, document: EcadDocument) {
  const made = new Set(madeBefore(document).map(({ id }) => id));
  return outlinesOf({ sections })
    .map(({ sketch }) => sketchIn(document, sketch)?.part)
    .find((id) => id && !made.has(id) && document.parts.some((part) => part.id === id));
}
