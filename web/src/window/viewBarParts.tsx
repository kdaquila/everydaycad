import { cn } from "cn";
import { type ReactElement, type ReactNode, useState } from "react";

import { type CommandId, commandOf, runCommand } from "@/commands/commands";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { isSectioning } from "@/section/state";

import { useCommandState } from "./useCommandState";

/* What the two menus over the 3D view are made of. */

/** A menu that stays open while things change. What is in it can close it. */
export function ViewBarMenu({
  name,
  className,
  children,
}: {
  name: string;
  className: string;
  children: (close: () => void) => ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger className="flex h-control items-center gap-1 rounded-control bg-well pr-1.5 pl-2.5 text-muted hover:bg-raised hover:text-text aria-expanded:bg-raised aria-expanded:text-text">
        {name}
        <Icon name="down" />
      </PopoverTrigger>
      <PopoverContent data-beside-view aria-label={name} className={cn("outline-none", className)}>
        {children(() => setIsOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

/** Options that belong together, under a heading. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset
      aria-label={title}
      className="not-first:mt-1.5 not-first:border-t not-first:border-border not-first:pt-1.5"
    >
      <div aria-hidden className="px-2 py-1 text-small text-muted">
        {title}
      </div>
      {children}
    </fieldset>
  );
}

/** One of the commands, as a line. A card with help would cover the rest, so only a reason has one. */
export function Option({
  id,
  onPanel,
}: {
  id: CommandId;
  /** After it opened a panel, which needs the room. */
  onPanel?: () => void;
}) {
  const command = commandOf(id);
  const { name } = command;
  const { isOn = false, whyNot } = useCommandState(command);
  const shortcut = command.keys?.[0];
  const line = (
    <button
      type="button"
      role={command.isOn && "checkbox"}
      aria-checked={command.isOn && isOn}
      aria-label={name}
      className="flex h-control w-full items-center gap-2.5 rounded-control px-2 text-left hover:bg-raised focus-visible:-outline-offset-2 aria-disabled:text-unavailable"
      onClick={() => {
        const wasSectioning = isSectioning();
        runCommand(command);
        if (!wasSectioning && isSectioning()) onPanel?.();
      }}
    >
      <span className={cn("contents", whyNot && "[&_svg]:opacity-45")}>
        <Icon name={command.icon} />
      </span>
      <span className="flex-1">{name}</span>
      <span aria-hidden className={cn("text-small", !whyNot && "text-muted")}>
        {shortcut}
      </span>
      <span aria-hidden className="w-3 text-right">
        {isOn && "✓"}
      </span>
    </button>
  );
  return whyNot ? (
    <Tip name={name} shortcut={shortcut} whyNot={whyNot} side="left">
      {line}
    </Tip>
  ) : (
    line
  );
}

/** A setting that isn't a command, with a card that says why it can't be changed, if it can't. */
export function Setting({
  name,
  whyNot,
  children,
}: {
  name: string;
  whyNot?: string;
  children: ReactElement;
}) {
  return whyNot ? (
    <Tip name={name} whyNot={whyNot} side="left">
      {children}
    </Tip>
  ) : (
    children
  );
}
