import type { CommandId } from "./commands";

/** Where the tools of a section are, in order. Each of them is in exactly one of the two. */
export interface ToolLists {
  /** Always in sight. With none, the row of the flap-out has the title of the section. */
  column: CommandId[];
  /** Behind that row, which is always there. */
  flapOut: CommandId[];
}

export interface ToolSection extends ToolLists {
  /** What the browser keeps someone's own choice under. Never change it, or that is lost. */
  id: string;
  title: string;
}

/**
 * Which tools are in the tools panel, and where, until someone customizes it. All others are only in
 * the menus. A new tool can go anywhere in here, and shows up there for everyone.
 */
export const TOOL_SECTIONS: ToolSection[] = [
  {
    id: "sketch",
    title: "Sketch",
    column: ["sketch", "pen", "rectangle"],
    flapOut: [
      "circle",
      "arc",
      "conic",
      "polygon",
      "slot",
      "point",
      "construction",
      "project",
      "trace",
      "mirror",
    ],
  },
  {
    id: "reference",
    title: "Reference geometry",
    column: [],
    flapOut: ["plane", "axis", "placePoint", "ucs"],
  },
  {
    id: "constraints",
    title: "Constraints",
    column: ["dimension", "coincident", "level"],
    flapOut: ["parallel", "perpendicular", "tangent", "equal", "symmetric", "regular"],
  },
  {
    id: "solid",
    title: "Solid",
    column: ["extrude", "fillet"],
    flapOut: [
      "revolve",
      "sweep",
      "loft",
      "shell",
      "hole",
      "thread",
      "combine",
      "array",
      "quickBox",
      "quickCylinder",
      "quickSphere",
      "quickPipe",
      "quickCoil",
    ],
  },
  {
    id: "assemble",
    title: "Assemble",
    column: ["insertPart", "movePart", "joint"],
    flapOut: ["putBack", "rigidGroup", "ground", "duplicateWithJoints"],
  },
];
