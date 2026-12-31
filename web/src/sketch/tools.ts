import type { ComponentType } from "react";

import type { Position } from "@/format";

import type { Snapped } from "./snap";

/** Where the mouse is in the sketch. */
export interface Spot extends Snapped {
  /** Exactly under the mouse, for finding what is there. `at` is where a point would land. */
  exact: Position;
  /** Where it would land if there were only the grid. */
  grid: Position;
  /** How long one pixel is in the sketch, in millimeters. */
  pixel: number;
  event: PointerEvent | MouseEvent;
}

/**
 * A tool that draws in the open sketch. Put it in a file of its own in `tools/`, and export a list
 * called `tools`. It is found by itself, and the command with the same id starts it.
 *
 * What is half drawn is the tool's own business. When something is finished, put it in the file with
 * `changeSketch`, in one call, so that it is saved once and is one step to undo. Undo can change the
 * sketch at any time, also while drawing.
 */
export interface DrawingTool {
  /** The id of its command, or "select" for what the mouse does when no tool is in use. */
  id: string;
  /** Whether it takes what is there already. Then nothing shows where a new point would land.
   * A tool that also draws says whether it does right now. */
  isPicking?: boolean | (() => boolean);
  /** What to do next, for the bottom left. Just text. */
  Hint?: ComponentType;
  /** Drawn in the 3D view, in the sketch's x and y. */
  Preview?: ComponentType;
  /** Ordinary controls over the view, such as a dropdown beside a point. `usePixel` says where. */
  Controls?: ComponentType;
  /** Rows in the sketch's panel, such as the number of sides. */
  Options?: ComponentType;

  /** The left button went down. Give back false if there is nothing here to press. */
  press?: (spot: Spot) => boolean | void;
  /**
   * Whether a drag with Alt that starts here is for the tool. All others turn the view, and only a
   * click with Alt is like any other.
   */
  takesAlt?: (spot: Spot) => boolean;
  /** The mouse moved while that press is held. */
  drag?: (spot: Spot) => void;
  /** That press ended. If that was outside the view, this gets the last place it was seen. */
  release?: (spot: Spot) => void;
  /** The mouse moved with nothing held. */
  move?: (spot: Spot) => void;
  /** A click where `press` had nothing. */
  click?: (spot: Spot) => void;
  /** A double click, for a tool where that doesn't mean `stop`. */
  doubleClick?: (spot: Spot) => void;
  /**
   * What a right click here selects, if anything. The tool is put away for that. Dragging with the
   * right button slides the view.
   */
  rightClick?: (spot: Spot) => string[] | undefined;
  /**
   * Enter, Esc, a double click, or another tool was picked. Stop what is being drawn, keep all of it, and say whether there was
   * anything to stop.
   */
  stop?: () => boolean;
  /** Esc, before `stop`. Say whether that did something, or else it stops the tool or goes one step back. */
  escape?: () => boolean;
  /** Delete, or Shift+Delete to also close the gap. Without this, those don't do anything. */
  remove?: (closeGap: boolean) => void;
  /** Undo comes next, or something like it. Save what was finished but still waits for the engine. */
  settle?: () => void;
  /** Another tool was picked, or the sketch was left. This comes after `stop`. Forget everything. */
  leave?: () => void;
  /**
   * The ids of points and shapes that shouldn't be snapped to, as they move with the mouse. With
   * "everything", only the grid counts.
   */
  ignored?: () => string[] | "everything";
}

const files = import.meta.glob<{ tools: DrawingTool[] }>(
  ["./tools/*.{ts,tsx}", "!./tools/*.test.{ts,tsx}"],
  { eager: true },
);

/** The drawing tools that are built, by id. */
export const drawingTools = new Map<string, DrawingTool>();
for (const tool of Object.values(files).flatMap(({ tools }) => tools)) {
  if (drawingTools.has(tool.id)) throw new Error(`Two drawing tools are called ${tool.id}.`);
  drawingTools.set(tool.id, tool);
}

export const toolCalled = (id = "select") => drawingTools.get(id);
