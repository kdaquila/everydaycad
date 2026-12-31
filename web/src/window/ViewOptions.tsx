import { cn } from "cn";
import { type ReactElement, type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { type CommandId, commandOf, runCommand } from "@/commands/commands";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SelectField } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { PlainNumber } from "@/pieces/PlainNumber";
import { Tip } from "@/pieces/Tip";
import { isSectioning } from "@/section/state";
import { useLengths } from "@/units/now";
import { changeSettings, useSettings } from "@/units/settings";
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

const [AUTO, OTHER] = ["auto", "other"];

/** How big the squares of the grid are. It is kept for files in this unit. */
function GridSize() {
  const lengths = useLengths();
  const { unit } = lengths;
  const usual = useView((view) => lengths.grid(view.pose.distance).step);
  const grids = useSettings((state) => state.grids);
  const chosen = grids[unit];
  /** Whether Other was picked, which also stays for a size that is in the list. */
  const [isOther, setIsOther] = useState(false);
  const other = useRef<HTMLFormElement>(null);
  const { whyNot: isLocked, isOn } = useCommandState(commandOf("showGrid"));
  const whyNot = isLocked ?? (isOn ? undefined : "Turn on Grid first.");

  const common = lengths.gridChoices.find((size) => Math.abs(size - (chosen ?? 0)) < 1e-6);
  const showsOther = chosen !== undefined && (isOther || common === undefined);
  function startTyping() {
    const field = other.current?.querySelector("input");
    field?.focus();
    field?.select();
  }
  const choose = (size?: number) => changeSettings({ grids: { ...grids, [unit]: size } });
  return (
    <Setting name="Grid size" whyNot={whyNot}>
      <div className="flex flex-col gap-1.5 px-2 pb-1 aria-disabled:[&_span]:text-unavailable">
        <SelectField
          label="Grid size"
          value={showsOther ? OTHER : String(common ?? AUTO)}
          options={[
            [AUTO, `Auto (${lengths.full(usual)})`],
            ...lengths.gridChoices.map((size) => [String(size), lengths.full(size)] as const),
            [OTHER, "Other"],
          ]}
          isDisabled={Boolean(whyNot)}
          onChange={(value) => {
            // Another size starts with the one that shows, to type over.
            flushSync(() => {
              setIsOther(value === OTHER);
              if (value === OTHER) choose(chosen ?? usual);
              else choose(value === AUTO ? undefined : Number(value));
            });
            if (value === OTHER) startTyping();
          }}
        />
        {showsOther && (
          <form
            ref={other}
            onSubmit={(event) => {
              event.preventDefault();
              // The number counts once the field is left. The keyboard stays there for the next one.
              const field = event.currentTarget.querySelector("input");
              flushSync(() => field?.blur());
              startTyping();
            }}
          >
            <PlainNumber
              label="Other size"
              unit="mm"
              value={chosen}
              problemWith={lengths.whyNotGrid}
              onDone={(size) => {
                // The field stays, also for a size that is in the list.
                setIsOther(true);
                choose(size);
              }}
              isDisabled={Boolean(whyNot)}
            />
          </form>
        )}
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
        <Section title="Section">
          <Option id="section" onPanel={close} />
          <Option id="editSection" onPanel={close} />
          <Option id="flipSection" />
        </Section>
        <Section title="Show">
          <Option id="showGrid" />
          <GridSize />
          <Option id="showAxes" />
          <Option id="showBodies" />
          <Option id="showSketches" />
          <Option id="showReference" />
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
