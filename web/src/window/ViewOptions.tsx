import type { ReactNode } from "react";

import { type CommandId, commandOf, runCommand } from "@/commands/commands";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";

import { useCommandState } from "./useCommandState";

/** How the arrow beside a button of the view toolbar looks. */
export const moreButton =
  "flex h-control w-5 items-center justify-center text-muted hover:bg-raised hover:text-text aria-expanded:bg-raised";

/** Options that belong together, under a heading. */
function Section({ title, children }: { title: string; children: ReactNode }) {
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

/** One of the commands, as a line that is ticked while it is on. */
function Option({
  id,
  type,
  name = commandOf(id).name,
}: {
  id: CommandId;
  /** "radio" is for picking one of a few. */
  type: "checkbox" | "radio";
  name?: string;
}) {
  const command = commandOf(id);
  const { isOn = false } = useCommandState(command);
  return (
    <Tip name={command.name} help={command.help} side="left">
      <label className="flex h-control items-center gap-2.5 rounded-control px-2 hover:bg-raised has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-focus">
        <input
          type={type}
          name={type === "radio" ? "light" : undefined}
          className="sr-only"
          checked={isOn}
          onChange={() => runCommand(command)}
        />
        {type === "checkbox" && <Icon name={command.icon} />}
        <span className="flex-1">{name}</span>
        <span aria-hidden>{isOn && "✓"}</span>
      </label>
    </Tip>
  );
}

/** The rest of how the view looks. It stays open while things change, and never changes the mode. */
export function ViewOptions() {
  return (
    <Popover>
      <PopoverTrigger aria-label="View options" className={moreButton}>
        <Icon name="down" />
      </PopoverTrigger>
      <PopoverContent aria-label="View options" className="w-60 outline-none">
        <Section title="Show">
          <Option type="checkbox" id="showGrid" />
          <Option type="checkbox" id="showAxes" />
        </Section>
        <Section title="Material preview">
          <div className="grid grid-cols-[78px_minmax(0,1fr)]">
            <span aria-hidden className="flex h-control items-center pl-2 text-muted">
              Light
            </span>
            <div role="radiogroup" aria-label="Light">
              <Option type="radio" id="studio" name="Studio" />
              <Option type="radio" id="workshop" name="Workshop" />
              <Option type="radio" id="outdoors" name="Outdoors" />
            </div>
          </div>
        </Section>
      </PopoverContent>
    </Popover>
  );
}
