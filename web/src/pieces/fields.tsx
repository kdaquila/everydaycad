import { type ComponentProps, type ReactNode, useId } from "react";

import { Input } from "@/components/ui/input";

/** A label with its control beside it, and what's wrong underneath. */
export function LabelledRow({
  label,
  problem,
  problemId,
  children,
}: {
  label: string;
  problem?: string;
  problemId?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <label className="grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2">
        <span className="text-muted">{label}</span>
        {children}
      </label>
      {problem && (
        <p id={problemId} className="mt-1 ml-21.5 text-small text-error-text">
          {problem}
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
};

export function TextField({
  label,
  problem,
  onChange,
  unit,
  ...props
}: FieldProps & { unit?: string }) {
  const problemId = useId();
  return (
    <LabelledRow label={label} problem={problem} problemId={problemId}>
      <span className="flex items-center gap-1.5 text-muted">
        <Input
          aria-invalid={Boolean(problem)}
          aria-describedby={problem && problemId}
          onChange={(event) => onChange(event.target.value)}
          {...props}
        />
        {unit}
      </span>
    </LabelledRow>
  );
}

/** For any size. It holds text, because a size may be a formula. */
export function NumberField({ unit = "mm", ...props }: FieldProps & { unit?: string }) {
  return <TextField unit={unit} {...props} />;
}
