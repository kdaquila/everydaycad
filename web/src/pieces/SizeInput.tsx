import type { ComponentProps } from "react";

import { useLengthText } from "@/units/typing";

import { NumberInput } from "./NumberInput";

/** `NumberInput` for a size as the file has it. A length is shown in the unit of the file. */
export function SizeInput({
  value,
  isLength,
  onType,
  ...props
}: Omit<ComponentProps<typeof NumberInput>, "value" | "onChange"> & {
  value: string;
  isLength: boolean;
  onType: (text: string) => void;
}) {
  const text = useLengthText(value, onType, isLength);
  return (
    <NumberInput
      {...props}
      value={text.value}
      onChange={({ target }) => text.onChange(target.value)}
    />
  );
}
