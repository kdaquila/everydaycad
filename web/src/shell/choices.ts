import type { EcadDocument, EcadFile, Shell } from "@/format";
import { addShell, changeShell, type Hollow, toSize, valueProblem } from "@/state/edits";
import { nextName } from "@/state/file";
import { plainSize } from "@/units/formula";

import type { Draft, List, Wall } from "./state";

/* What the choices in the panel come to, and what the file would be with them. */

export const PICK_PART = "Click a face of the part to hollow out.";

/** What a click in the view is for. */
export function askForFace({ part, active, replacing }: Draft) {
  if (!part) return PICK_PART;
  if (replacing) return "Click the face to take instead.";
  return active === "open"
    ? "Click a face to leave it open, or to close it again."
    : "Click a face to give its wall this thickness, or the usual one again.";
}

/** What is wrong with a thickness, or nothing. Formulas are for the engine to check. */
export function sizeProblem(typed: string) {
  const value = plainSize(typed);
  return (
    valueProblem(typed) ??
    (value !== undefined && value <= 0 ? "It has to be more than 0." : undefined)
  );
}

/** Those with faces, each with its place in the panel. The others aren't in the file. */
export const usedWalls = ({ walls }: Draft) =>
  walls.map((wall, place) => ({ ...wall, place })).filter(({ faces }) => faces.length);

export const facesIn = ({ open, walls }: Draft, list: List) =>
  list === "open" ? open : (walls[list]?.faces ?? []);

export const hasFaces = (draft: Draft) => draft.open.length > 0 || usedWalls(draft).length > 0;

/** What still has to be chosen, or nothing when that is all of it. */
export function whyNotReady(draft: Draft) {
  if (!draft.part) return PICK_PART;
  const sizes = [draft, ...usedWalls(draft)].map(({ thickness }) => thickness);
  return sizes.map(sizeProblem).find(Boolean);
}

/** What the panel shows of a step that is in the file. */
export const choicesOf = ({ thickness, open, walls, outward }: Shell) => ({
  thickness: String(thickness),
  open: [...(open ?? [])],
  walls: (walls ?? []).map((wall): Wall => ({
    faces: [...wall.faces],
    thickness: String(wall.thickness),
  })),
  isOutward: outward === true,
});

const hollowOf = (draft: Draft): Hollow => ({
  thickness: toSize(draft.thickness),
  open: draft.open,
  walls: usedWalls(draft).map(({ faces, thickness }) => ({ faces, thickness: toSize(thickness) })),
  isOutward: draft.isOutward,
});

/** What the file would be with this, and which step it is there. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, document: EcadDocument) {
  if (whyNotReady(draft) || !draft.part) return undefined;
  const hollow = hollowOf(draft);
  if (draft.id) return { file: changeShell(file, draft.id, hollow), step: draft.id };
  const name = nextName(document, "Shell");
  const next = addShell(file, document.id, { ...hollow, name, part: draft.part });
  const step = next.documents.find(({ id }) => id === document.id)?.steps.at(-1)?.id ?? "";
  return { file: next, step };
}
