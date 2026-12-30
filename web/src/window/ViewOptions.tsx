import { cn } from "cn";
import { type ReactElement, type ReactNode, useState } from "react";

import { type CommandId, commandOf, runCommand } from "@/commands/commands";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SelectField } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { isSectioning } from "@/section/state";
import type { Light } from "@/view/looks";
import { useView } from "@/view/view";

import { useCommandState } from "./useCommandState";

const LIGHTS: [Light, string][] = [
  ["studio", "Studio"],
  ["workshop", "Workshop"],
  ["outdoors", "Outdoors"],
];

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

/** One of the commands, as a line. A card with help would cover the rest, so only a reason has one. */
function Option({
  id,
  name = commandOf(id).name,
  onPanel,
}: {
  id: CommandId;
  name?: string;
  /** After it opened a panel, which needs the room. */
  onPanel?: () => void;
}) {
  const command = commandOf(id);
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
function Setting({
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

/** How strong the lines are. For none at all there is Shaded. */
function EdgeOpacity() {
  const percent = useView((view) => Math.round(view.edgeOpacity * 100));
  // A render locks this, like the mode that it is for.
  const { whyNot } = useCommandState(commandOf("edges"));
  return (
    <Setting name="Opacity" whyNot={whyNot}>
      <div className="group grid h-control grid-cols-[78px_minmax(0,1fr)_2.5rem] items-center gap-x-2 px-2 aria-disabled:text-unavailable">
        <span aria-hidden className="text-muted group-aria-disabled:text-unavailable">
          Opacity
        </span>
        <input
          type="range"
          aria-label="Edge opacity"
          aria-valuetext={`${percent}%`}
          className="w-full accent-accent disabled:pointer-events-none"
          min={10}
          max={100}
          step={5}
          disabled={Boolean(whyNot)}
          value={percent}
          onChange={({ target }) => useView.setState({ edgeOpacity: Number(target.value) / 100 })}
        />
        <span aria-hidden className="text-right tabular-nums">
          {percent}%
        </span>
      </div>
    </Setting>
  );
}

/** What lights the parts in Realistic. */
function LightField() {
  const light = useView((view) => view.light);
  const { whyNot } = useCommandState(commandOf(light));
  return (
    <Setting name="Light" whyNot={whyNot}>
      <div className="px-2 aria-disabled:[&_span]:text-unavailable">
        <SelectField
          label="Light"
          value={light}
          options={LIGHTS}
          isDisabled={Boolean(whyNot)}
          onChange={(value) => {
            const chosen = LIGHTS.find(([each]) => each === value);
            if (chosen) runCommand(commandOf(chosen[0]));
          }}
        />
      </div>
    </Setting>
  );
}

/** The rest of the view. It stays open while things change, and never changes the mode. */
export function ViewOptions() {
  const [isOpen, setIsOpen] = useState(false);
  const close = () => setIsOpen(false);
  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger
        aria-label="View options"
        className="flex h-control w-5 items-center justify-center text-muted hover:bg-raised hover:text-text aria-expanded:bg-raised"
      >
        <Icon name="down" />
      </PopoverTrigger>
      <PopoverContent aria-label="View options" className="w-64 outline-none">
        <Section title="Camera">
          <Option id="home" />
          <Option id="zoomToFit" />
          <Option id="orthographic" />
        </Section>
        <Section title="Section view">
          <Option id="section" onPanel={close} />
          <Option id="editSection" name="Edit section" onPanel={close} />
          <Option id="flipSection" name="Flip" />
        </Section>
        <Section title="Show">
          <Option id="showGrid" />
          <Option id="showAxes" />
        </Section>
        <Section title="Shaded with edges">
          <EdgeOpacity />
        </Section>
        <Section title="Realistic">
          <LightField />
        </Section>
      </PopoverContent>
    </Popover>
  );
}
