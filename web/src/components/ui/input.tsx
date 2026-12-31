import { Input as InputPrimitive } from "@base-ui/react/input";
import { cn } from "cn";

export function Input({ className, ...props }: InputPrimitive.Props) {
  return (
    <InputPrimitive
      autoComplete="off"
      className={cn(
        "h-control w-full min-w-0 rounded-control border border-border bg-input px-2 text-text placeholder:text-unavailable disabled:text-unavailable aria-invalid:border-error",
        className,
      )}
      {...props}
    />
  );
}
