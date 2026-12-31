import { cn } from "cn";
import { Fragment, type KeyboardEvent, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { type CommandId, commandOf } from "@/commands/commands";
import { inGroups } from "@/commands/toolPlaces";
import { Icon } from "@/pieces/Icon";
import { toolRow } from "@/pieces/ToolButton";
import { defaultOf } from "@/state/toolChoice";

import { focusTool, listMark, startDrag, useCarried } from "./drag";
import {
  type ListName,
  moveHeld,
  pickUp,
  placeByKey,
  putDown,
  setActive,
  useCustomizing,
} from "./state";

/** The id of the words that say how to move a tool. */
export const HOW = "how-to-move-tools";

const EMPTY: Record<ListName, string> = {
  column: "Drag a tool here to keep it in sight.",
  flapOut: "Drag a tool here to put it behind this row.",
};

function ToolLook({ tool }: { tool: CommandId }) {
  const { icon, name } = commandOf(tool);
  return (
    <>
      <Icon name={icon} />
      <span className="line-clamp-2 min-w-0 flex-1 leading-tight">{name}</span>
      <span className="-mr-1.5 opacity-60">
        <Icon name="grip" />
      </span>
    </>
  );
}

function onKey(event: KeyboardEvent, tool: CommandId) {
  const { held, lists } = useCustomizing.getState();
  if (event.key === "Tab") putDown();
  // A long press, maybe still the one on Customize, would pick it up and put it down in turns.
  if (event.key === "Enter" && event.repeat) event.preventDefault();
  if (!event.key.startsWith("Arrow") || event.ctrlKey || event.altKey || event.metaKey) return;
  event.preventDefault(); // Or the panel would scroll.
  const to = placeByKey(tool, event.key);
  if (!to) return;
  if (held) moveHeld(to.list, to.index);
  else {
    const next = lists[to.list][to.index]!;
    setActive(next);
    focusTool(next);
  }
}

/** A tool that can be dragged from anywhere on it, or picked up with the keyboard. */
function ToolToMove({
  tool,
  list,
  isFirst,
}: {
  tool: CommandId;
  list: ListName;
  isFirst: boolean;
}) {
  const heldBy = useCustomizing(({ held }) => (held?.tool === tool ? held.by : undefined));
  const isHeldByKeys = heldBy === "keys";
  const button = useRef<HTMLButtonElement>(null);
  // Moving it takes the focus away. In the other list it is even another button.
  useLayoutEffect(() => {
    if (isHeldByKeys) button.current?.focus();
  });
  return (
    <button
      ref={button}
      type="button"
      data-tool={tool}
      tabIndex={isFirst ? 0 : -1}
      aria-label={commandOf(tool).name}
      aria-pressed={isHeldByKeys}
      aria-describedby={HOW}
      className={cn(
        "cursor-grab touch-none",
        list === "column"
          ? toolRow
          : "flex h-control w-full shrink-0 items-center gap-2.5 rounded-control px-2 text-left",
        isHeldByKeys ? "bg-accent text-on-accent" : "hover:bg-raised",
        heldBy === "mouse" && "bg-raised opacity-40",
      )}
      onPointerDown={(event) => startDrag(tool, event)}
      onFocus={() => setActive(tool)}
      onKeyDown={(event) => onKey(event, tool)}
      onClick={(event) => {
        if (event.detail > 0) return; // The mouse drags.
        if (isHeldByKeys) putDown();
        else pickUp(tool, "keys");
      }}
    >
      <ToolLook tool={tool} />
    </button>
  );
}

/** The tools in one of the two places, while their section is being customized. */
export function ToolList({ list }: { list: ListName }) {
  const tools = useCustomizing((state) => state.lists[list]);
  const active = useCustomizing((state) => state.active);
  const section = useCustomizing((state) => state.section);
  const first = tools.find((tool) => tool === active) ?? tools[0];
  const hasGroups = list === "flapOut" && section !== undefined;
  const groups = inGroups(tools, hasGroups ? defaultOf(section).groups : undefined);
  return (
    <div
      {...listMark(list)}
      className={cn(
        "flex flex-col",
        list === "column" ? "divide-y divide-surface" : "min-h-0 overflow-y-auto",
      )}
    >
      {groups.map(({ label, tools: own }) => (
        <Fragment key={label ?? ""}>
          {label && <h5 className="px-2 py-1 text-small text-muted">{label}</h5>}
          {own.map((tool) => (
            <ToolToMove key={tool} tool={tool} list={list} isFirst={tool === first} />
          ))}
        </Fragment>
      ))}
      {tools.length === 0 && (
        <p className="m-1 rounded-control border border-dashed border-border p-2 text-small text-muted">
          {EMPTY[list]}
        </p>
      )}
    </div>
  );
}

/** The tool that is being dragged, at the mouse. Also keeps the mouse from lighting up others. */
export function CarriedTool() {
  const tool = useCustomizing(({ held }) => (held?.by === "mouse" ? held.tool : undefined));
  const at = useCarried((state) => state.at);
  if (!tool || !at) return null;
  return createPortal(
    <div aria-hidden className="fixed inset-0 z-50 cursor-grabbing">
      <div className={cn(toolRow, "absolute rounded-control bg-raised shadow-float")} style={at}>
        <ToolLook tool={tool} />
      </div>
    </div>,
    document.body,
  );
}
