import type { DrawingTool } from "../tools";
import { byClicks } from "./shapes/byClicks";
import type { Corner } from "./shapes/draft";
import {
  addArc,
  addConic,
  whyNotCorner,
  addCircle,
  addPoint,
  addPolygon,
  addRectangle,
  addSlot,
} from "./shapes/shapes";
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
    add: addRectangle,
  }),
  byClicks<Two>({
    id: "circle",
    hints: ["Click the center.", "Click to set the radius."],
    add: addCircle,
  }),
  byClicks<Three>({
    id: "arc",
    hints: ["Click one end.", "Click the other end.", "Click a place the arc goes through."],
    tooSmall: "Click further away from the line between the ends, so that the arc bends.",
    add: addArc,
  }),
  byClicks<Four>({
    id: "conic",
    hints: [
      "Click one end.",
      "Click the other end.",
      "Click the corner that both ends point to.",
      "Click a place the curve goes through.",
    ],
    whyNot: whyNotCorner,
    guides: ([a, b, corner]) => (a && b && corner ? [[a.at, corner.at, b.at]] : []),
    add: addConic,
  }),
  byClicks<Two>({
    id: "polygon",
    hints: ["Click the center.", "Click a corner."],
    add: (draft, places) => addPolygon(draft, places, sidesNow()),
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
    add: addSlot,
  }),
  byClicks<[Corner]>({
    id: "point",
    hints: ["Click where the point goes."],
    tooSmall: "There's already a point here.",
    add: addPoint,
  }),
];
