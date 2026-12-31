import type { Chamfer, EcadDocument, EcadFile, Fillet } from "@/format";
import { addRounds, changeRounds, type Rounds, toSize, valueProblem } from "@/state/edits";
import { nextName } from "@/state/file";
import { plainSize } from "@/units/formula";

import type { Draft, Group, Kind } from "./state";

/* What the choices in the panel come to, and what the file would be with them. */

export const TOOL = "Fillet / Chamfer";
export const NAMES: Record<Kind, string> = { fillet: "Fillet", chamfer: "Chamfer" };
export const SIZE_NAMES: Record<Kind, string> = { fillet: "Radius", chamfer: "Distance" };
export const PICK_EDGES: Record<Kind, string> = {
  fillet: "Click an edge to round it.",
  chamfer: "Click an edge to bevel it.",
};

/**
 * Why a step that is in the file stays what it is. Both name their faces in the same way, but what goes
 * by those can break or move, and mostly nothing would say so. `docs/interface.md` has the cases.
 */
export const whyNotKind = ({ id, kind }: Draft, other: Kind) =>
  id !== undefined && other !== kind
    ? "Only a new one can be switched. Later steps and joints may go by the faces of this one, and could break or move."
    : undefined;

/** What is wrong with a size, or nothing. Formulas are for the engine to check. */
export function sizeProblem({ size }: Group) {
  const value = plainSize(size);
  return (
    valueProblem(size) ??
    (value !== undefined && value <= 0 ? "It has to be more than 0." : undefined)
  );
}

/** Those with edges, each with its place in the panel. The others aren't in the file. */
export const usedGroups = ({ groups }: Draft) =>
  groups.map((group, place) => ({ ...group, place })).filter(({ edges }) => edges.length);

/** What still has to be chosen, or nothing when that is all of it. */
export function whyNotReady(draft: Draft) {
  const used = usedGroups(draft);
  if (!used.length || !draft.part) return PICK_EDGES[draft.kind];
  return used.map(sizeProblem).find(Boolean);
}

export const groupsOf = (step: Fillet | Chamfer): Group[] =>
  step.kind === "fillet"
    ? step.groups.map(({ edges, radius }) => ({ edges: [...edges], size: String(radius) }))
    : step.groups.map(({ edges, distance }) => ({ edges: [...edges], size: String(distance) }));

function roundsFor(draft: Draft): Rounds | undefined {
  const sized = usedGroups(draft).flatMap(({ edges: [edge, ...edges], size }) =>
    edge === undefined ? [] : [{ edges: [edge, ...edges] as Fillet["groups"][0]["edges"], size }],
  );
  if (draft.kind === "fillet") {
    const [first, ...more] = sized.map(({ edges, size }) => ({ edges, radius: toSize(size) }));
    return first && { kind: "fillet", groups: [first, ...more] };
  }
  const [first, ...more] = sized.map(({ edges, size }) => ({ edges, distance: toSize(size) }));
  return first && { kind: "chamfer", groups: [first, ...more] };
}

/** What the file would be with this, and which step it is there. Nothing while it isn't ready. */
export function fileWith(draft: Draft, file: EcadFile, document: EcadDocument) {
  const rounds = whyNotReady(draft) ? undefined : roundsFor(draft);
  if (!rounds || !draft.part) return undefined;
  if (draft.id) return { file: changeRounds(file, draft.id, rounds), step: draft.id };
  const name = nextName(document, NAMES[draft.kind]);
  const next = addRounds(file, document.id, { ...rounds, name, part: draft.part });
  const step = next.documents.find(({ id }) => id === document.id)?.steps.at(-1)?.id ?? "";
  return { file: next, step };
}
