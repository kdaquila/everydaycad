import { commandOf } from "@/commands/commands";
import { Button } from "@/components/ui/button";
import { Icon } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { defaultOf, isSameLists } from "@/state/toolChoice";
import { say } from "@/state/window";

import { cancelCustomizing, finishCustomizing, listOf, resetTools, useCustomizing } from "./state";
import { HOW, ToolList } from "./ToolList";

/** Says to screen readers where the tool is that the keyboard moves. */
function HeldPlace() {
  const { held, lists } = useCustomizing();
  let words = "";
  if (held?.by === "keys") {
    const list = listOf(held.tool, lists);
    const [index, count] = [lists[list].indexOf(held.tool) + 1, lists[list].length];
    const place = list === "column" ? "in the column" : "in the flap-out";
    words = `${commandOf(held.tool).name}: ${place}, ${index} of ${count}`;
  }
  return <output className="sr-only">{words}</output>;
}

/** What a flap-out has in it while its section is being customized. */
export function CustomizeBox({ section }: { section: string }) {
  const usual = defaultOf(section);
  const isDefault = useCustomizing(({ lists }) => isSameLists(lists, usual));
  const whyNotReset = isDefault ? "The tools are in their default places." : undefined;
  return (
    <>
      <h4 className="px-2 pt-1 pb-1.5 text-small text-muted">Customize {usual.title}</h4>
      <ToolList list="flapOut" />
      <HeldPlace />
      <p id={HOW} className="px-2 pt-1.5 text-small text-muted">
        Drag tools between the panel and this list. With the keyboard, Space picks one up and the
        arrow keys move it.
      </p>
      <div className="mx-1 my-1.5 h-px shrink-0 bg-border" />
      <Tip name="Reset to default" whyNot={whyNotReset}>
        <Button
          className="justify-start px-2 aria-disabled:text-unavailable"
          onClick={() => (whyNotReset ? say(whyNotReset) : resetTools())}
        >
          <Icon name="undo" />
          Reset to default
        </Button>
      </Tip>
      <div className="mt-1.5 flex gap-1.5">
        <Button
          variant="main"
          className="flex-1"
          onClick={({ detail }) => finishCustomizing(detail === 0)}
        >
          OK
        </Button>
        <Button className="flex-1" onClick={({ detail }) => cancelCustomizing(detail === 0)}>
          Cancel
        </Button>
      </div>
    </>
  );
}
