import { asShown } from "@/model/said";
import { hover, type Picked } from "@/model/selection";

/** For a row that says what something is: it lights up in the view, as others can have the same words. */
export function lit(thing: Picked | undefined) {
  const light = () => hover(thing ? asShown(thing) : null);
  const stop = () => hover(null);
  return { onPointerEnter: light, onPointerLeave: stop, onFocus: light, onBlur: stop };
}
