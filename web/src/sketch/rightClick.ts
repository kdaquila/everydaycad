import { putToolAway } from "./mode";
import { selectItems, useEditing } from "./tools/editing/editing";

/** A right click selects these, for the panel of the selection. What is selected already stays so. */
export function selectByRightClick(items: string[]) {
  putToolAway();
  const { selected } = useEditing.getState();
  if (!items.every((id) => selected.includes(id))) selectItems(items);
}
