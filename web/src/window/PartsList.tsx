import { memo, type ReactNode, useMemo } from "react";

import type { EcadDocument, Joint, Part, RigidGroup, Step } from "@/format";
import { editRigidGroup } from "@/grouping/mode";
import { isGone, switchOf, turnOn } from "@/hiding/eyes";
import { useEarlierNow, useSeenDocument } from "@/hiding/leftOut";
import { areHidden } from "@/hiding/mode";
import { pointAt, useForgetPointed } from "@/hiding/pointed";
import { unfinishedIn } from "@/hiding/steps";
import { nameOfKind } from "@/joint/choice";
import { editJoint } from "@/joint/mode";
import { showDocument } from "@/leaving/moves";
import { flaggedRows, isWhole, openerOf, selectRow } from "@/list/actions";
import { Eye, Flagged, foldOf, openMenu, Rewording, RowActions } from "@/list/rowParts";
import { RowMenu } from "@/list/RowMenu";
import {
  type FolderKey,
  FOLDERS,
  jointKey,
  jointThing,
  originKey,
  outlineOf,
  partKey,
  partThing,
  rigidGroupKey,
  rigidGroupThing,
  stepKey,
  stepThing,
} from "@/list/rows";
import { useList } from "@/list/state";
import { takeListed } from "@/list/taking";
import { type EyeState, type RowState, useLook } from "@/list/useLook";
import { useProblems } from "@/model/open";
import { isOrigin, ORIGIN_NAMES, originName, originThing, PLANE_NAMES } from "@/model/origin";
import { isIn, type Picked } from "@/model/selection";
import { isMoved } from "@/move/placing";
import { EmptyState } from "@/pieces/EmptyState";
import { ListRow } from "@/pieces/ListRow";
import { Said } from "@/pieces/Said";
import { iconOf } from "@/pieces/stepIcon";
import type { Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { canMove, stayingIn } from "@/state/bodies";
import { usedUp, wholeOf } from "@/state/combining";
import { importedIn } from "@/state/copies";
import { isMarker } from "@/state/edits";
import {
  renameJoint,
  renamePart,
  renameRigidGroup,
  renameStep,
  useCurrentDocument,
} from "@/state/file";
import { messagesOf } from "@/steps/pickAgain";

/* What there is in the document. `steps/StepsPanel.tsx` has how it was made. */

const NONE: Problem[] = [];
/** What stands behind the name of a part that comes from a file. */
const TAGS: Record<string, { text: string; meaning: string }> = {
  STEP: { text: "STEP", meaning: "From a STEP file" },
  STL: { text: "STL", meaning: "A mesh from an STL file" },
  OBJ: { text: "OBJ", meaning: "A mesh from an OBJ file" },
};
const NO_PARTS: ReadonlyMap<string, string> = new Map();

/** What is wrong in the steps of a row, in words. What to do about it is in the Steps panel. */
const inWords = (names: string[]) =>
  `${names.join(", ")} ${names.length === 1 ? "needs" : "need"} a look. The Steps panel says why.`;

/** A sketch, or a plane, axis, point or UCS. */
const StepRow = memo(function StepRow({
  step,
  isFlagged,
  isRenaming,
  isHidden,
  switchedOff,
  ...state
}: RowState & EyeState & { step: Step; isFlagged: boolean }) {
  const { id, name, description } = step;
  const [key, things] = [stepKey(id), [stepThing(step)]];
  useForgetPointed();
  if (isRenaming)
    return (
      <Rewording
        depth={1}
        hasFoldRoom
        name={name}
        description={description ?? ""}
        onKeep={(...typed) => renameStep(id, ...typed)}
      />
    );
  const open = openerOf(step);
  return (
    <ListRow
      {...state}
      depth={1}
      hasFoldRoom
      icon={iconOf(step)}
      name={name}
      description={description}
      flags={isFlagged ? 1 : 0}
      flagged={isFlagged ? inWords([name]) : undefined}
      onClick={(event) => {
        if (event.shiftKey || !takeListed(things[0])) selectRow({ key, things }, event.shiftKey);
      }}
      onPoint={isMarker(step) ? (isOn) => pointAt(isOn ? things[0] : undefined) : undefined}
      onDoubleClick={open}
      onContextMenu={(event) => openMenu(event, { key, things }, "outline")}
      actions={
        <>
          <RowActions name={name} things={things} rowKey={key} list="outline" onEdit={open} />
          <Eye {...{ things, name, switchedOff }} isHidden={isHidden === true} />
        </>
      }
    />
  );
});

/** A field that names what a joint sits on. */
const PLACE =
  /\/(?:places\/item [12](?:\/(?:(?:at|z|x)(?:\/on)?|between\/item [12]))?|sides\/item [12]\/(?:on|at(?:\/on)?|between\/item [12]))$/;

const JointRow = memo(function JointRow({
  joint,
  between,
  isResting,
  problems,
  isRenaming,
  ...state
}: RowState & { joint: Joint; between: string; isResting: boolean; problems: Problem[] }) {
  const { id, name, description } = joint;
  const [key, things] = [jointKey(id), [jointThing(joint)]];
  if (isRenaming)
    return (
      <Rewording
        depth={1}
        hasFoldRoom
        name={name}
        description={description ?? ""}
        onKeep={(...typed) => renameJoint(id, ...typed)}
      />
    );
  const open = () => editJoint(id);
  const lost = problems.flatMap(({ where }) =>
    PLACE.test(where) ? [where.split(`/joints/${id}/`)[1]!] : [],
  );
  return (
    <ListRow
      {...state}
      icon="joint"
      name={name}
      description={description}
      depth={1}
      hasFoldRoom
      detail={`${isResting ? "Off · " : ""}${nameOfKind(joint)} · ${between}`}
      problems={messagesOf(problems)}
      fix={lost.length ? { name: "Pick again", run: () => editJoint(id, lost) } : undefined}
      onClick={(event) => selectRow({ key, things }, event.shiftKey)}
      onDoubleClick={open}
      onContextMenu={(event) => openMenu(event, { key, things }, "outline")}
      actions={<RowActions name={name} things={things} rowKey={key} list="outline" onEdit={open} />}
    />
  );
});

const RigidGroupRow = memo(function RigidGroupRow({
  group,
  holds,
  problems,
  isRenaming,
  ...state
}: RowState & { group: RigidGroup; holds: string; problems: Problem[] }) {
  const { id, name, description } = group;
  const [key, things] = [rigidGroupKey(id), [rigidGroupThing(group)]];
  if (isRenaming)
    return (
      <Rewording
        depth={1}
        hasFoldRoom
        name={name}
        description={description ?? ""}
        onKeep={(...typed) => renameRigidGroup(id, ...typed)}
      />
    );
  const open = () => editRigidGroup(id);
  return (
    <ListRow
      {...state}
      icon="rigidGroup"
      name={name}
      description={description}
      depth={1}
      hasFoldRoom
      detail={holds}
      problems={messagesOf(problems)}
      onClick={(event) => selectRow({ key, things }, event.shiftKey)}
      onDoubleClick={open}
      onContextMenu={(event) => openMenu(event, { key, things }, "outline")}
      actions={<RowActions name={name} things={things} rowKey={key} list="outline" onEdit={open} />}
    />
  );
});

/** As with the steps, it only gets things that stay the same. */
const PartRow = memo(function PartRow({
  part,
  problems,
  wrongSteps,
  isRenaming,
  isStaying,
  importedAs,
  switchedOff,
  ...state
}: RowState & {
  part: Part;
  problems: Problem[];
  /** The names of its steps that have a problem, one on each line. */
  wrongSteps: string;
  /** Which switch of the View menu hides it. */
  switchedOff?: string;
  /** Whether it stays when joints move the others, if that says something here. */
  isStaying: boolean;
  /** The kind of file that it comes from, such as `STL`. */
  importedAs?: string;
}) {
  const { id, name, description } = part;
  const [key, things] = [partKey(id), [partThing(id)]];
  if (isRenaming)
    return (
      <Rewording
        depth={1}
        hasFoldRoom
        name={name}
        description={description ?? ""}
        onKeep={(...typed) => renamePart(id, ...typed)}
      />
    );
  const wrong = wrongSteps ? wrongSteps.split("\n") : [];
  return (
    <ListRow
      {...state}
      depth={1}
      hasFoldRoom
      icon="part"
      name={name}
      description={description}
      tag={importedAs === undefined ? undefined : TAGS[importedAs]}
      marks={[
        ...(isStaying ? [{ icon: "ground" as const, name: "Stays still" }] : []),
        ...(isMoved(part)
          ? [{ icon: "move" as const, name: "Moved from where it was drawn" }]
          : []),
      ]}
      flags={wrong.length}
      flagged={wrong.length ? inWords(wrong) : undefined}
      problems={messagesOf(problems)}
      onClick={(event) => selectRow({ key, things }, event.shiftKey)}
      onDoubleClick={() => useList.setState({ renaming: key, list: "outline" })}
      onContextMenu={(event) => openMenu(event, { key, things }, "outline")}
      actions={
        <>
          <RowActions name={name} things={things} rowKey={key} list="outline" />
          <Eye {...{ things, name, switchedOff }} isHidden={state.isFaint} />
        </>
      }
    />
  );
});

/** Something of the origin. Every document has it, and nobody can change it. */
const OriginRow = memo(function OriginRow({
  of,
  isHidden,
  switchedOff,
  ...state
}: RowState & EyeState & { of: string }) {
  const [key, thing] = [originKey(of), originThing(of)];
  useForgetPointed();
  const name = originName(of);
  return (
    <ListRow
      {...state}
      icon={of === "origin" ? "point" : PLANE_NAMES.includes(of) ? "plane" : "axis"}
      name={name}
      depth={1}
      hasFoldRoom
      onClick={(event) => {
        if (event.shiftKey || !takeListed(thing))
          selectRow({ key, things: [thing] }, event.shiftKey);
      }}
      onPoint={(isOn) => pointAt(isOn ? thing : undefined)}
      onContextMenu={(event) => openMenu(event, { key, things: [thing] }, "outline")}
      actions={
        <>
          <RowActions name={name} things={[thing]} rowKey={key} list="outline" />
          <Eye things={[thing]} {...{ name, switchedOff }} isHidden={isHidden === true} />
        </>
      }
    />
  );
});

/** The row of a folder. It has an eye for all that is in it, if that can be hidden. */
const FolderRow = memo(function FolderRow({
  folder,
  things,
  flags,
  isFolded,
  switchedOff,
  ...state
}: RowState & {
  folder: FolderKey;
  things: Picked[];
  /** How many things in it have a problem. */
  flags: number;
  isFolded: boolean;
  switchedOff?: string;
}) {
  const { name, icon } = FOLDERS[folder];
  const isEmpty = !things.length;
  return (
    <ListRow
      {...state}
      icon={icon}
      name={name}
      isHeading
      flags={isFolded ? flags : 0}
      hasFoldRoom
      fold={isEmpty ? undefined : foldOf(folder, isFolded)}
      onClick={(event) => selectRow({ key: folder, things }, event.shiftKey)}
      onContextMenu={(event) => openMenu(event, { key: folder, things }, "outline")}
      actions={
        !isEmpty && (
          <>
            <RowActions name={name} things={things} rowKey={folder} list="outline" />
            {folder !== "joints" && (
              <Eye {...{ things, name, switchedOff }} isHidden={state.isFaint} />
            )}
          </>
        )
      }
    />
  );
});

/** `seen` is the document without what is made after the marker in the Steps panel. */
function Rows({
  document,
  seen,
  problems,
}: {
  document: EcadDocument;
  seen: EcadDocument;
  problems: Problem[];
}) {
  const outline = outlineOf(seen);
  const { parts, sketches, construction, rows } = outline;
  const look = useLook("outline", seen, rows, problems);
  const { selected, folded, doomed, removal, eyes, wrong, chosen, chosenParts, related } = look;
  const { stateOf, eyeOf, lookOf } = look;
  const { names, staying, steps, wholes } = useMemo(
    () => ({
      names: new Map(document.parts.map(({ id, name }) => [id, name])),
      staying: canMove(document) ? stayingIn(document) : new Set<string>(),
      steps: new Map(seen.steps.map((step) => [step.id, step])),
      wholes: new Map(seen.parts.map(({ id }) => [id, wholeOf(seen, id)])),
    }),
    [document, seen],
  );
  // Joints are about finished parts.
  const leftOut = useEarlierNow()?.leftOut;
  const unfinished = useMemo(
    () => (leftOut ? unfinishedIn(document, leftOut) : new Set<string>()),
    [document, leftOut],
  );
  const isAboutUnfinished = ({ parts: its }: Joint | RigidGroup) =>
    its.some((id) => unfinished.has(id));
  const file = useServer((state) => state.file);
  const imported = useMemo(() => (file ? importedIn(file) : NO_PARTS), [file]);
  const used = usedUp(document);

  /** The part in the list that a step is in by now. */
  const wholeWith = (step: string | undefined) => {
    const part = step === undefined ? undefined : steps.get(step)?.part;
    return part === undefined ? undefined : wholes.get(part);
  };
  // A part stands out for its steps, which are only in the Steps panel.
  const relatedParts = new Set([
    ...[...related, ...chosen].map(wholeWith),
    ...[...chosenParts].map((id) => wholes.get(id)),
  ]);
  const wrongIn = useMemo(() => {
    const found = new Map<string, string[]>();
    for (const { id, name, part, kind } of seen.steps) {
      if (part === undefined || kind === "sketch" || !wrong.has(stepKey(id))) continue;
      const whole = wholes.get(part) ?? part;
      found.set(whole, [...(found.get(whole) ?? []), name]);
    }
    return found;
  }, [seen, wrong, wholes]);

  const isResting = (joint: Joint) => joint.parts.some((part) => used.has(part));
  const namesOf = (ids: string[]) => ids.map((id) => names.get(id) ?? "a part that is gone");

  const folderOf = (folder: FolderKey, content: () => ReactNode) => {
    const things = outline.things[folder];
    if (!things) return null;
    const isFolded = folded.has(folder);
    const inside = rows.filter(({ parent }) => parent === folder);
    const isRelated = (thing: Picked) =>
      isIn(selected, thing) ||
      (thing.kind === "step" && related.has(thing.name)) ||
      (thing.kind === "part" && relatedParts.has(thing.part));
    return (
      <section aria-label={FOLDERS[folder].name} className="mb-1">
        <FolderRow
          {...{ folder, things, isFolded }}
          flags={
            inside.filter(({ key, things: [it] }) => wrong.has(key) || wrongIn.has(it?.part ?? ""))
              .length
          }
          isSelected={isWhole(things, selected)}
          // What stands out inside it can't be seen then.
          isRelated={isFolded && things.some(isRelated)}
          isDoomed={false}
          isFaint={folder !== "joints" && things.length > 0 && areHidden(things, eyes)}
          switchedOff={things[0] && turnOn(switchOf(things[0], eyes))}
          {...stateOf(folder)}
        />
        {!isFolded && content()}
      </section>
    );
  };
  const stepRow = (step: Step) => {
    const key = stepKey(step.id);
    return (
      <StepRow
        key={step.id}
        step={step}
        isFlagged={wrong.has(key)}
        isSelected={chosen.has(step.id)}
        isRelated={related.has(step.id)}
        isDoomed={doomed.has(step.id)}
        {...lookOf(step)}
        {...stateOf(key)}
      />
    );
  };
  const partRow = (part: Part) => {
    const { id } = part;
    const key = partKey(id);
    const thing = partThing(id);
    return (
      <PartRow
        key={id}
        part={part}
        problems={wrong.get(key) ?? NONE}
        wrongSteps={wrongIn.get(id)?.join("\n") ?? ""}
        isSelected={chosenParts.has(id)}
        isRelated={relatedParts.has(id)}
        isDoomed={removal?.parts.includes(id) ?? false}
        isStaying={staying.has(id)}
        isFaint={isGone(thing, eyes)}
        switchedOff={turnOn(switchOf(thing, eyes))}
        importedAs={imported.get(id)}
        {...stateOf(key)}
      />
    );
  };

  return (
    <div data-list="outline">
      {folderOf("origin", () =>
        ORIGIN_NAMES.map((name) => (
          <OriginRow
            key={name}
            of={name}
            isSelected={selected.some((it) => isOrigin(it) && it.name === name)}
            isRelated={false}
            isDoomed={false}
            {...eyeOf(originThing(name), true)}
            {...stateOf(originKey(name))}
          />
        )),
      )}
      {folderOf("parts", () => parts.map(partRow))}
      {folderOf("sketches", () => sketches.map(stepRow))}
      {folderOf("construction", () => construction.map(stepRow))}
      {folderOf("joints", () => (
        <>
          {document.joints.map((joint) => (
            <JointRow
              key={joint.id}
              joint={joint}
              between={namesOf(joint.parts).join(" and ")}
              isResting={isResting(joint)}
              problems={wrong.get(jointKey(joint.id)) ?? NONE}
              isSelected={isIn(selected, jointThing(joint))}
              isRelated={joint.parts.some((id) => chosenParts.has(id))}
              isDoomed={removal?.joints.includes(joint.id) ?? false}
              isFaint={isAboutUnfinished(joint)}
              {...stateOf(jointKey(joint.id))}
            />
          ))}
          {document.rigid_groups?.map((group) => (
            <RigidGroupRow
              key={group.id}
              group={group}
              holds={
                (group.parts.filter((id) => !used.has(id)).length < 2 &&
                group.parts.some((id) => used.has(id))
                  ? "Off · "
                  : "") + namesOf(group.parts).join(", ")
              }
              problems={wrong.get(rigidGroupKey(group.id)) ?? NONE}
              isSelected={isIn(selected, rigidGroupThing(group))}
              isRelated={group.parts.some((id) => chosenParts.has(id))}
              isDoomed={removal?.groups.includes(group.id) ?? false}
              isFaint={isAboutUnfinished(group)}
              {...stateOf(rigidGroupKey(group.id))}
            />
          ))}
        </>
      ))}
      <Flagged rows={flaggedRows(document, seen, problems)} />
      <RowMenu list="outline" />
    </div>
  );
}

/** The documents by what a problem's `where` can start with. */
function byPlace(documents: EcadDocument[]) {
  return new Map<string, EcadDocument>(
    documents.flatMap((document) => [
      [`documents/${document.id}`, document] as const,
      ...document.parts.map(({ id }) => [`parts/${id}`, document] as const),
    ]),
  );
}

/** What a problem in another document is about, by the name that it has there. */
function namesIn(document: EcadDocument) {
  const { id, parts, steps, joints, rigid_groups: groups = [] } = document;
  return new Map<string, string>([
    ...parts.map((part) => [`parts/${part.id}`, part.name] as const),
    ...parts.map((part) => [`documents/${id}/parts/${part.id}`, part.name] as const),
    ...steps.map((step) => [`documents/${id}/steps/${step.id}`, step.name] as const),
    ...joints.map((joint) => [`documents/${id}/joints/${joint.id}`, joint.name] as const),
    ...groups.map((group) => [`documents/${id}/rigid_groups/${group.id}`, group.name] as const),
  ]);
}

/** The part, step or joint that a problem is about, without the field in it. */
function thingOf({ where }: Pick<Problem, "where">) {
  const path = where.split("/");
  return path.slice(0, path[0] === "parts" ? 2 : 4).join("/");
}

/** What is wrong in a document that isn't open. A click goes there, where its rows show it. */
function ProblemsIn({ document, problems }: { document: EcadDocument; problems: Problem[] }) {
  const names = namesIn(document);
  const lines = new Set(
    problems.map((problem) => {
      const name = names.get(thingOf(problem));
      return name === undefined ? problem.message : `${name}: ${problem.message}`;
    }),
  );
  return (
    <button
      type="button"
      className="-mx-2 mb-1.5 block w-[calc(100%+1rem)] rounded-control px-2 py-1 text-left hover:bg-raised"
      onClick={() => showDocument(document)}
    >
      <span className="block text-link">In {document.name}</span>
      {[...lines].map((line) => (
        <span key={line} className="block text-error-text">
          <Said text={line} document={document} />
        </span>
      ))}
    </button>
  );
}

/** Problems that no row in the list can show, with where they are. */
function OtherProblems({ document, problems }: { document?: EcadDocument; problems: Problem[] }) {
  const documents = useServer((state) => state.file?.documents);
  const homes = useMemo(() => byPlace(documents ?? []), [documents]);
  const used = document && usedUp(document);
  const pieces = new Map(
    document?.parts.flatMap(({ id, name }) => (used?.has(id) ? [[`parts/${id}`, name]] : [])),
  );
  const here = new Set([
    ...(document?.steps.map(({ id }) => `documents/${document.id}/steps/${id}`) ?? []),
    ...(document?.parts.flatMap(({ id }) => (used?.has(id) ? [] : `parts/${id}`)) ?? []),
    ...(document?.joints.map(({ id }) => `documents/${document.id}/joints/${id}`) ?? []),
    ...(document?.rigid_groups?.map(({ id }) => `documents/${document.id}/rigid_groups/${id}`) ??
      []),
  ]);
  const others: Problem[] = [];
  const elsewhere = new Map<EcadDocument, Problem[]>();
  for (const problem of problems) {
    const [first, second] = problem.where.split("/");
    const home = homes.get(`${first}/${second}`);
    if (home && home.id !== document?.id)
      elsewhere.set(home, [...(elsewhere.get(home) ?? []), problem]);
    // Without a home, its document or part was just deleted, and the rebuild will leave it out.
    else if ((home || (first !== "documents" && first !== "parts")) && !here.has(thingOf(problem)))
      others.push(problem);
  }
  if (!others.length && !elsewhere.size) return null;
  return (
    <section aria-label="Other problems" className="px-2 py-1.5 text-small">
      {others.map(({ where, place = pieces.get(thingOf({ where })), message }) => (
        <p key={`${where} ${message}`} className="mb-1.5">
          {place && <span className="block text-muted">{place}</span>}
          <span className="text-error-text">
            <Said text={message} />
          </span>
        </p>
      ))}
      {[...elsewhere].map(([home, found]) => (
        <ProblemsIn key={home.id} document={home} problems={found} />
      ))}
    </section>
  );
}

/** What is in the open document: its parts, sketches, construction and joints. */
export function PartsList() {
  const document = useCurrentDocument();
  const seen = useSeenDocument();
  const problems = useProblems();
  const isEmpty = !document?.parts.length && !document?.steps.length;
  return (
    <div className="px-2 pb-2">
      <OtherProblems document={document} problems={problems} />
      {document && seen && <Rows {...{ document, seen, problems }} />}
      {isEmpty && (
        <EmptyState title="No parts yet">
          Parts and sketches will be listed here. The Steps panel shows how they are made.
        </EmptyState>
      )}
    </div>
  );
}
