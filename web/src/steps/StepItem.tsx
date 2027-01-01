import { type ComponentProps, memo } from "react";

import type { Step } from "@/format";
import { hidesAlone } from "@/hiding/eyes";
import { restOn } from "@/hiding/keepUp";
import { pointAt, useForgetPointed } from "@/hiding/pointed";
import { openerOf, renameGroup, selectRow } from "@/list/actions";
import { Eye, foldOf, openMenu, Rewording, RowActions } from "@/list/rowParts";
import { stepKey, stepThing } from "@/list/rows";
import { useList } from "@/list/state";
import { takeListed } from "@/list/taking";
import type { EyeState, RowState } from "@/list/useLook";
import { useNote } from "@/model/open";
import { ListRow } from "@/pieces/ListRow";
import { iconOf } from "@/pieces/stepIcon";
import type { Problem } from "@/server/messages";
import { useBuilt } from "@/sketch/built";
import { isMarker } from "@/state/edits";
import { renameStep } from "@/state/file";

import { canPickAgain, messagesOf, pickAgain } from "./pickAgain";
import type { Group } from "./rows";
import { StepTile } from "./StepTile";

/* A step or a group in the Steps panel, upright at the bottom and as a row at a side. */

interface Place {
  /** Whether the steps go from left to right. */
  isSideways: boolean;
  /** How many rows it is inside. */
  depth: number;
}

function Field({ isSideways, ...props }: Place & ComponentProps<typeof Rewording>) {
  return isSideways ? (
    <div className="w-64 shrink-0 p-1">
      <Rewording {...props} depth={0} />
    </div>
  ) : (
    <Rewording {...props} hasFoldRoom />
  );
}

type StepProps = RowState & EyeState & Place & { step: Step; part?: string };

/** Everything it is given stays the same object while nothing about this step changes. */
export const StepItem = memo(function StepItem({
  problems,
  ...rest
}: StepProps & { problems: Problem[] }) {
  return problems.length ? <Flagged {...{ problems, ...rest }} /> : <Plain {...rest} />;
});

/** Only these have to know which areas there are to pick from. */
function Flagged({ problems, ...rest }: StepProps & { problems: Problem[] }) {
  useBuilt();
  const { step } = rest;
  const lost = problems.find((problem) => canPickAgain(problem, step));
  return (
    <Plain
      {...rest}
      problems={messagesOf(problems)}
      fix={lost && { name: "Pick again", run: () => pickAgain(step, problems, lost.where) }}
    />
  );
}

function Plain({
  step,
  part,
  isSideways,
  depth,
  isRenaming,
  isHidden,
  switchedOff,
  ...rest
}: StepProps & { problems?: string[]; fix?: { name: string; run: () => void } }) {
  const { id, name, description } = step;
  const [key, things] = [stepKey(id), [stepThing(step)]];
  useForgetPointed();
  const note = useNote(id);
  if (isRenaming)
    return (
      <Field
        {...{ isSideways, depth, name }}
        description={description ?? ""}
        onKeep={(...typed) => renameStep(id, ...typed)}
      />
    );
  const open = openerOf(step);
  const look: ComponentProps<typeof StepTile> = {
    ...rest,
    icon: iconOf(step),
    name,
    description,
    detail: part,
    note: rest.problems ? undefined : note,
    onClick: (event) => {
      if (event.shiftKey || !takeListed(things[0]))
        selectRow({ key, things }, event.shiftKey, "steps");
    },
    onPoint: isMarker(step)
      ? (isOn) => pointAt(isOn ? things[0] : undefined)
      : hidesAlone(step)
        ? undefined
        : (isOn) => restOn(isOn ? id : undefined),
    onDoubleClick: open,
    onContextMenu: (event) => openMenu(event, { key, things }, "steps"),
  };
  // Sketches and construction have their eyes in the Outline.
  const eye = isHidden !== undefined && (
    <Eye
      {...{ things, name, isHidden, switchedOff }}
      meaning={
        isHidden
          ? `Show the part up to ${name}`
          : `Leave out ${name} and all later steps of the part`
      }
    />
  );
  return isSideways ? (
    <StepTile
      {...look}
      actions={
        <>
          <RowActions name={name} things={things} rowKey={key} list="steps" />
          <span className="ml-auto">{eye}</span>
        </>
      }
    />
  ) : (
    <ListRow
      {...look}
      depth={depth}
      hasFoldRoom
      actions={
        <>
          <RowActions name={name} things={things} rowKey={key} list="steps" onEdit={open} />
          {eye}
        </>
      }
    />
  );
}

/** The name of a group of steps that come right after each other. */
export const GroupItem = memo(function GroupItem({
  group,
  isSideways,
  isFolded,
  isRenaming,
  depth,
  ...state
}: RowState & Place & { group: Group; isFolded: boolean; flags: number }) {
  const { key, name, steps } = group;
  const things = steps.map(stepThing);
  if (isRenaming)
    return <Field {...{ isSideways, depth, name }} onKeep={(typed) => renameGroup(group, typed)} />;
  const look: ComponentProps<typeof StepTile> = {
    ...state,
    icon: "group",
    name,
    detail: isSideways ? `${steps.length} ${steps.length === 1 ? "step" : "steps"}` : undefined,
    fold: foldOf(key, isFolded),
    onClick: (event) => selectRow({ key, things }, event.shiftKey, "steps"),
    onDoubleClick: () => useList.setState({ renaming: key, list: "steps" }),
    onContextMenu: (event) => openMenu(event, { key, things }, "steps"),
    actions: <RowActions name={name} things={things} rowKey={key} list="steps" />,
  };
  return isSideways ? <StepTile {...look} /> : <ListRow {...look} depth={depth} hasFoldRoom />;
});
