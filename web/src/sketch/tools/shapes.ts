import type { DrawingTool } from "../tools";
import { byClicks } from "./shapes/byClicks";
import type { Corner } from "./shapes/draft";
import * as shapes from "./shapes/shapes";
import { SidesField, sidesNow } from "./shapes/sides";

type Two = [Corner, Corner];
type Three = [Corner, Corner, Corner];
type Four = [Corner, Corner, Corner, Corner];

export const tools: DrawingTool[] = [
  byClicks<Two>({
    id: "rectangle",
    hints: ["Click the first corner.", "Click the opposite corner."],
    tooSmall:
      "Click a corner that is neither level with the first one nor straight above or below it.",
    add: shapes.addRectangle,
  }),
  byClicks<Two>({
    id: "centerRectangle",
    hints: ["Click the center.", "Click a corner."],
    tooSmall:
      "Click a corner that is neither level with the center nor straight above or below it.",
    add: shapes.addCenterRectangle,
  }),
  byClicks<Three>({
    id: "threeRectangle",
    hints: ["Click the first corner.", "Click the next corner.", "Click the third corner."],
    tooSmall: "Click further away from the first side, so that the rectangle has a width.",
    add: shapes.addThreeRectangle,
  }),
  byClicks<Two>({
    id: "midLine",
    hints: ["Click the middle of the line.", "Click one end."],
    add: shapes.addMidLine,
  }),
  byClicks<Two>({
    id: "circle",
    hints: ["Click the center.", "Click to set the radius."],
    add: shapes.addCircle,
  }),
  byClicks<Two>({
    id: "twoCircle",
    hints: ["Click one side of the circle.", "Click the opposite side."],
    add: shapes.addTwoCircle,
  }),
  byClicks<Three>({
    id: "threeCircle",
    hints: [
      "Click a place the circle goes through.",
      "Click a second place.",
      "Click a third place.",
    ],
    tooSmall: "Those three are in line. Click further away from the line through the first two.",
    add: shapes.addThreeCircle,
  }),
  byClicks<Three>({
    id: "touchTwoCircle",
    hints: [
      "Click a line, arc or circle to touch.",
      "Click a second one to touch.",
      "Click to set the radius.",
    ],
    tooSmall: "No circle touches both from there. Click somewhere else.",
    touches: 2,
    add: shapes.addTouchTwoCircle,
  }),
  byClicks<Three>({
    id: "touchThreeCircle",
    hints: [
      "Click a line, arc or circle to touch.",
      "Click a second one to touch.",
      "Click a third one to touch.",
    ],
    tooSmall: "No circle touches all three. Click another one.",
    touches: 3,
    add: shapes.addTouchThreeCircle,
  }),
  byClicks<Three>({
    id: "arc",
    hints: ["Click one end.", "Click the other end.", "Click a place the arc goes through."],
    tooSmall: "Click further away from the line between the ends, so that the arc bends.",
    add: shapes.addArc,
  }),
  byClicks<Three>({
    id: "centerArc",
    hints: [
      "Click the center.",
      "Click one end.",
      "Go around the center, and click the other end.",
    ],
    tooSmall: "Click further away from the first end.",
    turns: true,
    add: shapes.addCenterArc,
  }),
  byClicks<Two>({
    id: "tangentArc",
    hints: ["Click the end of a line or arc.", "Click the other end of the new arc."],
    tooSmall: "Click further to the side, so that the arc bends.",
    goesOn: true,
    add: shapes.addTangentArc,
  }),
  byClicks<Four>({
    id: "conic",
    hints: [
      "Click one end.",
      "Click the other end.",
      "Click the corner that both ends point to.",
      "Click a place the curve goes through.",
    ],
    whyNot: shapes.whyNotCorner,
    guides: ([a, b, corner]) => (a && b && corner ? [[a.at, corner.at, b.at]] : []),
    add: shapes.addConic,
  }),
  byClicks<Two>({
    id: "polygon",
    hints: ["Click the center.", "Click a corner."],
    add: (draft, places) => shapes.addPolygon(draft, places, sidesNow()),
    Options: SidesField,
  }),
  byClicks<Two>({
    id: "midSidePolygon",
    hints: ["Click the center.", "Click the middle of a side."],
    add: (draft, places) => shapes.addMidSidePolygon(draft, places, sidesNow()),
    Options: SidesField,
  }),
  byClicks<Three>({
    id: "edgePolygon",
    hints: [
      "Click one end of a side.",
      "Click the other end of that side.",
      "Click on which side of it the polygon goes.",
    ],
    tooSmall: "Click on one side or the other.",
    add: (draft, places) => shapes.addEdgePolygon(draft, places, sidesNow()),
    Options: SidesField,
  }),
  byClicks<Three>({
    id: "slot",
    hints: [
      "Click the center of one round end.",
      "Click the center of the other end.",
      "Click to set the width.",
    ],
    tooSmall: "Click further away from the middle of the slot, so that it has a width.",
    add: shapes.addSlot,
  }),
  byClicks<Three>({
    id: "centerSlot",
    hints: [
      "Click the middle of the slot.",
      "Click the center of one round end.",
      "Click to set the width.",
    ],
    tooSmall: "Click further away from the middle of the slot, so that it has a width.",
    add: shapes.addCenterSlot,
  }),
  byClicks<Three>({
    id: "endSlot",
    hints: [
      "Click the tip of one end.",
      "Click the tip of the other end.",
      "Click to set the width.",
    ],
    tooSmall: "Click closer to the slot, but not on its middle. It can't be wider than it is long.",
    add: shapes.addEndSlot,
  }),
  byClicks<Four>({
    id: "arcSlot",
    hints: [
      "Click the center of one round end.",
      "Click the center of the other end.",
      "Click a place the middle of the slot goes through.",
      "Click to set the width.",
    ],
    tooSmall: "Click closer to the slot, but not on its middle.",
    whyNot: shapes.whyNotBent,
    guides: shapes.middleOfArcSlot,
    add: shapes.addArcSlot,
  }),
  byClicks<[Corner]>({
    id: "point",
    hints: ["Click where the point goes."],
    tooSmall: "There's already a point here.",
    add: shapes.addPoint,
  }),
];
