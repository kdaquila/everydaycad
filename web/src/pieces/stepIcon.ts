import type { Step } from "@/format";

import type { IconName } from "./Icon";

/** A step is named after its tool, so only the icon says that it cuts. */
export const iconOf = (step: Step): IconName =>
  "operation" in step && step.operation === "cut"
    ? "hole"
    : step.kind === "insert"
      ? "part"
      : step.kind;
