import { areasOf } from "@/area/areas";
import { editAreas } from "@/area/mode";
import type { EcadDocument, Sketch, Step } from "@/format";
import { useProblems } from "@/model/open";
import { stepsIn } from "@/model/names";
import { startPickAgain } from "@/model/pickAgain";
import { isIn, type Picked, select, useSelection } from "@/model/selection";
import { EmptyState } from "@/pieces/EmptyState";
import { ListRow } from "@/pieces/ListRow";
import type { Problem } from "@/server/messages";
import { editSketch, startTool } from "@/sketch/mode";
import { editPlane } from "@/plane/mode";
import { useBuilt } from "@/sketch/built";
import { lostIn } from "@/sketch/lost";
import { rulesOf } from "@/sketch/rules";
import { openSketch } from "@/sketch/state";
import { pickRuleAgain } from "@/sketch/pickRule";
import { useCurrentDocument } from "@/state/file";

/** Steps that a selected face, edge or corner is named after. */
const madeBy = (selected: Picked[]) =>
  new Set(
    selected.flatMap(({ kind, name }) => (kind === "step" || kind === "part" ? [] : stepsIn(name))),
  );

const isAt = (problem: Problem, where: string) => `${problem.where}/`.startsWith(`${where}/`);

/** Whether something else has to be picked. A plane can also be on a line, which has no choices. */
const canPickAgain = ({ where, choices }: Problem, step: Step) =>
  step.kind === "extrude"
    ? where.endsWith("/areas") && areasOf(step.sketch).length > 0
    : Boolean(choices?.length) ||
      /\/place\/(?:on|face)$/.test(where) ||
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

/** Opens a step to change it, if it has a panel for that. */
function openerOf({ kind, id }: Step) {
  if (kind === "sketch") return () => editSketch(id);
  return kind === "plane" ? () => editPlane(id) : undefined;
}

/** A plane can be measured from more than a face, so it asks in its own panel. Areas do too. */
function pickAgain(step: Step, where: string) {
  const { kind, id } = step;
  const rule = step.kind === "sketch" ? lostRule(where, step) : undefined;
  if (rule !== undefined) {
    if (openSketch()?.id !== id) editSketch(id);
    if (openSketch()?.id !== id) return;
    startTool("pickAgain"); // Puts away what is being drawn.
    pickRuleAgain(rule);
  } else if (kind === "plane") editPlane(id, true);
  else if (kind === "extrude") editAreas(id);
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
        fix={lost && { name: "Pick again", run: () => pickAgain(step, lost.where) }}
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
