import type { Step } from "@/format";

import type { IconName } from "./Icon";

/** A step is named after its tool, so only the icon says that it cuts. A combine has its own, and so does a part that is a mirror image. */
export const iconOf = (step: Step): IconName =>
  step.kind !== "combine" && "operation" in step && step.operation === "cut"
    ? "hole"
    : step.kind === "insert"
      ? step.across === undefined
        ? "part"
        : "mirror"
      : step.kind === "mesh"
        ? "import"
        : step.kind;
