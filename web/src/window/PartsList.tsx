import { areasOf } from "@/area/areas";
import { editBlend } from "@/blend/mode";
import { editExtrude } from "@/extrude/mode";
import type { EcadDocument, Sketch, Step } from "@/format";
import { useProblems } from "@/model/open";
import { stepsIn } from "@/model/names";
import { startPickAgain } from "@/model/pickAgain";
import { isIn, type Picked, select, useSelection } from "@/model/selection";
import { EmptyState } from "@/pieces/EmptyState";
import { ListRow } from "@/pieces/ListRow";
import type { Problem } from "@/server/messages";
import { editSketch, startTool } from "@/sketch/mode";
import { editPlaced } from "@/plane/mode";
import { useBuilt } from "@/sketch/built";
import { lostIn } from "@/sketch/lost";
import { rulesOf } from "@/sketch/rules";
import { openSketch } from "@/sketch/state";
import { pickRuleAgain } from "@/sketch/pickRule";
import { isMarker } from "@/state/edits";
import { useCurrentDocument } from "@/state/file";

/** Steps that a selected face, edge or corner is named after. */
const madeBy = (selected: Picked[]) =>
  new Set(
    selected.flatMap(({ kind, name }) => (kind === "step" || kind === "part" ? [] : stepsIn(name))),
  );

const isAt = (problem: Problem, where: string) => `${problem.where}/`.startsWith(`${where}/`);

/** A field that names what a plane, axis, point or UCS is measured from. */
const LOST = /\/place\/(?:(?:.+\/)?(?:on|face|item \d+)|through|z|x)$/;

/** That field, if the problem is about this step. */
function lostField({ where }: Problem, id: string) {
  const [, field] = where.split(`/steps/${id}/place/`);
  return field !== undefined && LOST.test(where) ? [field] : [];
}

/** Whether something else has to be picked. Planes, axes and points can lose more than a face. */
const canPickAgain = ({ where, choices }: Problem, step: Step) =>
  step.kind === "extrude"
    ? where.endsWith("/extent/face") ||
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

const messagesAt = (problems: Problem[], where: string) => [
  ...new Set(problems.filter((problem) => isAt(problem, where)).map(({ message }) => message)),
];

const isRounds = ({ kind }: Step) => kind === "fillet" || kind === "chamfer";

/** Opens a step to change it, if it has a panel for that. */
function openerOf(step: Step) {
  const { kind, id } = step;
  if (kind === "sketch") return () => editSketch(id);
  if (isMarker(step)) return () => editPlaced(id);
  if (isRounds(step)) return () => editBlend(id);
  return kind === "extrude" ? () => editExtrude(id) : undefined;
}

/** Everything but the face of a sketch is asked for in a panel, as there is more to pick from. */
function pickAgain(step: Step, problems: Problem[], where: string) {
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
  else if (kind === "extrude") editExtrude(id);
  else if (isRounds(step)) editBlend(id);
  else startPickAgain(where);
}

function Rows({ document, problems }: { document: EcadDocument; problems: Problem[] }) {
  const selected = useSelection((state) => state.selected);
  useBuilt(); // For the areas there are.
  const makers = madeBy(selected);
  const row = (step: Step) => {
    const thing: Picked = { kind: "step", part: step.part ?? "", name: step.id };
    const where = `documents/${document.id}/steps/${step.id}`;
    const lost = problems.find((problem) => canPickAgain(problem, step) && isAt(problem, where));
    return (
      <ListRow
        key={step.id}
        icon={step.kind === "extrude" && step.operation === "cut" ? "hole" : step.kind}
        name={step.name}
        isInside
        isSelected={isIn(selected, thing)}
        isRelated={makers.has(step.id)}
        problems={messagesAt(problems, where)}
        fix={lost && { name: "Pick again", run: () => pickAgain(step, problems, lost.where) }}
        onClick={(event) => select(thing, event.shiftKey)}
        onDoubleClick={openerOf(step)}
      />
    );
  };

  const loose = document.steps.filter(
    (step) => !document.parts.some((part) => part.id === step.part),
  );
  return (
    <>
      {document.parts.map((part) => {
        const thing: Picked = { kind: "part", part: part.id, name: "" };
        const steps = document.steps.filter((step) => step.part === part.id);
        return (
          <section key={part.id} aria-label={part.name} className="mb-2">
            <ListRow
              icon="part"
              name={part.name}
              isHeading
              isSelected={isIn(selected, thing)}
              problems={messagesAt(problems, `parts/${part.id}`)}
              onClick={(event) => select(thing, event.shiftKey)}
            />
            {steps.map(row)}
            {!steps.length && <p className="px-9 py-1 text-small text-muted">No steps yet</p>}
          </section>
        );
      })}
      {loose.length > 0 && (
        <section aria-label="Not in a part">
          <h3 className="px-2 py-1.5 text-small text-muted">Not in a part</h3>
          {loose.map(row)}
        </section>
      )}
    </>
  );
}

/** Problems that no row in the list can show, with where they are. */
function OtherProblems({ document, problems }: { document?: EcadDocument; problems: Problem[] }) {
  const here = [
    ...(document?.steps.map(({ id }) => `documents/${document.id}/steps/${id}`) ?? []),
    ...(document?.parts.map(({ id }) => `parts/${id}`) ?? []),
    // The list of notes shows these.
    ...(document?.notes?.map(({ id }) => `documents/${document.id}/notes/${id}`) ?? []),
  ];
  const others = problems.filter((problem) => !here.some((where) => isAt(problem, where)));
  if (!others.length) return null;
  return (
    <section aria-label="Other problems" className="px-2 py-1.5 text-small">
      {others.map(({ where, message }) => (
        <p key={`${where} ${message}`} className="mb-1.5">
          {where && (
            <span className="block text-muted">{where.split("/").slice(-2).join(" ")}</span>
          )}
          <span className="text-error-text">{message}</span>
        </p>
      ))}
    </section>
  );
}

/** The parts of the open document, each with the steps that make it. */
export function PartsList() {
  const document = useCurrentDocument();
  const problems = useProblems();
  const isEmpty = !document?.parts.length && !document?.steps.length;
  return (
    <div className="px-2 pb-2">
      <OtherProblems document={document} problems={problems} />
      {isEmpty || !document ? (
        <EmptyState title="No parts yet">
          Parts and the steps that make them will be listed here.
        </EmptyState>
      ) : (
        <Rows document={document} problems={problems} />
      )}
    </div>
  );
}
