import type * as reshape from "@/sketch/tools/editing/reshape";
import type { EcadFile, Sketch } from "@/format";
import type * as edits from "@/state/edits";
import type * as removing from "@/state/removing";

import type { CommandId } from "./commands";

/*
 * How Python does everything that the app can do. `docs/python-api.md` is the guide to it, and this is
 * how it stays complete: a command or an edit without a line here fails the checks. So does one with
 * something that Python doesn't have.
 */

/** What to use, such as `Model.add_part` or `Model.picture(cut)`, or why there is nothing. */
export type InPython = readonly string[] | { why: string };

const why = (text: string): InPython => ({ why: text });

/** Only for commands that aren't built. Once one is, it needs a real answer. */
export const NOT_BUILT = why("The app doesn't have it yet either.");
const LOOKING = why(
  "Only turns or changes what a person looks at. A picture has a view of its own.",
);
const WINDOW = why("Only about the window of the app.");

export const COMMANDS: Record<CommandId, InPython> = {
  newDocument: ["Model.add_document"],
  renameDocument: ["Document.rename"],
  duplicateDocument: ["Document.duplicate"],
  deleteDocument: ["Document.remove"],
  newFile: ["new", "Model.save"],
  open: ["open"],
  openElsewhere: ["open"],
  renameFile: ["Model.rename_file"],
  save: ["Model.save"],
  import: ["Model.import_file", "Model.update_import", "Sketch.import_file"],
  export: ["Model.export"],
  undo: ["history", "PastVersion.open"],
  redo: ["history", "PastVersion.open"],
  copy: ["Sketch.copy"],
  paste: ["Sketch.copy", "Sketch.copy(to)"],
  delete: [
    "Step.remove",
    "Part.remove",
    "Joint.remove",
    "Relationship.remove",
    "MotionLink.remove",
    "Note.remove",
    "Sketch.remove_items",
  ],
  dissolve: ["Sketch.close_gap", "Sketch.remove_items"],
  rename: [
    "Step.rename",
    "Part.rename",
    "Joint.rename",
    "Relationship.rename",
    "MotionLink.rename",
  ],
  group: ["Step.group"],
  ungroup: ["Step.group"],
  nextProblem: ["Model.problems"],
  search: WINDOW,
  sketch: ["Model.add_sketch", "Part.add_sketch"],
  editSketch: ["Model.sketches"],
  plane: ["Model.add_plane", "Part.add_plane"],
  axis: ["Model.add_axis", "Part.add_axis"],
  placePoint: ["Model.add_point", "Part.add_point"],
  ucs: ["Model.add_ucs", "Part.add_ucs"],
  editPlane: [
    "Plane.place",
    "Plane.lean",
    "Plane.put_on",
    "Axis.place",
    "Point.place",
    "Ucs.place",
  ],
  pen: ["Sketch.path"],
  rectangle: ["Sketch.rectangle"],
  circle: ["Sketch.circle"],
  arc: ["Sketch.arc"],
  conic: ["Sketch.conic"],
  polygon: ["Sketch.polygon"],
  slot: ["Sketch.slot"],
  point: ["Sketch.point"],
  project: ["Sketch.project"],
  trace: ["Sketch.trace", "Sketch.place_picture", "Sketch.scale_picture", "Sketch.remove_picture"],
  extrude: ["Part.extrude", "Part.extrude(widths)", "Part.cut", "Part.cut(taper)"],
  editExtrude: [
    "Extrude.resize",
    "Extrude.pick_areas",
    "Extrude.operation",
    "Extrude.reverse",
    "Extrude.keep_lines",
    "Extrude.taper",
    "Extrude.end_size",
    "Extrude.about",
    "Extrude.widths",
    "Extrude.put_in",
  ],
  revolve: ["Part.revolve"],
  editRevolve: [
    "Revolve.resize",
    "Revolve.turn_around",
    "Revolve.pick_areas",
    "Revolve.operation",
    "Revolve.reverse",
    "Revolve.keep_lines",
    "Revolve.put_in",
  ],
  sweep: ["Part.sweep", "Part.sweep(round_corners)", "Helix"],
  editSweep: [
    "Sweep.follow",
    "Sweep.round_corners",
    "Sweep.pick_areas",
    "Sweep.operation",
    "Sweep.keep_lines",
    "Sweep.put_in",
  ],
  loft: NOT_BUILT,
  quickBox: ["Sketch.rectangle", "Part.extrude", "Part.cut"],
  quickCylinder: ["Sketch.circle", "Part.extrude", "Part.cut"],
  note: ["Part.add_note"],
  hole: ["Part.hole", "screw"],
  fillet: ["Part.fillet", "Part.chamfer"],
  editBlend: [
    "Fillet.add_edges",
    "Fillet.remove_edges",
    "Fillet.resize",
    "Chamfer.add_edges",
    "Chamfer.remove_edges",
    "Chamfer.resize",
  ],
  shell: NOT_BUILT,
  pattern: NOT_BUILT,
  mirror: ["Sketch.mirror"],
  dimension: ["Sketch.dimension", "Sketch.set_dimension", "Sketch.remove_dimension"],
  coincident: ["Sketch.coincident", "Sketch.midpoint"],
  level: ["Sketch.horizontal", "Sketch.vertical"],
  tangent: ["Sketch.tangent"],
  equal: ["Sketch.equal"],
  parallel: ["Sketch.parallel"],
  perpendicular: ["Sketch.perpendicular"],
  symmetric: ["Sketch.symmetric"],
  regular: ["Sketch.regular"],
  rattle: ["Sketch.freedoms", "Sketch.sway", "Sketch.loose"],
  material: ["Part.material", "Part.color"],
  newVariable: ["Model.set_variable"],
  movePart: ["Part.move", "Part.turn", "Part.place", "Part.drag"],
  putBack: ["Part.put_back"],
  joint: [
    "Model.add_rigid",
    "Model.add_revolute",
    "Model.add_slider",
    "Model.add_cylindrical",
    "Model.add_pin_slot",
    "Model.add_planar",
    "Model.add_ball",
  ],
  relationship: [
    "Model.add_align",
    "Model.add_angle",
    "Model.add_center",
    "Model.add_tangent",
    "Relationship.offset",
    "Relationship.angle",
    "Relationship.reverse",
    "Relationship.left",
  ],
  motionLink: ["Model.add_motion_link", "MotionLink.ratio", "MotionLink.reverse"],
  insertPart: ["Model.insert_part", "Insert.original"],
  duplicateWithJoints: ["Document.duplicate_parts"],

  front: ["Model.picture(view)"],
  right: ["Model.picture(view)"],
  top: ["Model.picture(view)"],
  back: ["Model.picture(view)"],
  left: ["Model.picture(view)"],
  bottom: ["Model.picture(view)"],
  opposite: LOOKING,
  turnLeft: LOOKING,
  turnRight: LOOKING,
  turnUp: LOOKING,
  turnDown: LOOKING,
  zoomIn: LOOKING,
  zoomOut: LOOKING,
  zoomToFit: LOOKING,
  zoomToSelection: NOT_BUILT,
  backToSketch: LOOKING,
  home: LOOKING,
  orthographic: LOOKING,
  snapping: why("Helps a mouse. A script gives the sizes themselves."),
  showGrid: LOOKING,
  showOrigin: LOOKING,
  xray: LOOKING,
  section: ["Model.picture(cut)"],
  editSection: ["Model.picture(cut)"],
  flipSection: ["Model.picture(cut)"],
  wireframe: LOOKING,
  shaded: LOOKING,
  edges: LOOKING,
  materials: LOOKING,
  studio: ["Model.picture(light)"],
  workshop: ["Model.picture(light)"],
  outdoors: ["Model.picture(light)"],
  history: ["history", "compare", "PastVersion.changes"],
  modelLayout: WINDOW,
  saveLayout: WINDOW,
};

/** The names of the functions in a module that give back one of these. */
type Making<Module, Made> = {
  [Name in keyof Module]: Module[Name] extends (...given: never[]) => infer Result
    ? Extract<Result, Made> extends never
      ? never
      : Name
    : never;
}[keyof Module];

const IDS = why("Keeps ids apart when two people add something at once. `Model.save` does that.");

/** Every change to a file, in `state/`. */
export const FILE_EDITS: Record<
  Making<typeof edits, EcadFile> | Making<typeof removing, EcadFile>,
  InPython
> = {
  newFile: ["new"],
  addDocument: ["Model.add_document"],
  renameDocument: ["Document.rename"],
  removeDocument: ["Document.remove"],
  duplicateDocument: ["Document.duplicate"],
  changeIds: IDS,
  addSketch: ["Model.add_sketch", "Part.add_sketch"],
  changeSketch: ["Model.sketches"],
  putOn: ["Sketch.put_on"],
  addExtrude: ["Part.extrude", "Part.cut", "Part.revolve", "Part.sweep"],
  addHoles: ["Part.hole"],
  extrudePart: ["Model.add_part", "Part.extrude", "Part.revolve", "Part.sweep"],
  changeExtrude: [
    "Extrude.resize",
    "Extrude.operation",
    "Extrude.taper",
    "Extrude.end_size",
    "Extrude.about",
    "Extrude.widths",
    "Extrude.put_in",
    "Revolve.resize",
    "Sweep.follow",
  ],
  addImports: ["Model.import_file"],
  updateImports: ["Model.update_import", "Import.solid"],
  addInsert: ["Model.insert_part"],
  changeInsert: ["Insert.original"],
  addRounds: ["Part.fillet", "Part.chamfer"],
  changeRounds: ["Fillet.resize", "Chamfer.resize"],
  putTrimmed: ["Sketch.trim"],
  followAreas: why("Every change to a sketch in Python does it."),
  followPaths: why("Every change to a sketch in Python does it."),
  renameStep: ["Step.rename"],
  renamePart: ["Part.rename"],
  groupSteps: ["Step.group"],
  removeStep: ["Step.remove"],
  addMarker: ["Model.add_plane", "Model.add_axis", "Model.add_point", "Model.add_ucs"],
  changeMarker: ["Plane.place", "Axis.place", "Point.place", "Ucs.place"],
  putJoint: [
    "Model.add_revolute",
    "Model.add_rigid",
    "Model.add_slider",
    "Model.add_cylindrical",
    "Model.add_pin_slot",
    "Model.add_planar",
    "Model.add_ball",
  ],
  renameJoint: ["Joint.rename", "Relationship.rename"],
  putLink: ["Model.add_motion_link", "MotionLink.ratio", "MotionLink.reverse"],
  renameLink: ["MotionLink.rename"],
  addNote: ["Part.add_note"],
  changeNote: ["Note.text", "Note.pin", "Note.done"],
  changeLook: ["Part.material", "Part.color"],
  placeParts: ["Part.place", "Part.put_back"],
  removeNote: ["Note.remove"],
  addVariable: ["Model.set_variable"],
  changeVariable: ["Model.set_variable", "Model.rename_variable"],
  removeVariable: ["Model.remove_variable"],
  carryOut: ["Step.remove", "Part.remove", "Step.dependents"],
  carryOutCopies: ["Part.remove", "Document.remove"],
  settled: ["Document.settle"],
};

type Reshaped = Sketch | { sketch: Sketch };
const SOLVED = why("A step on the way in other changes. Python writes down where things are too.");

/** Every change to the lines of a sketch. */
export const SKETCH_EDITS: Record<Making<typeof reshape, Reshaped>, InPython> = {
  changePoint: SOLVED,
  withType: SOLVED,
  whereShown: SOLVED,
  writeDown: SOLVED,
  settle: SOLVED,
  keepHandles: SOLVED,
  setHandle: ["Sketch.set_handle"],
  setType: ["Sketch.set_point_type"],
  bendOrStraighten: ["Sketch.bend", "Sketch.straighten"],
  switchConstruction: ["Sketch.set_construction"],
  remove: ["Sketch.remove_items"],
  dissolve: ["Sketch.close_gap", "Sketch.remove_items"],
  split: ["Sketch.split"],
  setRho: ["Sketch.set_rho"],
};

/** What the app has in a panel, a menu or on the drawing, and not as a command. */
export const ELSEWHERE: Record<string, InPython> = {
  "drag something in a sketch": ["Sketch.drag"],
  "move, turn and copy in a sketch": [
    "Sketch.move",
    "Sketch.turn",
    "Sketch.copy",
    "Sketch.let_turn",
  ],
  "trim a line": ["Sketch.trim"],
  "move the label of a dimension": ["Sketch.set_label"],
  "show a radius as a diameter": ["Sketch.remove_dimension", "Sketch.dimension(kind)"],
  "pick the areas of a sketch": ["Sketch.areas", "Sketch.area_at"],
  "measure what is selected": ["Edge.length", "Face.area", "distance", "angle"],
  "find where parts overlap": ["Model.overlaps"],
  "see what a removal takes along": ["Step.dependents", "Part.dependents"],
  "go back to a version": ["PastVersion.open", "Model.save"],
  "choose between two changes": ["ConflictError", "Model.save(choose)"],
  "undo what someone else did": ["history", "PastVersion.undo", "Model.save"],
  "see which solids are in a file": ["Import.solids"],
  "set the size of an imported drawing": ["Sketch.import_file(width)", "Sketch.scale_drawing"],
  "let go of an imported drawing": ["Sketch.drawings", "Sketch.let_go"],
  "give a version a name": ["PastVersion.rename"],
};
