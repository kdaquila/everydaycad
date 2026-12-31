import { cn } from "cn";
import { type ComponentProps, type ReactNode, useId } from "react";

import { Input } from "@/components/ui/input";
import { useClickSelects } from "@/pieces/NumberInput";
import { Said } from "@/pieces/Said";
import { useLengthText } from "@/units/typing";

/** A label with its control beside it, and what's wrong underneath. */
export function LabelledRow({
  label,
  problem,
  problemId,
  stacks,
  children,
}: {
  label: string;
  problem?: string;
  problemId?: string;
  /** The label goes above the control in a narrow panel. For a control that has text in it. */
  stacks?: boolean;
  children: ReactNode;
}) {
  return (
    <div>
      <label
        className={cn(
          "grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2",
          stacks && "@max-[13rem]:grid-cols-1 @max-[13rem]:gap-0.5",
        )}
      >
        <span className="text-muted">{label}</span>
        {children}
      </label>
      {problem && (
        <p id={problemId} className="mt-1 ml-21.5 text-small wrap-anywhere text-error-text">
          <Said text={problem} />
        </p>
      )}
    </div>
  );
}

type FieldProps = Omit<ComponentProps<typeof Input>, "onChange" | "value"> & {
  label: string;
  value: string;
  onChange: (typed: string) => void;
  problem?: string;
  /** Whether it is red without a problem below it, as that is said elsewhere. */
  isWrong?: boolean;
};

export function TextField({
  label,
  problem,
  isWrong = false,
  onChange,
  unit,
  ...props
}: FieldProps & { unit?: string }) {
  const problemId = useId();
  return (
    <LabelledRow label={label} problem={problem} problemId={problemId}>
      <span className="flex items-center gap-1.5 text-muted">
        <Input
          aria-invalid={isWrong || Boolean(problem)}
          aria-describedby={problem && problemId}
          onChange={(event) => onChange(event.target.value)}
          {...props}
        />
        {unit}
      </span>
    </LabelledRow>
  );
}

/**
 * For any size. It holds text, because a size may be a formula. The first click selects all of it.
 * A length, which has mm as its unit, is as the file has it, and shown in the unit of the file.
 */
export function NumberField({ unit = "mm", ...props }: FieldProps & { unit?: string }) {
  const isLength = unit === "mm";
  const text = useLengthText(props.value, props.onChange, isLength);
  return (
    <TextField
      {...props}
      {...useClickSelects(props)}
      unit={isLength ? text.unit : unit}
      value={text.value}
      onChange={text.onChange}
      problem={text.problem ?? props.problem}
    />
  );
}

type Options = (readonly [value: string, name: string])[];

const listOf = (options: Options) =>
  options.map(([each, name]) => (
    <option key={each} value={each}>
      {name}
    </option>
  ));

/** For picking one of a few things. Each option is a value and what to call it. */
export function SelectField({
  label,
  value,
  options,
  more,
  isDisabled,
  onChange,
}: {
  label: string;
  value: string;
  options: Options;
  /** Others, under a title of their own. */
  more?: { title: string; options: Options };
  isDisabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <LabelledRow label={label}>
      <select
        className="h-control w-full min-w-0 rounded-control border border-border bg-input px-1.5 text-text disabled:pointer-events-none disabled:text-unavailable"
        disabled={isDisabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {listOf(options)}
        {more && <optgroup label={more.title}>{listOf(more.options)}</optgroup>}
      </select>
    </LabelledRow>
  );
}

/** Something that is on or off. */
export function CheckField({
  label,
  isOn,
  onChange,
}: {
  label: string;
  isOn: boolean;
  onChange: () => void;
}) {
  return (
    <label className="flex items-center gap-2">
      <input type="checkbox" className="accent-accent" checked={isOn} onChange={onChange} />
      {label}
    </label>
  );
}
