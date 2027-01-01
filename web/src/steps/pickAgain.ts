import { areasOf } from "@/area/areas";
import { editArray } from "@/array/mode";
import { editBlend } from "@/blend/mode";
import { editCombine } from "@/combining/mode";
import { pieceAt, targetField } from "@/extrude/choices";
import { editExtrude } from "@/extrude/mode";
import type { Sketch, Step } from "@/format";
import { editImport } from "@/importing/mode";
import { editInsert } from "@/inserting/mode";
import { isRounds } from "@/list/actions";
import { editLoft } from "@/loft/mode";
import { editMirror } from "@/mirror/mode";
import { startPickAgain } from "@/model/pickAgain";
import { editPlaced } from "@/plane/mode";
import type { Problem } from "@/server/messages";
import { editShell } from "@/shell/mode";
import { lostIn } from "@/sketch/lost";
import { editSketch, startTool } from "@/sketch/mode";
import { pickRuleAgain } from "@/sketch/pickRule";
import { rulesOf } from "@/sketch/rules";
import { openSketch } from "@/sketch/state";
import { isFromSketch, isMarker } from "@/state/edits";
import { isMirrorImage } from "@/state/repeating";
import { editThread } from "@/thread/mode";

/* When something that a step goes by is gone: whether another one can be picked, and how. */

/** A field that names what a plane, axis, point or UCS is measured from. */
const LOST = /\/place\/(?:(?:.+\/)?(?:on|face|item \d+)|through|z|x)$/;

/** That field, if the problem is about this step. */
function lostField({ where }: Problem, id: string) {
  const [, field] = where.split(`/steps/${id}/place/`);
  return field !== undefined && LOST.test(where) ? [field] : [];
}

/** Whether something else has to be picked. Planes, axes and points can lose more than a face. */
export const canPickAgain = ({ where, choices }: Problem, step: Step) =>
  step.kind === "import" || step.kind === "mesh"
    ? /\/(?:file|solid)$/.test(where)
    : step.kind === "insert"
      ? where.endsWith("/original") || where.endsWith("/across")
      : step.kind === "combine"
        ? where.includes("/others/")
        : step.kind === "loft"
          ? /\/(?:sections|matches)\//.test(where)
          : isFromSketch(step)
            ? where.endsWith(`/${targetField(step.kind)}`) ||
              (pieceAt(where) !== undefined && Boolean(choices?.length)) ||
              (where.endsWith("/areas") && areasOf(step.sketch).length > 0)
            : Boolean(choices?.length) ||
              (isMarker(step) && LOST.test(where)) ||
              (step.kind === "sketch" && lostRule(where, step) !== undefined);

/** The constraint or dimension that a problem is about, if what it was tied to is gone. */
function lostRule(where: string, sketch: Sketch) {
  const id = /\/(?:constraints|dimensions)\/([^/]+)/.exec(where)?.[1];
  const rule = rulesOf(sketch).find((each) => each.id === id);
  return rule && lostIn(sketch, rule) !== undefined ? rule.id : undefined;
}

export const messagesOf = (problems: Problem[]) => [
  ...new Set(problems.map(({ message }) => message)),
];

/** Everything but the face of a sketch is asked for in a panel, as there is more to pick from. */
export function pickAgain(step: Step, problems: Problem[], where: string) {
  const { kind, id } = step;
  const rule = kind === "sketch" ? lostRule(where, step) : undefined;
  if (rule !== undefined) {
    if (openSketch()?.id !== id) editSketch(id);
    if (openSketch()?.id !== id) return;
    startTool("pickAgain"); // Puts away what is being drawn.
    pickRuleAgain(rule);
  } else if (isMarker(step))
    editPlaced(
      id,
      problems.flatMap((problem) => lostField(problem, id)),
    );
  else if (isFromSketch(step)) editExtrude(id);
  else if (isRounds(step)) editBlend(id);
  else if (kind === "loft") editLoft(id);
  else if (kind === "shell") editShell(id);
  else if (kind === "thread") editThread(id);
  else if (kind === "array") editArray(id);
  else if (kind === "import" || kind === "mesh") editImport(id);
  else if (kind === "mirror" || isMirrorImage(step)) editMirror(id);
  else if (kind === "insert") editInsert(id);
  else if (kind === "combine") editCombine(id);
  else startPickAgain(where);
}
