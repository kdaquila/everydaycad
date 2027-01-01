import { ToolGroup } from "./ToolButton";

/** A few choices side by side. */
export function Choices<Value extends string>({
  label,
  value,
  options,
  isDisabled,
  onChange,
}: {
  label: string;
  value: Value;
  options: readonly (readonly [Value, string])[];
  isDisabled?: boolean;
  onChange: (value: Value) => void;
}) {
  return (
    <ToolGroup label={label}>
      {options.map(([each, name]) => (
        <button
          key={each}
          type="button"
          aria-pressed={value === each}
          disabled={isDisabled}
          className="h-control flex-1 hover:bg-raised disabled:pointer-events-none disabled:text-unavailable aria-pressed:bg-accent aria-pressed:text-on-accent disabled:aria-pressed:bg-raised disabled:aria-pressed:text-unavailable"
          onClick={() => onChange(each)}
        >
          {name}
        </button>
      ))}
    </ToolGroup>
  );
}
