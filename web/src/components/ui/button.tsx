import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center rounded-control whitespace-nowrap",
  {
    variants: {
      variant: {
        ghost: "text-muted hover:bg-raised hover:text-text aria-expanded:bg-raised",
        link: "text-link hover:underline",
        /** The likeliest answer to a question. */
        main: "bg-accent text-on-accent hover:brightness-110 aria-disabled:bg-raised aria-disabled:text-unavailable",
      },
      size: {
        default: "h-control gap-2 px-2.5",
        icon: "size-control",
      },
    },
    defaultVariants: { variant: "ghost", size: "default" },
  },
);

export function Button({
  className,
  variant,
  size,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive className={cn(buttonVariants({ variant, size }), className)} {...props} />
  );
}
