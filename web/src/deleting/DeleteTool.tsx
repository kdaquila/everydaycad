import { type ReactNode, useEffect, useRef } from "react";

import type { EcadDocument, Step } from "@/format";
import { jointOf, linkOf, stepOf } from "@/model/effects";
import { Icon } from "@/pieces/Icon";
import { iconOf } from "@/pieces/stepIcon";
import { ToolPanel } from "@/pieces/ToolPanel";
import type { Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";

import { cancelDeleting, finishDeleting, setWithDependents } from "./mode";
import { type Deletion, useDeleting } from "./state";
import { isAskedOne, partsBack, whatGoes } from "./words";

function Things({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="mb-0.5 text-small text-muted">{title}</h3>
      <ul>{children}</ul>
    </section>
  );
}

/** A step, with the part it is in if that says something. */
function StepLine({
  step,
  document,
  why,
  isElsewhere,
}: {
  step: Step;
  document: EcadDocument;
  why?: string;
  /** In another document, that says more than the part. */
  isElsewhere?: boolean;
}) {
  const part = isElsewhere
    ? document.name
    : document.parts.find(({ id }) => id === step.part)?.name;
  return (
    <li className="flex gap-2 py-0.5">
      <Icon name={iconOf(step)} />
      <span className="min-w-0 wrap-anywhere">
        {step.name}
        {part && <span className="text-small text-muted"> in {part}</span>}
        {why && <span className="block text-small text-error-text">{why}</span>}
      </span>
    </li>
  );
}

function JointLine({
  name,
  why,
  icon = "joint",
}: {
  name: string;
  why?: string;
  icon?: "joint" | "rigidGroup" | "link";
}) {
  return (
    <li className="flex gap-2 py-0.5">
      <Icon name={icon} />
      <span className="min-w-0 wrap-anywhere">
        {name}
        {why && <span className="block text-small text-error-text">{why}</span>}
      </span>
    </li>
  );
}

/** What a problem is about, with its document, such as documents/lid/joints/hinge. */
const pathOf = ({ where }: Problem) => where.split("/", 4).join("/");

/** A joint names a face up to three times, and says the same about each. */
const onceForEachJoint = (problems: Problem[]) =>
  problems.filter((problem, index) => {
    if (jointOf(problem) === undefined) return true;
    const joint = pathOf(problem);
    return problems.findIndex((each) => pathOf(each) === joint) === index;
  });

function Choice({
  isOn,
  name,
  help,
  onPick,
}: {
  isOn: boolean;
  name: string;
  help: string;
  onPick: () => void;
}) {
  return (
    <label className="block rounded-control px-2 py-1 hover:bg-raised has-checked:bg-selected-row has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-focus">
      <input type="radio" name="dependents" className="sr-only" checked={isOn} onChange={onPick} />
      {name}
      <span className="block text-small text-muted">{help}</span>
    </label>
  );
}

/** The copies in other documents, with what else goes along there. */
function Copies({ copies, documents }: Pick<Deletion, "copies"> & { documents: EcadDocument[] }) {
  const lines = copies.flatMap(({ documentId, removal }) => {
    const home = documents.find(({ id }) => id === documentId);
    const parts = home?.parts.filter(({ id }) => removal.parts.includes(id)) ?? [];
    const joints = home?.joints.filter(({ id }) => removal.joints.includes(id)) ?? [];
    const groups = home?.rigid_groups?.filter(({ id }) => removal.groups.includes(id)) ?? [];
    const links = home?.links?.filter(({ id }) => removal.links.includes(id)) ?? [];
    const steps = home?.steps.filter(({ id }) => removal.dependents.includes(id)) ?? [];
    return [
      ...parts.map(({ id, name }) => ({ id, name, icon: "part" as const, home })),
      ...steps.map((step) => ({ id: step.id, name: step.name, icon: iconOf(step), home })),
      ...joints.map((joint) => ({ id: joint.id, name: joint.name, icon: "joint" as const, home })),
      ...groups.map(({ id, name }) => ({ id, name, icon: "rigidGroup" as const, home })),
      ...links.map(({ id, name }) => ({ id, name, icon: "link" as const, home })),
    ];
  });
  if (!lines.length) return null;
  return (
    <Things title="Copies in other documents">
      {lines.map(({ id, name, icon, home }) => (
        <li key={`${icon} ${id}`} className="flex gap-2 py-0.5">
          <Icon name={icon} />
          <span className="min-w-0 wrap-anywhere">
            {name}
            <span className="text-small text-muted"> in {home?.name}</span>
          </span>
        </li>
      ))}
    </Things>
  );
}

function Panel({ deletion, document }: { deletion: Deletion; document: EcadDocument }) {
  const { asked, removal, copies, withDependents, effects, unknown } = deletion;
  const documents = useServer((state) => state.file?.documents) ?? [];
  const body = useRef<HTMLDivElement>(null);
  const isChoice = removal.dependents.length > 0 || copies.length > 0;
  useEffect(() => {
    // Enter is for the panel now, and not for the row in the list that had the focus.
    if (!isChoice) body.current?.focus();
  }, [isChoice]);
  const steps = new Map(document.steps.map((step) => [step.id, step]));
  const lines = (ids: string[]) =>
    ids.flatMap((id) => {
      const step = steps.get(id);
      return step ? [<StepLine key={id} step={step} document={document} />] : [];
    });
  const isOne = isAskedOne(deletion);
  const [it, needs] = isOne ? ["it", "Built on it"] : ["them", "Built on them"];
  // Those that stay have a problem by themselves, and are named already.
  const named = new Set([
    ...removal.dependents,
    ...documents.flatMap(({ id, steps: there }) => {
      const gone = copies.find(({ documentId }) => documentId === id)?.removal.parts ?? [];
      return there.flatMap((step) =>
        step.kind === "insert" && gone.includes(step.part) ? [step.id] : [],
      );
    }),
  ]);
  const loose = new Set(
    copies.flatMap(({ documentId, removal: there }) =>
      there.joints.map((id) => `documents/${documentId}/joints/${id}`),
    ),
  );
  const isNamed = (problem: Problem) =>
    named.has(stepOf(problem) ?? "") || loose.has(pathOf(problem));
  const broken = onceForEachJoint(effects?.broken.filter((problem) => !isNamed(problem)) ?? []);
  const joints = document.joints.filter(
    ({ id }) => removal.joints.includes(id) && !asked.joints.includes(id),
  );
  const groups =
    document.rigid_groups?.filter(
      ({ id }) => removal.groups.includes(id) && !asked.groups.includes(id),
    ) ?? [];
  const links =
    document.links?.filter(({ id }) => removal.links.includes(id) && !asked.links.includes(id)) ??
    [];
  const notes = document.notes?.filter(({ id }) => removal.notes.includes(id)) ?? [];
  const parts = document.parts.filter(({ id }) => effects?.reshaped.includes(id));
  const back = partsBack(deletion, document);
  return (
    <div
      ref={body}
      tabIndex={-1}
      className="-mx-2 flex max-h-[60vh] flex-col gap-2.5 overflow-y-auto px-2 outline-none"
    >
      {isChoice && (
        <>
          {removal.dependents.length > 0 && (
            <Things title={needs}>{lines(removal.dependents)}</Things>
          )}
          <Copies copies={copies} documents={documents} />
          <fieldset aria-label={`What to do with what needs ${it}`} className="-mx-2">
            <Choice
              isOn={withDependents}
              name="Delete all of it"
              help="Ctrl+Z brings it back."
              onPick={() => setWithDependents(true)}
            />
            <Choice
              isOn={!withDependents}
              name={removal.dependents.length ? "Keep what is built on it" : "Keep the copies"}
              help={
                copies.length
                  ? "Each of these gets a mark in the list until you pick something else for it."
                  : "Each of these will ask for something else to be on."
              }
              onPick={() => setWithDependents(false)}
            />
          </fieldset>
        </>
      )}
      {broken.length > 0 && (
        <Things title="Won't work any more">
          {broken.map((problem) => {
            const { where, message } = problem;
            const home = documents.find(({ id }) => id === where.split("/")[1]) ?? document;
            const joint = home.joints.find(({ id }) => id === jointOf(problem));
            if (joint)
              return <JointLine key={where} name={joint.name} why={message} icon={"joint"} />;
            const link = home.links?.find(({ id }) => id === linkOf(problem));
            if (link) return <JointLine key={where} name={link.name} why={message} icon="link" />;
            const step = home.steps.find(({ id }) => id === stepOf(problem));
            return step ? (
              <StepLine
                key={where}
                step={step}
                document={home}
                why={message}
                isElsewhere={home.id !== document.id}
              />
            ) : (
              <li key={where} className="text-small text-error-text">
                {message}
              </li>
            );
          })}
        </Things>
      )}
      {joints.length + groups.length + links.length + notes.length > 0 && (
        <Things title="Goes too">
          {joints.map((joint) => (
            <JointLine key={joint.id} name={joint.name} icon={"joint"} />
          ))}
          {groups.map(({ id, name }) => (
            <JointLine key={`group ${id}`} name={name} icon="rigidGroup" />
          ))}
          {links.map(({ id, name }) => (
            <JointLine key={`link ${id}`} name={name} icon="link" />
          ))}
          {notes.map(({ id, text }) => (
            <li key={id} className="flex gap-2 py-0.5">
              <Icon name="note" /> <span className="truncate">{text}</span>
            </li>
          ))}
        </Things>
      )}
      {back.length > 0 && (
        <Things title="Parts of their own again">
          {document.parts
            .filter(({ id }) => back.includes(id))
            .map(({ id, name }) => (
              <li key={id} className="flex gap-2 py-0.5">
                <Icon name="part" /> {name}
              </li>
            ))}
        </Things>
      )}
      {effects && effects.moved.length > 0 && (
        <Things title="Will move">{lines(effects.moved)}</Things>
      )}
      {parts.length > 0 && (
        <Things title="Will change shape">
          {parts.map(({ id, name }) => (
            <li key={id} className="flex gap-2 py-0.5">
              <Icon name="part" /> {name}
            </li>
          ))}
        </Things>
      )}
      {removal.freed.length > 0 && (
        <Things title="Stays, as other parts use it">{lines(removal.freed)}</Things>
      )}
      {!effects && (
        <p className="text-small text-muted">{unknown ?? "Checking what else this changes…"}</p>
      )}
    </div>
  );
}

/** Names all that has to do with what is about to be deleted. It lights up in the view meanwhile. */
export function DeleteTool() {
  const deletion = useDeleting((state) => state.deletion);
  const document = useCurrentDocument();
  if (!deletion?.isShown || !document) return null;
  return (
    <ToolPanel
      title={`Delete ${whatGoes(deletion, document)}`}
      onOk={finishDeleting}
      onCancel={cancelDeleting}
    >
      <Panel deletion={deletion} document={document} />
    </ToolPanel>
  );
}
