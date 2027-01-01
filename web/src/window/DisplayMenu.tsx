import { useRef } from "react";

import { type CommandId, commandOf, runCommand } from "@/commands/commands";
import { Button } from "@/components/ui/button";
import { Choices } from "@/pieces/Choices";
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

/** A share of something, in percent. */
function Share({
  name,
  value,
  min,
  step,
  whyNot,
  onStart,
  onChange,
}: {
  name: string;
  value: number;
  min: number;
  step: number;
  whyNot?: string;
  /** Before a drag, or when the keyboard gets there. */
  onStart?: () => void;
  onChange: (value: number) => void;
}) {
  const percent = Math.round(value * 100);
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
            aria-valuetext={`${percent}%`}
            className="w-0 flex-1 accent-accent disabled:pointer-events-none"
            min={min}
            max={100}
            step={step}
            disabled={Boolean(whyNot)}
            value={percent}
            onPointerDown={onStart}
            onFocus={onStart}
            onChange={({ target }) => onChange(Number(target.value) / 100)}
          />
          <span aria-hidden className="w-10 text-right tabular-nums">
            {percent}%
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
    <Share
      name="Edge strength"
      value={strength}
      min={10}
      step={5}
      whyNot={whyNot ?? (isOn ? undefined : "Turn on Edges first.")}
      onChange={(edgeStrength) => useView.setState({ edgeStrength })}
    />
  );
}

function Transparency() {
  const transparency = useView((view) => view.transparency);
  const { whyNot } = useCommandState(commandOf("transparency"));
  const before = useRef(transparency);
  return (
    <Share
      name="Transparency"
      value={transparency}
      min={0}
      step={1}
      whyNot={whyNot}
      onStart={() => (before.current = useView.getState().transparency)}
      onChange={(now) =>
        // Dragged down to 0, it comes back as it was before the drag, and not as the last 1%.
        useView.setState({
          transparency: now,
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
