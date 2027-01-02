import { type KeyboardEvent, useRef } from "react";

import { type CommandId, commandOf, runCommand } from "@/commands/commands";
import { Button } from "@/components/ui/button";
import { Choices } from "@/pieces/Choices";
import { Icon } from "@/pieces/Icon";
import { SelectField } from "@/pieces/fields";
import { Tip } from "@/pieces/Tip";
import { useRender } from "@/render/state";
import type { Light } from "@/view/looks";
import { useView } from "@/view/view";

import { useCommandState } from "./useCommandState";
import { Setting, ViewBarMenu } from "./viewBarParts";

const LIGHTS: [Light, string][] = [
  ["studio", "Studio"],
  ["workshop", "Workshop"],
  ["outdoors", "Outdoors"],
  ["lightBox", "Light box"],
  ["whiteLightBox", "Light box, pure white"],
];

const row =
  "grid min-h-control grid-cols-[98px_minmax(0,1fr)] items-center gap-2 aria-disabled:text-unavailable";
const label = "text-muted in-aria-disabled:text-unavailable";

/** Two choices, each of which a command makes. */
function Choice<Value extends string>({
  name,
  value,
  options,
}: {
  name: string;
  value: Value;
  options: readonly (readonly [value: Value, name: string, id: CommandId])[];
}) {
  const { whyNot } = useCommandState(commandOf(options[0]![2]));
  return (
    <Setting name={name} whyNot={whyNot}>
      <div className={row}>
        <span aria-hidden className={label}>
          {name}
        </span>
        <Choices
          label={name}
          value={value}
          options={options.map(([each, called]) => [each, called] as const)}
          isDisabled={Boolean(whyNot)}
          onChange={(chosen) => {
            const option = options.find(([each]) => each === chosen);
            if (option && chosen !== value) runCommand(commandOf(option[2]));
          }}
        />
      </div>
    </Setting>
  );
}

/** A whole number in a range. */
function Slider({
  name,
  value,
  min = 0,
  max = 100,
  step = 1,
  unit = "%",
  whyNot,
  onStart,
  onKeyDown,
  onChange,
}: {
  name: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  whyNot?: string;
  /** Before a drag, or when the keyboard gets there. */
  onStart?: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onChange: (value: number) => void;
}) {
  return (
    <Setting name={name} whyNot={whyNot}>
      <div className={row}>
        <span aria-hidden className={label}>
          {name}
        </span>
        <div className="flex items-center gap-2">
          <input
            type="range"
            aria-label={name}
            aria-valuetext={`${value}${unit}`}
            className="w-0 flex-1 accent-accent disabled:pointer-events-none"
            min={min}
            max={max}
            step={step}
            disabled={Boolean(whyNot)}
            value={value}
            onPointerDown={onStart}
            onFocus={onStart}
            onKeyDown={onKeyDown}
            onChange={({ target }) => onChange(Number(target.value))}
          />
          <span aria-hidden className="w-10 text-right tabular-nums">
            {value}
            {unit}
          </span>
        </div>
      </div>
    </Setting>
  );
}

function EdgeStrength() {
  const strength = useView((view) => view.edgeStrength);
  const { whyNot, isOn } = useCommandState(commandOf("edges"));
  return (
    <Slider
      name="Edge strength"
      value={percent(strength)}
      min={10}
      step={5}
      whyNot={whyNot ?? (isOn ? undefined : "Turn on Edges first.")}
      onChange={(now) => useView.setState({ edgeStrength: now / 100 })}
    />
  );
}

const percent = (share: number) => Math.round(share * 100);

const DOWN = new Set(["ArrowDown", "ArrowLeft", "PageDown", "Home"]);

function Transparency() {
  const transparency = useView((view) => view.transparency);
  const { whyNot } = useCommandState(commandOf("transparency"));
  const before = useRef(transparency);
  const isGoingDown = useRef(false);
  const remember = () => (before.current = useView.getState().transparency);
  return (
    <Slider
      name="Transparency"
      value={percent(transparency)}
      whyNot={whyNot}
      onStart={() => {
        isGoingDown.current = false;
        remember();
      }}
      onKeyDown={({ key }) => {
        // Going down with the keys is like one drag, which starts with the first of them.
        if (!DOWN.has(key) || !isGoingDown.current) remember();
        isGoingDown.current = DOWN.has(key);
      }}
      onChange={(now) =>
        // Dragged down to 0, it comes back as it was before the drag, and not as the last 1%.
        useView.setState({
          transparency: now / 100,
          ...(!now && before.current && { lastTransparency: before.current }),
        })
      }
    />
  );
}

function LightField() {
  const light = useView((view) => view.light);
  const { whyNot } = useCommandState(commandOf(light));
  return (
    <Setting name="Light" whyNot={whyNot}>
      <div className="aria-disabled:[&_span]:text-unavailable [&_label]:grid-cols-[98px_minmax(0,1fr)]">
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

function LightAngle() {
  const angle = useView((view) => view.lightAngle);
  const { whyNot } = useCommandState(commandOf("studio"));
  return (
    <Slider
      name="Light angle"
      value={angle}
      max={360}
      unit="°"
      whyNot={whyNot}
      onChange={(lightAngle) => useView.setState({ lightAngle })}
    />
  );
}

function Snapshot({ onTaken }: { onTaken: () => void }) {
  const command = commandOf("snapshot");
  const { whyNot } = useCommandState(command);
  const button = (
    <Button
      variant="main"
      className="w-full"
      onClick={() => {
        runCommand(command);
        if (!whyNot) onTaken();
      }}
    >
      <Icon name={command.icon} />
      {command.name}
    </Button>
  );
  return whyNot ? (
    <Tip name={command.name} whyNot={whyNot} side="left">
      {button}
    </Tip>
  ) : (
    button
  );
}

const Line = () => <div className="my-0.5 border-t border-border" />;

/** How the parts are drawn. */
export function DisplayMenu() {
  const shading = useView((view) => view.shading);
  const hasEdges = useView((view) => view.edges);
  const canRender = useRender((state) => state.canRender);
  return (
    <ViewBarMenu name="Display" className="w-72">
      {(close) => (
        <div className="flex flex-col gap-1.5 p-1">
          <Choice
            name="Edges"
            value={hasEdges ? "on" : "off"}
            options={[
              ["off", "Off", "edges"],
              ["on", "On", "edges"],
            ]}
          />
          <EdgeStrength />
          <Line />
          <Choice
            name="Shading"
            value={shading}
            options={[
              ["simple", "Simple", "simple"],
              ["realistic", "Realistic", "realistic"],
            ]}
          />
          <LightField />
          <LightAngle />
          <Transparency />
          {canRender && (
            <>
              <Line />
              <Snapshot onTaken={close} />
            </>
          )}
        </div>
      )}
    </ViewBarMenu>
  );
}
