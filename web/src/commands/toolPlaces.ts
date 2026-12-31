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
  /** The headings in its flap-out, with the tools that belong under each. All others come last. */
  groups?: ToolGroups;
}

type ToolGroups = readonly { label: string; tools: readonly CommandId[] }[];

/** The ways to draw each shape. The sketch's flap-out has them together, and so does the Create menu. */
export const SHAPE_TOOLS: ToolGroups = [
  { label: "Line", tools: ["pen", "midLine"] },
  { label: "Rectangle", tools: ["rectangle", "centerRectangle", "threeRectangle"] },
  {
    label: "Circle",
    tools: ["circle", "twoCircle", "threeCircle", "touchTwoCircle", "touchThreeCircle"],
  },
  { label: "Arc", tools: ["arc", "centerArc", "tangentArc"] },
  { label: "Slot", tools: ["slot", "centerSlot", "endSlot", "arcSlot"] },
  { label: "Polygon", tools: ["polygon", "midSidePolygon", "edgePolygon"] },
];

/** The tools of a flap-out under their headings, in the order they have. Without any, all are in one. */
export function inGroups(
  tools: CommandId[],
  groups: ToolGroups | undefined,
): { label?: string; tools: CommandId[] }[] {
  if (!groups) return [{ tools }];
  const grouped = groups.map(({ label, tools: own }) => ({
    label,
    tools: tools.filter((tool) => own.includes(tool)),
  }));
  const others = tools.filter((tool) => !groups.some((group) => group.tools.includes(tool)));
  return [...grouped, { label: "Other", tools: others }].filter((group) => group.tools.length);
}

/** The same in one list, so that a tool is always beside the others of its group. */
export const sortedInGroups = (tools: CommandId[], groups: ToolGroups | undefined) =>
  inGroups(tools, groups).flatMap((group) => group.tools);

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
      "midLine",
      "centerRectangle",
      "threeRectangle",
      "circle",
      "twoCircle",
      "threeCircle",
      "touchTwoCircle",
      "touchThreeCircle",
      "arc",
      "centerArc",
      "tangentArc",
      "slot",
      "centerSlot",
      "endSlot",
      "arcSlot",
      "polygon",
      "midSidePolygon",
      "edgePolygon",
      "conic",
      "point",
      "construction",
      "project",
      "trace",
      "mirror",
    ],
    groups: SHAPE_TOOLS,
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
