import { Dot } from "./Parts";
import { usePivot } from "./pivot";

/** Shows what the view turns around, while it does, over everything else. */
export function PivotDot() {
  const at = usePivot((state) => state.at);
  return at && <Dot key={at.toArray().join()} at={at.toArray()} color="accent" order={10} />;
}
