import { isAsDrawn, onAsDrawn } from "./open";
import { useSelection } from "./selection";
import { useLeftOn } from "./twins";

/*
 * Tools start with nothing selected. What was selected right before that still says which one of the
 * copies that are inside each other is meant, until the tool is done or something else is selected.
 */

const forget = () => useLeftOn.setState({ selected: [] });

/** Called once, when the app starts. */
export function keepLeftOn() {
  useSelection.subscribe(({ selected }, before) => {
    if (selected === before.selected) return;
    if (selected.length) forget();
    else if (before.selected.length && !isAsDrawn()) {
      useLeftOn.setState({ selected: before.selected });
      // The tool opens straight after this, if one does.
      queueMicrotask(() => {
        if (!isAsDrawn()) forget();
      });
    }
  });
  onAsDrawn(() => {
    if (!isAsDrawn()) forget();
  });
}
