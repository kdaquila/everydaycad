import type { Step } from "@/format";

import type { IconName } from "./Icon";

export const iconOf = (step: Step): IconName =>
  step.kind === "extrude" && step.operation === "cut"
    ? "hole"
    : step.kind === "insert"
      ? "part"
      : step.kind;
