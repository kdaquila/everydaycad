import type { CommandId } from "@/commands/commands";
import { ToolGroup } from "@/pieces/ToolButton";

import { CommandButton } from "./CommandButton";

const groups: { title: string; tools: CommandId[] }[] = [
  { title: "Sketch", tools: ["sketch", "pen", "rectangle", "circle"] },
  { title: "To build on", tools: ["plane", "axis", "placePoint", "ucs"] },
  {
    title: "Constraints",
    tools: [
      "dimension",
      "coincident",
      "level",
      "tangent",
      "equal",
      "parallel",
      "perpendicular",
      "symmetric",
      "regular",
    ],
  },
  { title: "Solid", tools: ["extrude", "revolve", "quickBox", "quickCylinder", "fillet", "hole"] },
  {
    title: "Assemble",
    tools: ["movePart", "joint", "relationship", "motionLink", "rigidGroup", "ground"],
  },
  { title: "Notes", tools: ["note"] },
];

/** The most used tools. The rest are in the menus. */
export function ToolsPanel() {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] gap-x-3 px-2 pb-3">
      {groups.map(({ title, tools }) => (
        <section key={title}>
          <h3 className="px-0.5 pt-2.5 pb-1.5 text-small font-medium text-muted">{title}</h3>
          <ToolGroup vertical>
            {tools.map((id) => (
              <CommandButton key={id} id={id} />
            ))}
          </ToolGroup>
        </section>
      ))}
    </div>
  );
}
