import type { Sketch } from "@/format";
import { isSame } from "@/isSame";

/** Whether two sketches hold the same. The server leaves out what is the default, so that is no difference. */
export const isSameSketch = (a: Sketch, b: Sketch) => {
  if (a === b) return true;
  const [first, second] = [a, b].map((sketch) =>
    JSON.stringify(sketch, (key, value: unknown) =>
      value === false || (key === "type" && value === "corner") ? undefined : value,
    ),
  );
  return isSame(JSON.parse(first!), JSON.parse(second!));
};
