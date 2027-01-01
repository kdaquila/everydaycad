import { cn } from "cn";
import {
  type ComponentProps,
  Fragment,
  memo,
  type MouseEvent,
  useEffect,
  useMemo,
  useRef,
} from "react";

import { isMoved } from "@/move/placing";
import { editCombine } from "@/combining/mode";
import { usedUp } from "@/state/combining";
import { areasOf } from "@/area/areas";
import { editBlend } from "@/blend/mode";
import { editLoft } from "@/loft/mode";
import { editArray } from "@/array/mode";
import { editShell } from "@/shell/mode";
import { editThread } from "@/thread/mode";
import { Button } from "@/components/ui/button";
import { useDeleting } from "@/deleting/state";
import { pieceAt, targetField } from "@/extrude/choices";
import { editExtrude } from "@/extrude/mode";
import type { EcadDocument, Joint, Part, RigidGroup, Sketch, Step } from "@/format";
import { editRigidGroup } from "@/grouping/mode";
import { nameOfKind } from "@/joint/choice";
import { editJoint } from "@/joint/mode";
import {
  cursorIn,
  flaggedRows,
  isWhole,
  nextProblem,
  isRounds,
  openerOf,
  renameGroup,
  selectRow,
  showMenu,
  stopRename,
  unfoldUsed,
} from "@/list/actions";
import { RowMenu } from "@/list/RowMenu";
import {
  alsoUsedBy,
  canFold,
  type Group,
  jointKey,
  jointThing,
  keysIn,
  keysUnder,
  partKey,
  ORIGIN,
  originKey,
  partThing,
  REFERENCE,
  referenceThings,
  rigidGroupKey,
  rigidGroupThing,
  type Row,
  rowsOf,
  type Section,
  sectionsOf,
  SKETCHES,
  sketchThings,
  stepKey,
  stepThing,
  usersIn,
} from "@/list/rows";
import { setFolded, useList } from "@/list/state";
import { showDocument } from "@/leaving/moves";
import { jointOf, rigidGroupOf, stepOf } from "@/model/effects";
import { hasEye, hidesAlone, isGone, switchOf, turnOn, useEyes, whyNotStep } from "@/hiding/eyes";
import { restOn } from "@/hiding/keepUp";
import { areHidden, switchHidden, whyNotSwitch } from "@/hiding/mode";
import { pointAt, useForgetPointed } from "@/hiding/pointed";
import { ORIGIN_NAMES, isOrigin, originName, originThing, PLANE_NAMES } from "@/model/origin";
import { takeListed, useWhyNot } from "@/list/taking";
import { stepsIn } from "@/model/names";
import { useNote, useProblems } from "@/model/open";
import { startPickAgain } from "@/model/pickAgain";
import { editImport } from "@/importing/mode";
import { editInsert } from "@/inserting/mode";
import { editMirror } from "@/mirror/mode";
import { isIn, type Picked, useSelection } from "@/model/selection";
import { EmptyState } from "@/pieces/EmptyState";
import { Icon, type IconName } from "@/pieces/Icon";
import { indentOf, ListRow } from "@/pieces/ListRow";
import { RenameField } from "@/pieces/RenameField";
import { iconOf } from "@/pieces/stepIcon";
import { editPlaced } from "@/plane/mode";
import type { Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { lostIn } from "@/sketch/lost";
import { editSketch, startTool } from "@/sketch/mode";
import { pickRuleAgain } from "@/sketch/pickRule";
import { rulesOf } from "@/sketch/rules";
import { openSketch } from "@/sketch/state";
import { importedIn } from "@/state/copies";
import { isFromSketch, isMarker } from "@/state/edits";
import { canMove, stayingIn } from "@/state/bodies";
import {
  renameJoint,
  renamePart,
  renameRigidGroup,
  renameStep,
  useCurrentDocument,
} from "@/state/file";
import { isMirrorImage } from "@/state/repeating";
import { isShown, say, useWindow } from "@/state/window";
import { Said } from "@/pieces/Said";

/** Steps that a selected face, edge or corner is named after. */
const madeBy = (selected: Picked[]) =>
  selected.flatMap(({ kind, name }) =>
    kind === "face" || kind === "edge" || kind === "corner" ? stepsIn(name) : [],
  );

/** A field that names what a plane, axis, point or UCS is measured from. */
const LOST = /\/place\/(?:(?:.+\/)?(?:on|face|item \d+)|through|z|x)$/;

/** That field, if the problem is about this step. */
function lostField({ where }: Problem, id: string) {
  const [, field] = where.split(`/steps/${id}/place/`);
  return field !== undefined && LOST.test(where) ? [field] : [];
}

/** Whether something else has to be picked. Planes, axes and points can lose more than a face. */
const canPickAgain = ({ where, choices }: Problem, step: Step) =>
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

const messagesOf = (problems: Problem[]) => [...new Set(problems.map(({ message }) => message))];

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

const NONE: Problem[] = [];
/** What stands behind the name of a part that comes from a file. */
const TAGS: Record<string, { text: string; meaning: string }> = {
  STEP: { text: "STEP", meaning: "From a STEP file" },
  STL: { text: "STL", meaning: "A mesh from an STL file" },
  OBJ: { text: "OBJ", meaning: "A mesh from an OBJ file" },
};
const NO_PARTS: ReadonlyMap<string, string> = new Map();

/** Things by the step, joint or part that they are about, so that no row has to look through all of them. */
function byOwner(problems: Problem[]) {
  const found = new Map<string, Problem[]>();
  for (const problem of problems) {
    const step = stepOf(problem);
    const part = /^parts\/([^/]+)/.exec(problem.where)?.[1];
    const joint = jointOf(problem);
    const group = rigidGroupOf(problem);
    const key =
      group !== undefined
        ? rigidGroupKey(group)
        : step !== undefined
          ? stepKey(step)
          : joint !== undefined
            ? jointKey(joint)
            : part !== undefined && partKey(part);
    if (key) found.set(key, [...(found.get(key) ?? []), problem]);
  }
  return found;
}

/** Shows the menu of a row at the mouse, or under what was used to ask for it. */
function openMenu(event: MouseEvent, key: string, things: Picked[]) {
  event.preventDefault();
  // The menu key and the button have no place of their own.
  const box = event.currentTarget.getBoundingClientRect();
  const isAtMouse = event.type === "contextmenu" && event.clientX + event.clientY > 0;
  const [x, y] = isAtMouse ? [event.clientX, event.clientY] : [box.left, box.bottom];
  showMenu({ key, things }, x, y);
}

/**
 * Takes things out of the 3D view, and shows them again. For what is hidden it is always there. It is the
 * last one in every row, so that all of them are in one column.
 */
function Eye({
  things,
  name,
  isHidden,
  switchedOff,
  meaning,
}: {
  things: Picked[];
  name: string;
  isHidden: boolean;
  /** What hides it, whatever this eye says, such as a switch in the view options. */
  switchedOff?: string;
  /** What it does, if that is more than its name says. */
  meaning?: string;
}) {
  const label = `${isHidden ? "Show" : "Hide"} ${name}`;
  return (
    <Button
      size="icon"
      tabIndex={-1}
      aria-label={label}
      aria-disabled={switchedOff !== undefined}
      title={switchedOff ?? meaning ?? label}
      className={cn(
        "aria-disabled:text-unavailable aria-disabled:hover:bg-transparent",
        !isHidden && "hidden group-hover/row:inline-flex",
      )}
      onClick={() => {
        const problem = whyNotSwitch(things);
        if (problem) say(problem);
        else switchHidden(things);
      }}
    >
      <Icon name={isHidden ? "hidden" : "shown"} />
    </Button>
  );
}

/** They only show up under the mouse and on the selected row, as in the mockup. */
function RowActions({
  name,
  things,
  rowKey,
  onEdit,
}: {
  name: string;
  things: Picked[];
  rowKey: string;
  onEdit?: () => void;
}) {
  return (
    <span className="hidden shrink-0 group-hover/row:flex has-focus-visible:flex">
      {onEdit && (
        <Button
          variant="link"
          tabIndex={-1}
          // In a narrow list, or deep in it, the name needs that room. A double click does the same.
          className="px-1 @max-[10rem]/row:hidden"
          aria-label={`Edit ${name}`}
          onClick={onEdit}
        >
          Edit
        </Button>
      )}
      <Button
        size="icon"
        tabIndex={-1}
        // A right click does the same.
        className="@max-[7rem]/row:hidden"
        aria-haspopup="menu"
        aria-label={`Options for ${name}`}
        onClick={(event) => openMenu(event, rowKey, things)}
      >
        <Icon name="more" />
      </Button>
    </span>
  );
}

/** Where a row starts. All rows of one list have the same. */
interface Place {
  depth: number;
  /** Whether any row of that list can fold. */
  hasFoldRoom: boolean;
}

interface RowState {
  isSelected: boolean;
  isRelated: boolean;
  isDoomed: boolean;
  /** Whether it was taken out of the 3D view, or the open tool has no use for it. */
  isFaint: boolean;
  isCurrent: boolean;
  isAt: boolean;
  isRenaming: boolean;
}

/** What only some steps have. */
interface StepState {
  /** Whether its eye is closed. Nothing for a step that has no eye. */
  isHidden?: boolean;
  /** Why the open tool can't use it. */
  whyNot?: string;
  /** Which switch of the view options hides it. */
  switchedOff?: string;
  /** Nothing if no parts are listed inside it. */
  isFolded?: boolean;
  /** How many things in those have a problem, while they are folded away. */
  flags?: number;
}

/** Everything it is given stays the same object while nothing about this step changes. */
const StepRow = memo(function StepRow({
  problems,
  ...rest
}: RowState & StepState & Place & { step: Step; problems: Problem[]; detail?: string }) {
  if (problems.length) return <FlaggedRow {...{ problems, ...rest }} />;
  return <PlainRow {...rest} />;
});

/** The name of a row and its description, if it can have one, both ready to change. */
function Rewording({
  depth = 0,
  hasFoldRoom,
  ...props
}: Omit<ComponentProps<typeof RenameField>, "onClose" | "isDescribing"> & Partial<Place>) {
  const isDescribing = useList((state) => state.isDescribing);
  return (
    <div style={{ paddingLeft: indentOf(depth, hasFoldRoom) }}>
      <RenameField {...props} isDescribing={isDescribing} onClose={stopRename} />
    </div>
  );
}

/** The button that folds a row, if there is anything in it. */
const foldOf = (key: string, isFolded?: boolean) =>
  isFolded === undefined ? undefined : { isFolded, onFold: () => setFolded([key], !isFolded) };

function PlainRow({
  step,
  isRenaming,
  problems,
  fix,
  isHidden,
  switchedOff,
  isFolded,
  depth,
  hasFoldRoom,
  ...rest
}: RowState &
  StepState &
  Place & {
    step: Step;
    detail?: string;
    problems?: string[];
    fix?: { name: string; run: () => void };
  }) {
  const [key, things] = [stepKey(step.id), [stepThing(step)]];
  useForgetPointed();
  const note = useNote(step.id);
  if (isRenaming)
    return (
      <Rewording
        name={step.name}
        description={step.description ?? ""}
        {...{ depth, hasFoldRoom }}
        onKeep={(...typed) => renameStep(step.id, ...typed)}
      />
    );
  const open = openerOf(step);
  return (
    <ListRow
      {...rest}
      {...{ depth, hasFoldRoom }}
      fold={foldOf(key, isFolded)}
      icon={iconOf(step)}
      name={step.name}
      description={step.description}
      problems={problems}
      note={problems ? undefined : note}
      fix={fix}
      onClick={(event) => {
        if (event.shiftKey || !takeListed(things[0])) selectRow({ key, things }, event.shiftKey);
      }}
      onPoint={
        isMarker(step)
          ? (isOn) => pointAt(isOn ? things[0] : undefined)
          : hidesAlone(step)
            ? undefined
            : (isOn) => restOn(isOn ? step.id : undefined)
      }
      onDoubleClick={open}
      onContextMenu={(event) => openMenu(event, key, things)}
      actions={
        <>
          <RowActions name={step.name} things={things} rowKey={key} onEdit={open} />
          {isHidden !== undefined && (
            <Eye
              {...{ things, isHidden, switchedOff }}
              name={step.name}
              meaning={
                hidesAlone(step)
                  ? undefined
                  : isHidden
                    ? `Show the part up to ${step.name}`
                    : `Leave out ${step.name} and all later steps of the part`
              }
            />
          )}
        </>
      }
    />
  );
}

/** Only these have to know which areas there are to pick from. */
function FlaggedRow({
  step,
  problems,
  ...rest
}: RowState & StepState & Place & { step: Step; problems: Problem[]; detail?: string }) {
  useBuilt();
  const lost = problems.find((problem) => canPickAgain(problem, step));
  return (
    <PlainRow
      {...rest}
      step={step}
      problems={messagesOf(problems)}
      fix={lost && { name: "Pick again", run: () => pickAgain(step, problems, lost.where) }}
    />
  );
}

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
      depth={0}
      detail={`${isResting ? "Off · " : ""}${nameOfKind(joint)} · ${between}`}
      problems={messagesOf(problems)}
      fix={lost.length ? { name: "Pick again", run: () => editJoint(id, lost) } : undefined}
      onClick={(event) => selectRow({ key, things }, event.shiftKey)}
      onDoubleClick={open}
      onContextMenu={(event) => openMenu(event, key, things)}
      actions={<RowActions name={name} things={things} rowKey={key} onEdit={open} />}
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
      depth={0}
      detail={holds}
      problems={messagesOf(problems)}
      onClick={(event) => selectRow({ key, things }, event.shiftKey)}
      onDoubleClick={open}
      onContextMenu={(event) => openMenu(event, key, things)}
      actions={<RowActions name={name} things={things} rowKey={key} onEdit={open} />}
    />
  );
});

/** A part, or a group of steps in it. As with the steps, it only gets things that stay the same. */
const HeadingRow = memo(function HeadingRow({
  of,
  depth,
  hasFoldRoom,
  problems = NONE,
  flags,
  isFolded,
  isRenaming,
  isStaying,
  importedAs,
  isUsed = false,
  switchedOff,
  ...state
}: RowState &
  Place & {
    of: Part | Group;
    /** Whether a combine has made it a piece of another part, which it is hidden and moved with. */
    isUsed?: boolean;
    /** Which switch of the view options hides it. */
    switchedOff?: string;
    /** Whether it stays when joints move the others, if that says something here. */
    isStaying?: boolean;
    /** The kind of file that it comes from, such as `STL`. */
    importedAs?: string;
    problems?: Problem[];
    /** How many things in it have a problem, while it is folded. */
    flags: number;
    /** Nothing if it has nothing in it. */
    isFolded?: boolean;
  }) {
  const { name } = of;
  const group = "steps" in of ? of : undefined;
  const [key, things] = group
    ? [group.key, group.steps.map(stepThing)]
    : [partKey("id" in of ? of.id : ""), "id" in of ? [partThing(of.id)] : []];
  const description = "id" in of ? of.description : undefined;
  const rename = (typed: string, described?: string) => {
    if (group) renameGroup(group.part, name, group.steps, typed);
    else if ("id" in of) renamePart(of.id, typed, described);
  };
  if (isRenaming)
    return (
      <Rewording
        name={name}
        description={group ? undefined : (description ?? "")}
        {...{ depth, hasFoldRoom }}
        onKeep={rename}
      />
    );
  return (
    <ListRow
      {...state}
      icon={group ? "group" : "part"}
      name={name}
      description={description}
      isHeading={!group}
      tag={importedAs === undefined ? undefined : TAGS[importedAs]}
      marks={[
        ...(isStaying ? [{ icon: "ground" as const, name: "Stays still" }] : []),
        ...("place" in of && !isUsed && isMoved(of)
          ? [{ icon: "move" as const, name: "Moved from where it was drawn" }]
          : []),
      ]}
      {...{ depth, hasFoldRoom, flags }}
      problems={messagesOf(problems)}
      fold={foldOf(key, isFolded)}
      onClick={(event) => selectRow({ key, things }, event.shiftKey)}
      onDoubleClick={() => useList.setState({ renaming: key })}
      onContextMenu={(event) => openMenu(event, key, things)}
      actions={
        <>
          <RowActions name={name} things={things} rowKey={key} />
          {"id" in of && !isUsed && (
            <Eye {...{ things, name, switchedOff }} isHidden={state.isFaint} />
          )}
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
}: RowState & StepState & { of: string }) {
  const [key, thing] = [originKey(of), originThing(of)];
  useForgetPointed();
  const name = originName(of);
  return (
    <ListRow
      {...state}
      icon={of === "origin" ? "point" : PLANE_NAMES.includes(of) ? "plane" : "axis"}
      name={name}
      depth={2}
      onClick={(event) => {
        if (event.shiftKey || !takeListed(thing))
          selectRow({ key, things: [thing] }, event.shiftKey);
      }}
      onPoint={(isOn) => pointAt(isOn ? thing : undefined)}
      onContextMenu={(event) => openMenu(event, key, [thing])}
      actions={
        <>
          <RowActions name={name} things={[thing]} rowKey={key} />
          <Eye things={[thing]} {...{ name, switchedOff }} isHidden={isHidden === true} />
        </>
      }
    />
  );
});

/** The row above what is in no part. It has an eye for all of that. */
const FixedRow = memo(function FixedRow({
  rowKey,
  name,
  icon,
  depth,
  things,
  flags,
  isFolded,
  switchedOff,
  ...state
}: RowState & {
  rowKey: string;
  name: string;
  icon: IconName;
  depth: 0 | 1;
  things: Picked[];
  flags: number;
  isFolded: boolean;
  switchedOff?: string;
}) {
  return (
    <ListRow
      {...state}
      icon={icon}
      name={name}
      isHeading={depth === 0}
      depth={depth}
      flags={isFolded ? flags : 0}
      fold={foldOf(rowKey, isFolded)}
      onClick={(event) => selectRow({ key: rowKey, things }, event.shiftKey)}
      onContextMenu={(event) => openMenu(event, rowKey, things)}
      actions={
        <>
          <RowActions name={name} things={things} rowKey={rowKey} />
          <Eye {...{ things, name, switchedOff }} isHidden={state.isFaint} />
        </>
      }
    />
  );
});

/**
 * Goes from one step with a problem to the next, as they can be anywhere in a long list. It stays in
 * sight at the bottom, where it doesn't push the rows away when it comes and goes.
 */
function Flagged({ rows }: { rows: Row[] }) {
  const count = rows.length;
  if (!count) return null;
  const joints = rows.filter(({ things: [thing] }) => thing?.kind === "joint").length;
  const groups = rows.filter(({ things: [thing] }) => thing?.kind === "rigid_group").length;
  const alike = joints === count ? "joint" : groups === count ? "rigid group" : "thing";
  const what = joints + groups === 0 ? "step" : alike;
  return (
    <Button
      variant="link"
      className="sticky -bottom-2 z-10 flex h-auto min-h-tool w-full rounded-none bg-surface justify-start gap-2.5 px-2 text-left"
      onClick={nextProblem}
    >
      <span
        aria-hidden="true"
        className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-warning text-small leading-none font-bold text-on-tip"
      >
        !
      </span>
      {count === 1 ? `1 ${what} needs a look` : `${count} ${what}s need a look`}
    </Button>
  );
}

const ofOrigin = ORIGIN_NAMES.map(originThing);

function Rows({ document, problems }: { document: EcadDocument; problems: Problem[] }) {
  const selected = useSelection((state) => state.selected);
  const { folded, renaming, cursor } = useList();
  const doomed = useDeleting((state) => state.doomed);
  const eyes = useEyes();
  const whyNotTake = useWhyNot();
  const isAsking = whyNotTake !== undefined;
  useEffect(() => {
    // The keyboard was at one for the tool.
    if (!isAsking) pointAt(undefined);
  }, [isAsking]);
  // What was selected out of sight is scrolled to once the list shows.
  const isSeen = useWindow((state) => isShown("outline", state));
  const doomedParts = useDeleting((state) => state.deletion?.removal.parts);
  const doomedJoints = useDeleting((state) => state.deletion?.removal.joints);
  const doomedGroups = useDeleting((state) => state.deletion?.removal.groups);
  const { sections, ofReference, ofSketches, rows, users, parts, staying } = useMemo(() => {
    const found = sectionsOf(document);
    return {
      sections: found,
      ofReference: referenceThings(found),
      ofSketches: sketchThings(found),
      rows: rowsOf(document),
      users: usersIn(document),
      parts: new Map(document.parts.map(({ id, name }) => [id, name])),
      staying: canMove(document) ? stayingIn(document) : new Set<string>(),
    };
  }, [document]);
  const file = useServer((state) => state.file);
  const imported = useMemo(() => (file ? importedIn(file) : NO_PARTS), [file]);
  const used = usedUp(document);
  const wrong = useMemo(() => byOwner(problems), [problems]);
  const chosen = new Set(selected.flatMap(({ kind, name }) => (kind === "step" ? [name] : [])));
  const chosenParts = new Set(
    selected.flatMap(({ kind, part }) => (kind === "part" ? [part] : [])),
  );
  const related = new Set([
    ...madeBy(selected),
    // Where a sketch or plane is used, wherever that is.
    ...[...chosen].flatMap((id) => users.get(id)?.map((step) => step.id) ?? []),
  ]);
  /** What a folded row stands out for. */
  const notable = new Set([
    ...[...related, ...chosen].flatMap((id) => (id === undefined ? [] : [stepKey(id)])),
    ...[...chosenParts].map(partKey),
  ]);
  const { rigid_groups: groups = [] } = document;
  const at = cursorIn(rows, selected, cursor)?.key;
  // Without one, Tab goes back to where you were.
  const current = at ?? (rows.find(({ key }) => key === cursor) ?? rows[0])?.key;

  const wasSelected = useRef<Picked[]>([]);
  useEffect(() => {
    // The others were there before, and may have been folded since.
    const added = selected.filter((thing) => !isIn(wasSelected.current, thing));
    wasSelected.current = selected;
    unfoldUsed([
      ...madeBy(added).flatMap((id) => (id === undefined ? [] : [stepKey(id)])),
      ...added.flatMap(({ kind, part, name }) =>
        kind === "part" ? [partKey(part)] : kind === "step" ? [stepKey(name)] : [],
      ),
    ]);
  }, [selected]);
  const wasWrong = useRef<ReadonlyMap<string, Problem[]>>(new Map());
  useEffect(() => {
    // Only for a new one, so that the part can be folded while the problem lasts.
    const added = [...wrong.keys()].filter((key) => !wasWrong.current.has(key));
    wasWrong.current = wrong;
    unfoldUsed(added);
  }, [wrong]);
  useEffect(() => {
    unfoldUsed([...[...doomed].map(stepKey), ...(doomedParts ?? []).map(partKey)]);
  }, [doomed, doomedParts]);

  const stateOf = (key: string) => ({
    isCurrent: key === current,
    isAt: isSeen && key === at,
    isRenaming: key === renaming,
  });
  const isResting = (joint: string) =>
    document.joints.some((it) => it.id === joint && it.parts.some((part) => used.has(part)));
  /** While a tool asks for something, it is grey if that can't use it, and not if it is hidden. */
  const eyeOf = (thing: Picked, isReference: boolean) => {
    const isHidden = isGone(thing, eyes);
    const whyNot = isReference ? whyNotTake?.(thing) : undefined;
    const isFaint = isReference && isAsking ? whyNot !== undefined : isHidden;
    const switchedOff = turnOn(switchOf(thing, eyes)) ?? whyNotStep(thing, eyes);
    return { isHidden, whyNot, isFaint, switchedOff };
  };
  const lookOf = (step: Step) =>
    hasEye(step)
      ? eyeOf(stepThing(step), isMarker(step))
      : { isFaint: step.part !== undefined && isGone(partThing(step.part), eyes) };
  /** What is to be said of the rows in a folded one, which can't be seen then. */
  const heading = (isFolded: boolean, keysOf: () => string[]) => {
    const keys = isFolded ? keysOf() : [];
    return {
      flags: keys.filter((key) => wrong.has(key)).length,
      isRelated: keys.some((key) => notable.has(key)),
    };
  };
  /** Whether the rows of a list leave room for the button that folds one. */
  const haveFoldRoom = (items: (Step | Group | Section)[]) =>
    items.some((item) => canFold(item, sections.inside));
  const stepRow = (step: Step, depth: number, hasFoldRoom: boolean) => {
    const key = stepKey(step.id);
    const inside = sections.inside.get(step.id);
    const isFolded = folded.has(key);
    const { flags, isRelated } = heading(inside !== undefined && isFolded, () =>
      keysUnder(step, sections.inside),
    );
    const homes = alsoUsedBy(step, users.get(step.id), parts, document);
    const row = (
      <StepRow
        key={step.id}
        {...{ step, depth, hasFoldRoom, flags }}
        isFolded={inside && isFolded}
        problems={wrong.get(key) ?? NONE}
        detail={
          homes.length ? `${step.part ? "Also used" : "Used"} by ${homes.join(", ")}` : undefined
        }
        isSelected={chosen.has(step.id)}
        isRelated={isRelated || related.has(step.id)}
        isDoomed={doomed.has(step.id)}
        {...lookOf(step)}
        {...stateOf(key)}
      />
    );
    // The same around a folded one, as the row would be made anew otherwise, and lose the keyboard.
    return inside ? (
      <Fragment key={step.id}>
        {row}
        {!isFolded &&
          inside.map((section) => partRows(section, depth + 1, haveFoldRoom(inside), step))}
      </Fragment>
    ) : (
      row
    );
  };
  const groupRows = (group: Group, depth: number, hasFoldRoom: boolean) => {
    const { key, name, steps } = group;
    const isFolded = folded.has(key);
    return (
      <fieldset key={key} aria-label={name} className="min-w-0">
        <HeadingRow
          of={group}
          {...{ depth, hasFoldRoom }}
          isFolded={isFolded}
          isSelected={steps.every(({ id }) => chosen.has(id))}
          isDoomed={steps.every(({ id }) => doomed.has(id))}
          isFaint={steps.every((step) => lookOf(step).isFaint)}
          {...heading(isFolded, () => keysIn([group], sections.inside))}
          {...stateOf(key)}
        />
        {!isFolded && steps.map((step) => stepRow(step, depth + 1, haveFoldRoom(steps)))}
      </fieldset>
    );
  };

  const contentOf = (items: Section["items"], depth: number, hasFoldRoom = haveFoldRoom(items)) =>
    items.map((item) =>
      item.kind === "group"
        ? groupRows(item, depth, hasFoldRoom)
        : stepRow(item, depth, hasFoldRoom),
    );
  /** A part with its steps, on its own or inside the combine that has used it up. */
  function partRows(section: Section, depth: number, hasFoldRoom: boolean, by?: Step) {
    const { part, items } = section;
    if (!part) return null;
    const key = partKey(part.id);
    const isFolded = folded.has(key);
    const thing = partThing(part.id);
    return (
      <section
        key={part.id}
        aria-label={by ? `${part.name}, used by ${by.name}` : part.name}
        // The browser skips what is scrolled out of sight, which counts with 200 parts.
        className={
          by ? undefined : "mb-2 [contain-intrinsic-height:auto_100px] [content-visibility:auto]"
        }
      >
        <HeadingRow
          of={part}
          {...{ depth, hasFoldRoom }}
          problems={wrong.get(key) ?? NONE}
          isFolded={canFold(section, sections.inside) ? isFolded : undefined}
          isSelected={chosenParts.has(part.id)}
          isDoomed={doomedParts?.includes(part.id) ?? false}
          isStaying={staying.has(part.id)}
          isFaint={isGone(thing, eyes)}
          switchedOff={turnOn(switchOf(thing, eyes))}
          importedAs={imported.get(part.id)}
          isUsed={by !== undefined}
          {...heading(isFolded, () => keysIn(items, sections.inside))}
          {...stateOf(key)}
        />
        {!isFolded && contentOf(items, depth + 1)}
        {!items.length && (
          <p
            className="py-1 pr-2 text-small text-muted"
            style={{ paddingLeft: indentOf(depth, hasFoldRoom, 38) }}
          >
            No steps yet
          </p>
        )}
      </section>
    );
  }
  /** The row above what is in no part. */
  const fixedRow = (
    rowKey: string,
    {
      name,
      icon,
      depth,
      things,
    }: Pick<ComponentProps<typeof FixedRow>, "name" | "icon" | "depth" | "things">,
  ) => {
    const isFolded = folded.has(rowKey);
    const ids = things.flatMap((thing) => (thing.kind === "step" ? [thing.name] : []));
    return (
      <FixedRow
        {...{ rowKey, name, icon, depth, things, isFolded }}
        flags={ids.filter((id) => wrong.has(stepKey(id))).length}
        isSelected={isWhole(things, selected)}
        // What stands out inside it can't be seen then.
        isRelated={
          isFolded && (ids.some((id) => related.has(id)) || things.some((it) => isIn(selected, it)))
        }
        isDoomed={false}
        isFaint={areHidden(things, eyes)}
        // The sketches in the reference geometry have a switch of their own.
        switchedOff={turnOn(
          things.every((thing) => switchOf(thing, eyes)) ? switchOf(things[0]!, eyes) : undefined,
        )}
        {...stateOf(rowKey)}
      />
    );
  };

  return (
    <>
      <section aria-label="Reference geometry" className="mb-2">
        {fixedRow(REFERENCE, {
          name: "Reference geometry",
          icon: "group",
          depth: 0,
          things: ofReference,
        })}
        {!folded.has(REFERENCE) && (
          <>
            {fixedRow(ORIGIN, { name: "Origin", icon: "ucs", depth: 1, things: ofOrigin })}
            {!folded.has(ORIGIN) &&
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
              ))}
            {sections.sketches.length > 0 && (
              <section aria-label="Sketches">
                {fixedRow(SKETCHES, {
                  name: "Sketches",
                  icon: "group",
                  depth: 1,
                  things: ofSketches,
                })}
                {!folded.has(SKETCHES) && contentOf(sections.sketches, 2)}
              </section>
            )}
            {/* Origin is in the same list, and can always fold. */}
            {contentOf(sections.reference, 1, true)}
          </>
        )}
      </section>
      {sections.rest.map((section) => {
        if (!section.part)
          return (
            <section key="" aria-label="Other steps">
              <h3 className="px-2 py-1.5 text-small text-muted">Other steps</h3>
              {contentOf(section.items, 0)}
            </section>
          );
        // Reference geometry is in the same list, and can always fold.
        return partRows(section, 0, true);
      })}
      {document.joints.length > 0 && (
        <section aria-label="Joints">
          <h3 className="px-2 py-1.5 text-small text-muted">Joints</h3>
          {document.joints.map((joint) => (
            <JointRow
              key={joint.id}
              joint={joint}
              between={joint.parts
                .map((id) => parts.get(id) ?? "a part that is gone")
                .join(" and ")}
              isResting={isResting(joint.id)}
              problems={wrong.get(jointKey(joint.id)) ?? NONE}
              isSelected={selected.some(
                (thing) => thing.kind === "joint" && thing.name === joint.id,
              )}
              isRelated={joint.parts.some((id) => chosenParts.has(id))}
              isDoomed={doomedJoints?.includes(joint.id) ?? false}
              isFaint={false}
              {...stateOf(jointKey(joint.id))}
            />
          ))}
        </section>
      )}
      {groups.length > 0 && (
        <section aria-label="Rigid groups">
          <h3 className="px-2 py-1.5 text-small text-muted">Rigid groups</h3>
          {groups.map((group) => (
            <RigidGroupRow
              key={group.id}
              group={group}
              holds={
                (group.parts.filter((id) => !used.has(id)).length < 2 &&
                group.parts.some((id) => used.has(id))
                  ? "Off · "
                  : "") + group.parts.map((id) => parts.get(id) ?? "a part that is gone").join(", ")
              }
              problems={wrong.get(rigidGroupKey(group.id)) ?? NONE}
              isSelected={selected.some(
                (thing) => thing.kind === "rigid_group" && thing.name === group.id,
              )}
              isRelated={group.parts.some((id) => chosenParts.has(id))}
              isDoomed={doomedGroups?.includes(group.id) ?? false}
              isFaint={false}
              {...stateOf(rigidGroupKey(group.id))}
            />
          ))}
        </section>
      )}
      <Flagged rows={flaggedRows(rows, problems)} />
      <RowMenu />
    </>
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
function thingOf({ where }: Problem) {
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
  const here = new Set([
    ...(document?.steps.map(({ id }) => `documents/${document.id}/steps/${id}`) ?? []),
    ...(document?.parts.map(({ id }) => `parts/${id}`) ?? []),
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
      {others.map(({ where, place, message }) => (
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

/** The parts of the open document, each with the steps that make it. */
export function PartsList() {
  const document = useCurrentDocument();
  const problems = useProblems();
  const isEmpty = !document?.parts.length && !document?.steps.length;
  return (
    <div className="px-2 pb-2">
      <OtherProblems document={document} problems={problems} />
      {document && <Rows document={document} problems={problems} />}
      {isEmpty && (
        <EmptyState title="No parts yet">
          Parts and the steps that make them will be listed here.
        </EmptyState>
      )}
    </div>
  );
}
