import type { CommandId } from "./commands";

export interface ToolSection {
  title: string;
  /** Always in sight. With none, the row of the flap-out has the title of the section. */
  column: CommandId[];
  /** Behind that row. With none, there is no row. */
  flapOut: CommandId[];
}

/** Which tools are in the tools panel, and where. All others are only in the menus. */
export const TOOL_SECTIONS: ToolSection[] = [
  {
    title: "Sketch",
    column: ["sketch", "pen", "rectangle", "circle"],
    flapOut: ["arc", "conic", "polygon", "slot", "point", "project", "trace", "mirror"],
  },
  { title: "Reference geometry", column: [], flapOut: ["plane", "axis", "placePoint", "ucs"] },
  {
    title: "Constraints",
    column: ["dimension", "coincident", "level", "parallel", "perpendicular"],
    flapOut: ["tangent", "equal", "symmetric", "regular"],
  },
  {
    title: "Solid",
    column: ["extrude", "fillet"],
    flapOut: ["revolve", "sweep", "hole", "quickBox", "quickCylinder"],
  },
  {
    title: "Assemble",
    column: ["insertPart", "movePart", "joint"],
    flapOut: [
      "putBack",
      "relationship",
      "motionLink",
      "rigidGroup",
      "ground",
      "duplicateWithJoints",
    ],
  },
  { title: "Notes", column: ["note"], flapOut: [] },
];
