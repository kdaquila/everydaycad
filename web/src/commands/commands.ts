import { saveCamera, switchEdge, whyNotEdge } from "@/cameras/mode";
import { useCameras } from "@/cameras/state";
import { startDeleting, whyNotDelete } from "@/deleting/mode";
import { startCombine, whyNotCombine } from "@/combining/mode";
import { isCombining } from "@/combining/state";
import { setUpRender, whyNotRender } from "@/render/mode";
import { showWholePicture, zoomPicture } from "@/render/zoom";
import { isRendering, useRender, whyNotWhileRendering } from "@/render/state";
import type { IconName } from "@/pieces/Icon";
import { editBlend, startBlend, whyNotBlend, whyNotEditBlend } from "@/blend/mode";
import { isBlending } from "@/blend/state";
import { startExport, whyNotExport } from "@/export/mode";
import { isExporting } from "@/export/state";
import { pickImport, whyNotImport } from "@/importing/mode";
import { isImporting } from "@/importing/state";
import { startDuplicating, whyNotDuplicate } from "@/duplicating/mode";
import { isDuplicating } from "@/duplicating/state";
import { startInserting, whyNotInsert } from "@/inserting/mode";
import { isInserting } from "@/inserting/state";
import { isBringing } from "@/sketch/bringing/state";
import {
  editExtrude,
  startExtrude,
  startRevolve,
  startSweep,
  whyNotEditExtrude,
  whyNotExtrude,
} from "@/extrude/mode";
import { isMaking } from "@/extrude/state";
import {
  groupSelected,
  nextProblem,
  startRename as startRenaming,
  ungroupSelected,
  whyNotGroup,
  whyNotNextProblem,
  whyNotRename,
  whyNotUngroup,
} from "@/list/actions";
import {
  areAxesShown,
  areHidden,
  hideOthers,
  isKindShown,
  showAll,
  switchAxes,
  switchHidden,
  switchKind,
  whyNotAxes,
  whyNotHide,
  whyNotHideOthers,
  whyNotShowAll,
} from "@/hiding/mode";
import { selectAtEnd, whyNotAtEnd } from "@/hiding/atEnd";
import { showAllSteps, showUpTo, whyNotShowAllSteps, whyNotShowUpTo } from "@/hiding/marker";
import { startHole, whyNotHole } from "@/hole/mode";
import { isDrilling } from "@/hole/state";
import { startQuick, whyNotPipe, whyNotQuick } from "@/quick/mode";
import { useQuick } from "@/quick/state";
import { startJoint, whyNotJoint } from "@/joint/mode";
import { copyNames, whyNotCopyName } from "@/model/copyName";
import { whyNotSelected } from "@/model/works";
import { isJointing } from "@/joint/state";
import { isGroundOn, switchGround, whyNotGround } from "@/grouping/ground";
import { startRigidGroup, whyNotRigidGroup } from "@/grouping/mode";
import { isGrouping } from "@/grouping/state";
import { startBrowsing, startSaveAs } from "@/leaving/browsing";
import { copyPath, whyNotCopyPath } from "@/leaving/copyPath";
import { isEnding, putBack, switchMove, whyNotMove, whyNotPutBack } from "@/move/mode";
import { isMoving } from "@/move/state";
import { type Kind, usePlane } from "@/plane/state";
import { editPlaced, startPlacing, whyNotEditPlaced, whyNotPlace } from "@/plane/mode";
import { copyDocument, dropDocument, makeDocument, startDraft } from "@/leaving/moves";
import {
  flipSection,
  openSection,
  switchSection,
  whyNotEditSection,
  whyNotFlip,
  whyNotSection,
} from "@/section/mode";
import { useSection } from "@/section/state";
import { isDraft } from "@/server/drafts";
import { useServer } from "@/server/store";
import {
  backToSketch,
  editSketch,
  selectedStep,
  startSketch,
  startTool,
  whyNotBack,
  whyNotOpen,
  whyNotStart,
  settleTool,
} from "@/sketch/mode";
import { startRattle, stopRattle, useRattle } from "@/sketch/rattle";
import { copySelected, paste, whyNotCopy, whyNotPaste } from "@/sketch/moving/clipboard";
import { editLoft, startLoft, whyNotEditLoft, whyNotLoft } from "@/loft/mode";
import { isLofting } from "@/loft/state";
import { editArray, startArray, whyNotEditArray, whyNotArray } from "@/array/mode";
import { editShell, startShell, whyNotEditShell, whyNotShell } from "@/shell/mode";
import { editThread, startThread, whyNotEditThread, whyNotThread } from "@/thread/mode";
import { isArraying } from "@/array/state";
import { editMirror, startMirror, whyNotEditMirror, whyNotMirror } from "@/mirror/mode";
import { isMirroring } from "@/mirror/state";
import { isShelling } from "@/shell/state";
import { isThreading } from "@/thread/state";
import { useSketch } from "@/sketch/state";
import { runConstruction, whyNotConstruction } from "@/sketch/construction";
import { constrainSelected } from "@/sketch/tools/constraints";
import { startMirror as startSketchMirror } from "@/sketch/tools/mirror";
import type { ToolId } from "@/sketch/tools/constraints/pairing";
import { drawingTools, toolCalled } from "@/sketch/tools";
import { askToSave } from "@/state/askToSave";
import {
  canRedo,
  canUndo,
  changeUnit,
  currentDocument,
  redo,
  undo,
  whyNoDocument,
  whyNoFile,
  whyNotDeleteDocument,
  whyNotRenameFile,
  whyNotSaveAs,
} from "@/state/file";
import { startVariable, useNewVariable } from "@/variables/newVariable";
import { afterAdding, isAdding } from "@/sketch/adding";
import { startDimension } from "@/sketch/dimensions/start";
import { hidePanel, isShown, say, showPanel, startRename, useWindow } from "@/state/window";
import { resetPanels } from "@/state/arrangement";
import type { Light } from "@/view/looks";
import {
  face,
  goHome,
  isOrthographic,
  isSeeThrough,
  switchProjection,
  switchTransparency,
  turnAround,
  turnBy,
  useView,
  zoomBy,
  zoomToFit,
} from "@/view/view";
import { zoomToSelection } from "@/view/zoomToSelection";
import type { LengthUnit } from "@/units/lengths";
import { lengthsNow } from "@/units/now";

export const MENUS = ["File", "Edit", "View", "Create", "Modify", "Assemble"] as const;

export interface Command {
  id: string;
  name: string;
  /** Left out for what has a place of its own. The search finds it all the same. */
  menu?: (typeof MENUS)[number];
  /** The line of the menu that opens a smaller menu with this in it. */
  under?: string;
  /** Where it is, if not in a menu. The search says so. */
  where?: string;
  icon: IconName;
  /** Names as `keyOf` gives them. The first one is shown. */
  keys?: string[];
  /** What it does, for tools whose name doesn't say it all. */
  help?: string;
  /** Other words that the search finds it by. */
  also?: string;
  /** Draws a line above it in its menu. */
  startsGroup?: boolean;
  /** For things that are switched on and off. */
  isOn?: () => boolean;
  /** `isOn` says something about what is selected, and not that a tool is open. */
  isAboutSelected?: boolean;
  /** For what this browser can never do. It isn't in the menus or the search then. */
  isHidden?: () => boolean;
  /** Why it can't be used right now, or nothing when it can. */
  whyNot?: () => string | undefined;
  run: () => void;
}

const whyNotSketching = () => (useSketch.getState().open ? undefined : "Open a sketch first.");

/** A tool that draws in the open sketch. It works as soon as `sketch/tools/` has one with this id. */
const drawing = <const Id extends string>(
  command: Omit<Command, "id" | "menu" | "run" | "whyNot" | "isOn"> & { id: Id },
): Command & { id: Id } => ({
  ...command,
  menu: "Create",
  whyNot: () =>
    drawingTools.has(command.id) ? whyNotSketching() : `${command.name} isn't built yet.`,
  isOn: () => useSketch.getState().tool === command.id,
  run: () => startTool(command.id),
});

/** A tool that makes reference geometry: something to build on or measure from. */
const placing = <const Id extends string>(
  kind: Kind,
  command: Omit<Command, "id" | "menu" | "run" | "whyNot" | "isOn"> & { id: Id },
): Command & { id: Id } => ({
  ...command,
  menu: "Create",
  whyNot: whyNotPlace,
  isOn: () => usePlane.getState().draft?.kind === kind,
  run: () => startPlacing(kind),
});

const isRealistic = () => useView.getState().shading === "realistic";
const isWireframe = () => useView.getState().edges && useView.getState().transparency === 1;

function switchWireframe() {
  const { transparency, lastTransparency } = useView.getState();
  if (isWireframe()) useView.setState({ transparency: 0 });
  // Alt+Z still goes back to what there was before.
  else
    useView.setState({
      edges: true,
      transparency: 1,
      lastTransparency: transparency || lastTransparency,
    });
}

/** A light for Realistic. */
const lighting = <const Id extends Light>(
  command: Omit<Command, "id" | "menu" | "icon" | "run" | "isOn" | "whyNot"> & { id: Id },
): Command & { id: Id } => ({
  ...command,
  menu: "View",
  icon: "light",
  whyNot: () => (isRealistic() ? undefined : "Turn on Realistic first."),
  isOn: () => useView.getState().light === command.id,
  run: () => useView.setState({ light: command.id }),
});

/** A tool that holds things in the open sketch. If what is selected fits, it does that right away. */
const constraint = <const Id extends ToolId>(
  command: Omit<Command, "id" | "menu" | "run" | "whyNot" | "isOn"> & { id: Id },
): Command & { id: Id } => ({
  ...command,
  menu: "Modify",
  whyNot: whyNotSketching,
  isOn: () => useSketch.getState().tool === command.id,
  run: () => {
    if (!constrainSelected(command.id)) startTool(command.id);
  },
});

/** The tool that deletes things in the open sketch. */
function remover() {
  const { open, tool } = useSketch.getState();
  return open && toolCalled(tool)?.remove;
}

const whyNotRemove = () => (remover() ? undefined : "Put the tool away with Esc first.");

/** One of the units that the open file can be in. */
const measuring = <const Id extends string>(
  unit: LengthUnit,
  command: Pick<Command, "name" | "also"> & { id: Id },
): Command & { id: Id } => ({
  ...command,
  menu: "File",
  under: "Units",
  icon: "dimension",
  isOn: () => !whyNoFile() && lengthsNow().unit === unit,
  whyNot: whyNoFile,
  run: () => changeUnit(unit),
});

const currentId = () => currentDocument()?.id ?? "";
const STEP = Math.PI / 12;

/** For a file, this is only useful after something went wrong. */
function whyNotSave() {
  const { name, saved, connection } = useServer.getState();
  if (whyNoFile()) return whyNoFile();
  if (isDraft(name) && connection !== "connected")
    return "There's no connection. The draft can be saved once that is back.";
  if (isDraft(name)) return undefined;
  if (saved) return "Everything is saved. That happens by itself after each change.";
  if (connection !== "connected") return "There's no connection. It saves once that is back.";
  return undefined;
}

const list = [
  {
    id: "newFile",
    name: "New draft",
    menu: "File",
    icon: "plus",
    help: "Starts with an empty file. It is only on the disk once you save it.",
    run: startDraft,
  },
  {
    id: "open",
    name: "Open file…",
    menu: "File",
    icon: "file",
    run: () => useWindow.setState({ fileDialog: "open" }),
  },
  {
    id: "openElsewhere",
    name: "Open from another folder…",
    menu: "File",
    icon: "folder",
    run: startBrowsing,
  },
  {
    id: "renameFile",
    name: "Rename file…",
    menu: "File",
    icon: "rename",
    whyNot: whyNotRenameFile,
    run: () => useWindow.setState({ fileDialog: "rename" }),
  },
  {
    id: "copyPath",
    name: "Copy file path",
    menu: "File",
    icon: "copy",
    help: "Copies where the open file is on this computer. Paste it into a chat to tell an agent which file to work on.",
    also: "folder location agent",
    whyNot: whyNotCopyPath,
    run: copyPath,
  },
  {
    id: "save",
    name: "Save",
    menu: "File",
    icon: "save",
    keys: ["Ctrl+S"],
    whyNot: whyNotSave,
    run: () => {
      const { name, file, change } = useServer.getState();
      if (isDraft(name)) void askToSave();
      else if (file) change(file);
    },
  },
  {
    id: "saveAs",
    name: "Save as…",
    menu: "File",
    icon: "save",
    keys: ["Ctrl+Shift+S"],
    help: "Makes a copy in any folder, and goes on in that one. The file from before stays as it was.",
    also: "copy duplicate",
    whyNot: whyNotSaveAs,
    run: startSaveAs,
  },
  measuring("mm", { id: "unitMillimeters", name: "Millimeters", also: "mm metric" }),
  measuring("in", { id: "unitInches", name: "Inches", also: "in imperial fractions" }),
  // These are in the list of documents, at the top of the Outline.
  {
    id: "newDocument",
    name: "New document",
    where: "Documents",
    icon: "file",
    whyNot: whyNoFile,
    run: makeDocument,
  },
  {
    id: "renameDocument",
    name: "Rename document",
    where: "Documents",
    icon: "rename",
    whyNot: whyNoDocument,
    run: () => startRename(currentId()),
  },
  {
    id: "duplicateDocument",
    name: "Duplicate document",
    where: "Documents",
    icon: "copy",
    whyNot: whyNoDocument,
    run: () => copyDocument(currentId()),
  },
  {
    id: "deleteDocument",
    name: "Delete document",
    where: "Documents",
    icon: "delete",
    whyNot: whyNotDeleteDocument,
    run: () => dropDocument(currentId()),
  },
  {
    id: "import",
    name: "Import…",
    menu: "File",
    icon: "import",
    startsGroup: true,
    help: "Brings in the parts of a STEP file, a mesh from an STL or OBJ file, or the lines of a DXF or SVG file into a sketch.",
    isOn: () => isImporting() || isBringing(),
    whyNot: whyNotImport,
    run: pickImport,
  },
  {
    id: "export",
    name: "Export…",
    menu: "File",
    icon: "file",
    help: "Makes a STEP, STL, 3MF or glTF file of the parts, or an SVG or DXF file of a sketch or flat face.",
    isOn: isExporting,
    whyNot: whyNotExport,
    run: startExport,
  },

  {
    id: "undo",
    name: "Undo",
    menu: "Edit",
    icon: "undo",
    keys: ["Ctrl+Z"],
    whyNot: () => (canUndo() || isAdding() || isEnding() ? undefined : "There's nothing to undo."),
    run: () => {
      settleTool();
      // What was only just asked for is what this takes back.
      afterAdding(() => say(undo()));
    },
  },
  {
    id: "redo",
    name: "Redo",
    menu: "Edit",
    icon: "redo",
    keys: ["Ctrl+Y", "Ctrl+Shift+Z"],
    whyNot: () => (canRedo() ? undefined : "There's nothing to redo."),
    run: redo,
  },
  {
    id: "copy",
    name: "Copy",
    menu: "Edit",
    icon: "copy",
    keys: ["Ctrl+C"],
    help: "Copies what is selected in a sketch, with the constraints and dimensions inside it.",
    startsGroup: true,
    whyNot: whyNotCopy,
    run: copySelected,
  },
  {
    id: "paste",
    name: "Paste",
    menu: "Edit",
    icon: "paste",
    keys: ["Ctrl+V"],
    help: "Puts what you copied in the open sketch. That can be another one than it came from.",
    whyNot: whyNotPaste,
    run: () => void paste(),
  },
  {
    id: "copyName",
    name: "Copy name",
    menu: "Edit",
    icon: "copy",
    help: "Copies what scripts and agents call the selected part, face, edge or corner, such as plate/top. Paste it into a chat or a script to say exactly which one you mean.",
    also: "id python script agent",
    whyNot: whyNotCopyName,
    run: copyNames,
  },
  {
    id: "delete",
    name: "Delete",
    menu: "Edit",
    icon: "delete",
    keys: ["Delete"],
    startsGroup: true,
    whyNot: () => (useSketch.getState().open ? whyNotRemove() : whyNotDelete()),
    run: () => (useSketch.getState().open ? remover()?.(false) : startDeleting()),
  },
  {
    id: "dissolve",
    name: "Delete and close the gap",
    menu: "Edit",
    icon: "delete",
    keys: ["Shift+Delete"],
    help: "Takes a point out of a sketch, and joins the lines on both sides.",
    whyNot: () => whyNotSketching() ?? whyNotRemove(),
    run: () => remover()?.(true),
  },
  {
    id: "rename",
    name: "Rename",
    menu: "Edit",
    icon: "rename",
    keys: ["F2"],
    help: "Gives the step, group or part that is selected another name. A description goes under it, and shows when you hover over it in the Outline or the Steps panel.",
    whyNot: whyNotRename,
    run: () => startRenaming(),
  },
  {
    id: "group",
    name: "Group",
    menu: "Edit",
    icon: "group",
    keys: ["Ctrl+G"],
    help: "Puts the steps that are selected together in the Steps panel, under one name. They have to come right after each other. If one of them is in a group already, the others join it.",
    whyNot: whyNotGroup,
    run: groupSelected,
  },
  {
    id: "ungroup",
    name: "Ungroup",
    menu: "Edit",
    icon: "group",
    keys: ["Ctrl+Shift+G"],
    help: "Takes the steps that are selected out of their group. They stay where they are.",
    whyNot: whyNotUngroup,
    run: ungroupSelected,
  },
  {
    id: "nextProblem",
    name: "Go to the next problem",
    menu: "Edit",
    icon: "next",
    help: "Selects the next step in the list that needs a look.",
    whyNot: whyNotNextProblem,
    run: nextProblem,
  },
  {
    id: "search",
    name: "Search actions",
    menu: "Edit",
    icon: "search",
    keys: ["Space"],
    startsGroup: true,
    run: () => useWindow.setState({ searching: true }),
  },
  {
    id: "settings",
    name: "Settings…",
    menu: "Edit",
    icon: "settings",
    also: "preferences options units",
    run: () => useWindow.setState({ showsSettings: true }),
  },

  {
    id: "sketch",
    name: "New sketch",
    menu: "Create",
    icon: "sketch",
    keys: ["S"],
    help: "Starts a 2D drawing on a plane or a flat face.",
    isOn: () => useSketch.getState().isPicking,
    whyNot: whyNotStart,
    run: () => startSketch(),
  },
  {
    id: "editSketch",
    name: "Edit sketch",
    menu: "Create",
    icon: "sketch",
    help: "Opens the sketch that is selected in the list. Double-clicking it does the same.",
    whyNot: () => whyNotOpen(selectedStep()),
    run: () => editSketch(selectedStep()),
  },
  placing("plane", {
    id: "plane",
    name: "Plane",
    icon: "plane",
    help: "Makes a plane to sketch on. It can lean, lie halfway between two faces, go through three points or touch something round.",
  }),
  placing("axis", {
    id: "axis",
    name: "Axis",
    icon: "axis",
    help: "Makes an axis along an edge, through a hole, through two points or where two faces meet.",
  }),
  placing("point", {
    id: "placePoint",
    name: "Point in space",
    icon: "point",
    help: "Makes a point at a corner, a center or the middle of an edge, on a face, or where a line goes through something.",
  }),
  placing("ucs", {
    id: "ucs",
    name: "UCS",
    icon: "ucs",
    help: "Makes a point with its own x, y and z. You can sketch on it and measure from it.",
  }),
  {
    id: "editPlane",
    name: "Edit plane, axis, point or UCS",
    menu: "Create",
    icon: "plane",
    help: "Opens the one that is selected in the list. Double-clicking it does the same.",
    whyNot: () => whyNotEditPlaced(selectedStep()),
    run: () => editPlaced(selectedStep()),
  },
  drawing({
    id: "pen",
    name: "Pen",
    icon: "rename",
    keys: ["P"],
    help: "Draws lines and curves. Click for a corner, or click and drag for a curve.",
  }),
  drawing({
    id: "midLine",
    name: "Midpoint line",
    icon: "midLine",
    help: "Draws a line from its middle to one end. The middle stays there.",
    also: "line from middle center",
  }),
  drawing({
    id: "rectangle",
    name: "Rectangle",
    icon: "rectangle",
    keys: ["R"],
    help: "Draws a rectangle from two opposite corners.",
  }),
  drawing({
    id: "centerRectangle",
    name: "Center rectangle",
    icon: "centerRectangle",
    help: "Draws a rectangle from its center to a corner. It stays centered when its size changes.",
    also: "middle square",
  }),
  drawing({
    id: "threeRectangle",
    name: "3-point rectangle",
    icon: "threeRectangle",
    help: "Draws a rectangle at any angle, from three of its corners.",
    also: "three corners turned tilted",
  }),
  drawing({
    id: "circle",
    name: "Circle",
    icon: "circle",
    keys: ["C"],
    help: "Draws a circle from its center.",
  }),
  drawing({
    id: "twoCircle",
    name: "2-point circle",
    icon: "twoCircle",
    help: "Draws a circle from one side straight across to the other.",
    also: "two diameter",
  }),
  drawing({
    id: "threeCircle",
    name: "3-point circle",
    icon: "threeCircle",
    help: "Draws a circle through three places.",
    also: "three",
  }),
  drawing({
    id: "touchTwoCircle",
    name: "2-tangent circle",
    icon: "touchTwoCircle",
    help: "Draws a circle that touches two lines, arcs or circles of the sketch. You choose the radius.",
    also: "two touching",
  }),
  drawing({
    id: "touchThreeCircle",
    name: "3-tangent circle",
    icon: "touchThreeCircle",
    help: "Draws a circle that touches three lines, arcs or circles of the sketch.",
    also: "three touching inscribed",
  }),
  drawing({
    id: "arc",
    name: "Arc",
    icon: "arc",
    help: "Draws an arc from one end to the other, bent as far as you like.",
  }),
  drawing({
    id: "centerArc",
    name: "Center arc",
    icon: "centerArc",
    help: "Draws an arc around a center, from one end to the other.",
    also: "middle",
  }),
  drawing({
    id: "tangentArc",
    name: "Tangent arc",
    icon: "tangentArc",
    help: "Draws an arc that goes on smoothly from the end of a line or arc.",
    also: "touching smooth",
  }),
  drawing({
    id: "slot",
    name: "Slot",
    icon: "slot",
    help: "Draws a long hole with round ends, from the middle of one end to the middle of the other.",
  }),
  drawing({
    id: "centerSlot",
    name: "Center slot",
    icon: "centerSlot",
    help: "Draws a slot from its middle to the middle of one end. It stays centered when its length changes.",
    also: "middle",
  }),
  drawing({
    id: "endSlot",
    name: "End-to-end slot",
    icon: "endSlot",
    help: "Draws a slot from the tip of one end to the tip of the other.",
    also: "overall length",
  }),
  drawing({
    id: "arcSlot",
    name: "Arc slot",
    icon: "arcSlot",
    help: "Draws a slot that is bent along an arc.",
    also: "curved bent",
  }),
  drawing({
    id: "polygon",
    name: "Polygon",
    icon: "polygon",
    help: "Draws a shape with equal sides from its center. The panel has the number of sides.",
  }),
  drawing({
    id: "midSidePolygon",
    name: "Mid-side polygon",
    icon: "midSidePolygon",
    help: "Draws a shape with equal sides from its center to the middle of a side. The panel has the number of sides.",
    also: "middle flat circumscribed hexagon",
  }),
  drawing({
    id: "edgePolygon",
    name: "Edge polygon",
    icon: "edgePolygon",
    help: "Draws a shape with equal sides along one side. The panel has the number of sides.",
    also: "one side hexagon",
  }),
  drawing({
    id: "conic",
    name: "Conic curve",
    icon: "conic",
    help: "Draws part of an ellipse, parabola or hyperbola that leaves both ends towards a corner.",
  }),
  drawing({
    id: "point",
    name: "Point",
    icon: "point",
    help: "Adds a point to build on.",
  }),
  {
    id: "construction",
    name: "Construction",
    menu: "Create",
    icon: "construction",
    keys: ["Q"],
    also: "guide helper line dashed reference",
    help: "Makes construction lines of what is selected, or turns them back. With nothing selected, new lines are drawn that way until you switch it off. They only guide other shapes, and never become part of a solid.",
    isOn: () => useSketch.getState().isConstruction,
    whyNot: whyNotConstruction,
    run: runConstruction,
  },
  drawing({
    id: "project",
    name: "Project",
    icon: "project",
    help: "Brings edges of earlier parts, and lines of earlier sketches, into this one. One edge at a time, or all of a face in one click. They follow what they came from.",
  }),
  drawing({
    id: "trace",
    name: "Trace a picture",
    icon: "picture",
    help: "Puts a picture behind the sketch to draw over. Place it, give it its real size, and fade it.",
  }),
  {
    id: "extrude",
    name: "Extrude",
    menu: "Create",
    icon: "extrude",
    keys: ["E"],
    help: "Pushes a sketch out into a solid, or into one to cut it.",
    startsGroup: true,
    isOn: () => isMaking("extrude"),
    whyNot: whyNotExtrude,
    run: startExtrude,
  },
  {
    id: "editExtrude",
    name: "Edit extrude",
    menu: "Create",
    icon: "extrude",
    help: "Opens the extrude that is selected in the list. Double-clicking it does the same.",
    whyNot: () => whyNotEditExtrude(selectedStep(), "extrude"),
    run: () => editExtrude(selectedStep()),
  },
  {
    id: "revolve",
    name: "Revolve",
    menu: "Create",
    icon: "revolve",
    help: "Turns a sketch around an axis into something round, or into a part to cut it.",
    isOn: () => isMaking("revolve"),
    whyNot: whyNotExtrude,
    run: startRevolve,
  },
  {
    id: "editRevolve",
    name: "Edit revolve",
    menu: "Create",
    icon: "revolve",
    help: "Opens the revolve that is selected in the list. Double-clicking it does the same.",
    whyNot: () => whyNotEditExtrude(selectedStep(), "revolve"),
    run: () => editExtrude(selectedStep()),
  },
  {
    id: "sweep",
    name: "Sweep",
    menu: "Create",
    icon: "sweep",
    help: "Runs a sketch along lines, curves and edges, or along a helix as in a spring.",
    isOn: () => isMaking("sweep"),
    whyNot: whyNotExtrude,
    run: startSweep,
  },
  {
    id: "editSweep",
    name: "Edit sweep",
    menu: "Create",
    icon: "sweep",
    help: "Opens the sweep that is selected in the list. Double-clicking it does the same.",
    whyNot: () => whyNotEditExtrude(selectedStep(), "sweep"),
    run: () => editExtrude(selectedStep()),
  },
  {
    id: "loft",
    name: "Loft",
    menu: "Create",
    icon: "loft",
    help: "Goes from one outline to another, such as from a square foot to a round neck.",
    isOn: isLofting,
    whyNot: whyNotLoft,
    run: startLoft,
  },
  {
    id: "editLoft",
    name: "Edit loft",
    menu: "Create",
    icon: "loft",
    help: "Opens the loft that is selected in the list. Double-clicking it does the same.",
    whyNot: () => whyNotEditLoft(selectedStep()),
    run: () => editLoft(selectedStep()),
  },
  {
    id: "quickBox",
    name: "Quick box",
    menu: "Create",
    icon: "box",
    help: "Makes a box where you click. It's a shortcut for sketching a rectangle and pushing it out with Extrude.",
    startsGroup: true,
    isOn: () => useQuick.getState().draft?.kind === "box",
    whyNot: whyNotQuick,
    run: () => startQuick("box"),
  },
  {
    id: "quickCylinder",
    name: "Quick cylinder",
    menu: "Create",
    icon: "cylinder",
    help: "Makes a cylinder where you click. It's a shortcut for sketching a circle and pushing it out with Extrude.",
    isOn: () => useQuick.getState().draft?.kind === "cylinder",
    whyNot: whyNotQuick,
    run: () => startQuick("cylinder"),
  },
  {
    id: "quickSphere",
    name: "Quick sphere",
    menu: "Create",
    icon: "sphere",
    help: "Makes a ball where you click. It's a shortcut for sketching half a circle and turning it with Revolve.",
    isOn: () => useQuick.getState().draft?.kind === "sphere",
    whyNot: whyNotQuick,
    run: () => startQuick("sphere"),
  },
  {
    id: "quickPipe",
    name: "Quick pipe",
    menu: "Create",
    icon: "pipe",
    help: "Makes a pipe or a rod along lines, curves and edges. It's a shortcut for sketching a ring at the start and running it along with Sweep.",
    isOn: () => useQuick.getState().draft?.kind === "pipe",
    whyNot: whyNotPipe,
    run: () => startQuick("pipe"),
  },
  {
    id: "quickCoil",
    name: "Quick coil",
    menu: "Create",
    icon: "coil",
    help: "Makes a spring where you click. It's a shortcut for sketching its wire and running that along a helix with Sweep.",
    isOn: () => useQuick.getState().draft?.kind === "coil",
    whyNot: whyNotQuick,
    run: () => startQuick("coil"),
  },

  {
    id: "hole",
    name: "Quick hole",
    menu: "Modify",
    icon: "hole",
    help: "Makes holes where you click, for a screw or in any size. It's a shortcut for sketching a circle and cutting it out with Extrude.",
    isOn: isDrilling,
    whyNot: whyNotHole,
    run: startHole,
  },
  {
    id: "fillet",
    name: "Fillet / Chamfer",
    menu: "Modify",
    icon: "fillet",
    keys: ["F"],
    help: "Rounds edges, or bevels them. One step can have several sizes.",
    isOn: isBlending,
    whyNot: whyNotBlend,
    run: startBlend,
  },
  {
    id: "editBlend",
    name: "Edit fillet or chamfer",
    menu: "Modify",
    icon: "fillet",
    help: "Opens the fillet or chamfer that is selected in the list. Double-clicking it does the same.",
    whyNot: () => whyNotEditBlend(selectedStep()),
    run: () => editBlend(selectedStep()),
  },
  {
    id: "shell",
    name: "Shell",
    menu: "Modify",
    icon: "shell",
    help: "Hollows out a part and leaves walls. Click the faces to leave open.",
    isOn: isShelling,
    whyNot: whyNotShell,
    run: startShell,
  },
  {
    id: "editShell",
    name: "Edit shell",
    menu: "Modify",
    icon: "shell",
    help: "Opens the shell that is selected in the list. Double-clicking it does the same.",
    whyNot: () => whyNotEditShell(selectedStep()),
    run: () => editShell(selectedStep()),
  },
  {
    id: "thread",
    name: "Thread",
    menu: "Modify",
    icon: "thread",
    help: "Marks a rod or a hole as threaded. The shape stays smooth, and the thread shows in Realistic.",
    isOn: isThreading,
    whyNot: whyNotThread,
    run: startThread,
  },
  {
    id: "editThread",
    name: "Edit thread",
    menu: "Modify",
    icon: "thread",
    help: "Opens the thread that is selected in the list. Double-clicking it does the same.",
    whyNot: () => whyNotEditThread(selectedStep()),
    run: () => editThread(selectedStep()),
  },
  {
    id: "combine",
    name: "Combine",
    menu: "Modify",
    icon: "combine",
    also: "join cut intersect boolean union subtract difference merge",
    help: "Joins whole parts, cuts one with another, or keeps only what they share.",
    isOn: isCombining,
    whyNot: whyNotCombine,
    run: startCombine,
  },
  {
    id: "array",
    name: "Array",
    menu: "Modify",
    icon: "array",
    startsGroup: true,
    also: "pattern repeat copies grid row linear circular polar",
    help: "Repeats features or whole parts in a line, a circle, along a curve, or at points of a sketch. The copies follow the original.",
    isOn: isArraying,
    whyNot: whyNotArray,
    run: startArray,
  },
  {
    id: "editArray",
    name: "Edit array",
    menu: "Modify",
    icon: "array",
    help: "Opens the array that is selected in the list. Double-clicking it does the same.",
    whyNot: () => whyNotEditArray(selectedStep()),
    run: () => editArray(selectedStep()),
  },
  {
    id: "mirror",
    name: "Mirror",
    menu: "Modify",
    icon: "mirror",
    also: "flip reflect symmetric other half left right hand opposite",
    help: "Makes the other half of a part, a left part from a right one, or features on the other side. In a sketch, it mirrors shapes across a line.",
    whyNot: () => (whyNotSketching() ? whyNotMirror() : undefined),
    isOn: () => isMirroring() || useSketch.getState().tool === "mirror",
    run: () => (whyNotSketching() ? startMirror() : startSketchMirror()),
  },
  {
    id: "editMirror",
    name: "Edit mirror",
    menu: "Modify",
    icon: "mirror",
    help: "Opens the mirror that is selected in the list. Double-clicking it does the same.",
    whyNot: () => whyNotEditMirror(selectedStep()),
    run: () => editMirror(selectedStep()),
  },
  {
    id: "dimension",
    name: "Dimension",
    menu: "Modify",
    icon: "dimension",
    keys: ["D"],
    help: "Sets a length, distance, radius or angle, depending on what you click.",
    startsGroup: true,
    whyNot: whyNotSketching,
    isOn: () => useSketch.getState().tool === "dimension",
    run: startDimension,
  },
  constraint({
    id: "coincident",
    name: "Coincident",
    icon: "coincident",
    help: "Makes one point of two ends of lines. Holds a point on another point, a line, its middle, a circle, a curve, an edge of a part, or something in an earlier sketch. Two circles share a center, and two lines end up in line.",
  }),
  constraint({
    id: "level",
    name: "Horizontal / Vertical",
    icon: "level",
    help: "Keeps a line or two points level or upright, whichever is nearer.",
  }),
  constraint({
    id: "tangent",
    name: "Tangent",
    icon: "tangent",
    help: "Lets a line, circle or arc just touch a circle, arc or curve. Where two of them meet, they go on smoothly.",
  }),
  constraint({
    id: "equal",
    name: "Equal",
    icon: "equal",
    help: "Keeps lines equally long, or circles and arcs the same size.",
  }),
  constraint({
    id: "parallel",
    name: "Parallel",
    icon: "parallel",
    help: "Keeps lines pointing the same way.",
  }),
  constraint({
    id: "perpendicular",
    name: "Perpendicular",
    icon: "perpendicular",
    help: "Keeps two lines at a right angle.",
  }),
  constraint({
    id: "symmetric",
    name: "Symmetry",
    icon: "mirror",
    help: "Mirrors two points, lines or circles across a line.",
  }),
  constraint({
    id: "regular",
    name: "Regular polygon",
    icon: "polygon",
    help: "Makes all sides and corners of a closed shape equal, and keeps them that way.",
  }),
  {
    id: "rattle",
    name: "Rattle",
    menu: "Modify",
    icon: "play",
    help: "Sways each way that the sketch can still move, one after the other. Nothing is saved.",
    whyNot: whyNotSketching,
    isOn: () => Boolean(useRattle.getState().freedoms),
    run: () => {
      if (!stopRattle()) void startRattle();
    },
  },
  {
    id: "materials",
    name: "Materials",
    menu: "Modify",
    icon: "materials",
    help: "Lists every material, to put one on the selected parts or to make your own. It says what a part looks like, and gives it a color.",
    startsGroup: true,
    isOn: () => isShown("materials"),
    run: () => (isShown("materials") ? hidePanel("materials") : showPanel("materials")),
  },
  {
    id: "newVariable",
    name: "New variable",
    menu: "Modify",
    icon: "dimension",
    help: "Gives a size a name you can use anywhere in the file.",
    whyNot: whyNoFile,
    isOn: () => useNewVariable.getState().draft !== undefined,
    run: startVariable,
  },

  {
    id: "movePart",
    name: "Move part",
    menu: "Assemble",
    icon: "move",
    keys: ["M"],
    help: "Moves and turns a whole part. What it's made of stays the same.",
    isOn: isMoving,
    whyNot: whyNotMove,
    run: switchMove,
  },
  {
    id: "putBack",
    name: "Put part back",
    menu: "Assemble",
    icon: "undo",
    help: "Puts the selected part back where its steps drew it.",
    whyNot: whyNotPutBack,
    run: putBack,
  },
  {
    id: "joint",
    startsGroup: true,
    name: "Joint",
    menu: "Assemble",
    icon: "joint",
    keys: ["J"],
    help: "Connects two parts, and holds or frees each way that they could move.",
    also: "relationship align center angle tangent rigid revolute hinge slider cylindrical pin-slot planar ball custom",
    isOn: isJointing,
    whyNot: whyNotJoint,
    run: startJoint,
  },
  {
    id: "rigidGroup",
    name: "Rigid group",
    menu: "Assemble",
    icon: "rigidGroup",
    help: "Holds parts together as one, just as they are now.",
    isOn: isGrouping,
    whyNot: whyNotRigidGroup,
    run: startRigidGroup,
  },
  {
    id: "ground",
    name: "Ground",
    menu: "Assemble",
    icon: "ground",
    help: "Says which parts stay still when joints move the others. Without this, the first part does.",
    isOn: isGroundOn,
    isAboutSelected: true,
    whyNot: whyNotGround,
    run: switchGround,
  },
  {
    id: "insertPart",
    name: "Insert part…",
    menu: "Assemble",
    icon: "part",
    help: "Puts copies of a part of this document or another one in here. They follow the original.",
    isOn: isInserting,
    whyNot: whyNotInsert,
    run: startInserting,
  },
  {
    id: "duplicateWithJoints",
    name: "Duplicate with joints…",
    menu: "Assemble",
    icon: "copy",
    help: "Copies the selected parts together with the joints between them, so the copies move the same way.",
    isOn: isDuplicating,
    whyNot: whyNotDuplicate,
    run: startDuplicating,
  },

  {
    id: "front",
    name: "Front",
    menu: "View",
    icon: "part",
    keys: ["1"],
    run: () => face(0, -1, 0),
  },
  { id: "right", name: "Right", menu: "View", icon: "part", keys: ["3"], run: () => face(1, 0, 0) },
  { id: "top", name: "Top", menu: "View", icon: "part", keys: ["7"], run: () => face(0, 0, 1) },
  {
    id: "back",
    name: "Back",
    menu: "View",
    icon: "part",
    keys: ["Ctrl+1"],
    run: () => face(0, 1, 0),
  },
  {
    id: "left",
    name: "Left",
    menu: "View",
    icon: "part",
    keys: ["Ctrl+3"],
    run: () => face(-1, 0, 0),
  },
  {
    id: "bottom",
    name: "Bottom",
    menu: "View",
    icon: "part",
    keys: ["Ctrl+7"],
    run: () => face(0, 0, -1),
  },
  {
    id: "opposite",
    name: "Opposite side",
    menu: "View",
    icon: "mirror",
    keys: ["9"],
    run: turnAround,
  },
  {
    id: "turnLeft",
    name: "Turn left",
    menu: "View",
    icon: "left",
    keys: ["4"],
    startsGroup: true,
    run: () => turnBy(-STEP, 0),
  },
  {
    id: "turnRight",
    name: "Turn right",
    menu: "View",
    icon: "right",
    keys: ["6"],
    run: () => turnBy(STEP, 0),
  },
  {
    id: "turnUp",
    name: "Turn up",
    menu: "View",
    icon: "up",
    keys: ["8"],
    run: () => turnBy(0, STEP),
  },
  {
    id: "turnDown",
    name: "Turn down",
    menu: "View",
    icon: "down",
    keys: ["2"],
    run: () => turnBy(0, -STEP),
  },
  {
    id: "zoomIn",
    name: "Zoom in",
    menu: "View",
    icon: "plus",
    keys: ["+", "="],
    startsGroup: true,
    run: () => (isRendering() ? zoomPicture(0.8) : zoomBy(0.8)),
  },
  {
    id: "zoomOut",
    name: "Zoom out",
    menu: "View",
    icon: "minus",
    keys: ["-"],
    run: () => (isRendering() ? zoomPicture(1.25) : zoomBy(1.25)),
  },
  {
    id: "zoomToFit",
    name: "Zoom to fit",
    menu: "View",
    icon: "fit",
    keys: ["Home"],
    run: () => (isRendering() ? showWholePicture() : zoomToFit()),
  },
  {
    id: "zoomToSelection",
    name: "Zoom to selection",
    menu: "View",
    icon: "corner",
    keys: ["."],
    help: "With nothing selected, it shows everything.",
    run: zoomToSelection,
  },
  {
    id: "backToSketch",
    name: "Back to sketch",
    menu: "View",
    icon: "sketch",
    keys: ["N"],
    help: "Faces the sketch again and fits it in the view.",
    whyNot: whyNotBack,
    run: backToSketch,
  },
  { id: "home", name: "Reset view", menu: "View", icon: "home", keys: ["H"], run: goHome },
  {
    id: "orthographic",
    name: "Orthographic",
    menu: "View",
    icon: "orthographic",
    keys: ["5"],
    help: "Parallel lines stay parallel. Off, things shrink with distance.",
    startsGroup: true,
    isOn: () => isOrthographic(useView.getState()),
    run: switchProjection,
  },
  {
    id: "snapping",
    name: "Snapping",
    menu: "View",
    icon: "snap",
    help: "Pulls new points to corners, middles, centers, edges and the grid. Hold Ctrl to flip it for a moment.",
    isOn: () => useSketch.getState().isSnapping,
    run: () => useSketch.setState(({ isSnapping }) => ({ isSnapping: !isSnapping })),
  },
  {
    id: "showGrid",
    name: "Grid",
    menu: "View",
    icon: "grid",
    help: "Shows the grid on the ground, or in the open sketch.",
    isOn: () => useWindow.getState().showGrid,
    run: () => useWindow.setState(({ showGrid }) => ({ showGrid: !showGrid })),
  },
  {
    id: "showAxes",
    name: "Axes",
    menu: "View",
    icon: "axes",
    help: "Shows the X, Y and Z axes. Each also has an eye in the Outline.",
    isOn: areAxesShown,
    whyNot: whyNotAxes,
    run: switchAxes,
  },
  {
    id: "showBodies",
    name: "Bodies",
    menu: "View",
    icon: "part",
    help: "Shows the shapes of all parts. Off, their sketches and planes stay. Parts that were hidden with their eye stay hidden.",
    also: "hide show all parts solids shapes",
    isOn: () => isKindShown("bodies"),
    run: () => switchKind("bodies"),
  },
  {
    id: "showSketches",
    name: "Sketches",
    menu: "View",
    icon: "sketch",
    help: "Shows sketches, apart from those that are hidden with their eye.",
    also: "hide show all",
    isOn: () => isKindShown("sketches"),
    run: () => switchKind("sketches"),
  },
  {
    id: "showReference",
    name: "Construction",
    menu: "View",
    icon: "ucs",
    help: "Shows planes, axes, points and coordinate systems, also those of the origin, apart from those that are hidden with their eye.",
    also: "hide show all planes axes points ucs origin reference geometry",
    isOn: () => isKindShown("reference"),
    run: () => switchKind("reference"),
  },
  {
    id: "transparency",
    name: "Transparency",
    menu: "View",
    icon: "xray",
    keys: ["Alt+Z"],
    help: "See and select through the parts. It goes back to how strong it was last, which the Display menu sets.",
    also: "x-ray xray see-through opacity clear",
    startsGroup: true,
    isOn: isSeeThrough,
    run: switchTransparency,
  },
  {
    id: "section",
    name: "Section view",
    menu: "View",
    icon: "section",
    help: "Cuts the view open to look inside. The parts stay as they are.",
    isOn: () => useSection.getState().isOn,
    whyNot: whyNotSection,
    run: switchSection,
  },
  {
    id: "editSection",
    name: "Edit section",
    menu: "View",
    icon: "section",
    help: "Picks another plane or face to cut along, or another distance.",
    also: "move",
    whyNot: whyNotEditSection,
    run: openSection,
  },
  {
    id: "flipSection",
    name: "Flip section",
    menu: "View",
    icon: "mirror",
    help: "Shows the other side of the cut.",
    whyNot: whyNotFlip,
    run: flipSection,
  },
  {
    id: "hidePart",
    name: "Hide",
    menu: "View",
    icon: "hidden",
    keys: ["V"],
    help: "Takes the selected parts, sketches, planes, axes and points out of the 3D view. They stay in the file as they are, and greyed out in the Outline. For what is hidden, this shows it again.",
    also: "show visible visibility invisible part sketch plane",
    startsGroup: true,
    isOn: () => areHidden(),
    isAboutSelected: true,
    whyNot: () => whyNotHide(),
    run: () => switchHidden(),
  },
  {
    id: "hideOthers",
    name: "Hide all others",
    menu: "View",
    icon: "hidden",
    keys: ["Shift+V"],
    help: "Leaves only what is selected in the 3D view.",
    also: "isolate alone only visible",
    whyNot: whyNotHideOthers,
    run: hideOthers,
  },
  {
    id: "showAll",
    name: "Show all",
    menu: "View",
    icon: "shown",
    keys: ["Alt+V"],
    help: "Shows every part again, with all steps, and turns on Bodies, Sketches and Construction. Sketches, planes, axes and points are as they were at first.",
    also: "unhide visible parts",
    whyNot: whyNotShowAll,
    run: showAll,
  },
  {
    id: "showUpTo",
    name: "Show up to here",
    menu: "View",
    icon: "steps",
    help: "Shows the document as it was right after the selected step. All later ones are left out of the 3D view and the Outline, in every part, and stay in the file. It puts the marker in the Steps panel there, which you can also drag.",
    also: "roll back rollback bar history marker timeline before step earlier",
    startsGroup: true,
    isAboutSelected: true,
    whyNot: whyNotShowUpTo,
    run: showUpTo,
  },
  {
    id: "showAllSteps",
    name: "Show all steps",
    menu: "View",
    icon: "steps",
    help: "Puts the marker in the Steps panel back at the end.",
    also: "roll forward to end history marker timeline",
    whyNot: whyNotShowAllSteps,
    run: showAllSteps,
  },
  {
    id: "edges",
    name: "Edges",
    menu: "View",
    icon: "edges",
    help: "Draws the edges of the parts as lines.",
    also: "shaded with edges outline",
    startsGroup: true,
    isOn: () => useView.getState().edges,
    run: () => useView.setState(({ edges }) => ({ edges: !edges })),
  },
  {
    id: "wireframe",
    name: "Wireframe",
    menu: "View",
    icon: "wireframe",
    help: "Only the edges: turns them on, with a transparency of 100%.",
    isOn: isWireframe,
    run: switchWireframe,
  },
  {
    id: "simple",
    name: "Simple shading",
    menu: "View",
    icon: "shaded",
    help: "Plain colors, which are the quickest to read.",
    also: "shaded display",
    startsGroup: true,
    isOn: () => useView.getState().shading === "simple",
    run: () => useView.setState({ shading: "simple" }),
  },
  {
    id: "realistic",
    name: "Realistic shading",
    menu: "View",
    icon: "materials",
    help: "Shows what the parts are made of, with reflections and shadows.",
    also: "display",
    isOn: isRealistic,
    run: () => useView.setState({ shading: "realistic" }),
  },
  lighting({
    id: "studio",
    name: "Studio light",
    help: "For Realistic. Soft and even, from big lamps.",
    startsGroup: true,
  }),
  lighting({
    id: "workshop",
    name: "Workshop light",
    help: "For Realistic. Warm, under two long tubes.",
  }),
  lighting({
    id: "outdoors",
    name: "Outdoor light",
    help: "For Realistic. Low sun and a blue sky.",
  }),
  lighting({
    id: "lightBox",
    name: "Light box",
    help: "For Realistic. White all round, as for a product photo, with one dark opening behind the camera.",
  }),
  lighting({
    id: "whiteLightBox",
    name: "Light box, pure white",
    help: "For Realistic. The light box, brighter, so that the ground is pure white.",
  }),
  {
    id: "snapshot",
    name: "Take snapshot",
    menu: "View",
    icon: "snapshot",
    help: "Makes a picture with real light, right here in the view, in Realistic. First you choose how good it gets, and Start takes it.",
    also: "render picture image png path tracing",
    startsGroup: true,
    isHidden: () => !useRender.getState().canRender,
    whyNot: whyNotRender,
    run: setUpRender,
  },
  {
    id: "saveCamera",
    name: "Save view as camera",
    menu: "View",
    icon: "camera",
    help: "Keeps where you look from in the file, with a name, to go back to later.",
    startsGroup: true,
    whyNot: whyNoDocument,
    run: saveCamera,
  },
  {
    id: "cameras",
    name: "Cameras",
    menu: "View",
    icon: "camera",
    help: "Lists the views that were saved. Click one to go there.",
    isOn: () => isShown("cameras"),
    run: () => (isShown("cameras") ? hidePanel("cameras") : showPanel("cameras")),
  },
  {
    id: "pictureEdge",
    name: "Edge of the picture",
    menu: "View",
    icon: "camera",
    help: "Shows what will be in the picture of the camera that you look through. While it shows, a snapshot is only of that.",
    isOn: () => useCameras.getState().showsEdge,
    whyNot: whyNotEdge,
    run: switchEdge,
  },
  {
    id: "steps",
    name: "Steps",
    menu: "View",
    icon: "steps",
    help: "Shows how the document was made: every step in its order, from the first one to the last.",
    also: "timeline history features list order",
    startsGroup: true,
    isOn: () => isShown("steps"),
    run: () => (isShown("steps") ? hidePanel("steps") : showPanel("steps")),
  },
  {
    id: "history",
    name: "History",
    menu: "View",
    icon: "history",
    help: "Lists every version of the file, who made it and what changed. You can go back to any of them.",
    isOn: () => isShown("history"),
    run: () => (isShown("history") ? hidePanel("history") : showPanel("history")),
  },
  {
    id: "resetPanels",
    name: "Reset panels",
    menu: "View",
    icon: "layout",
    help: "Puts all panels back to how they are at first.",
    also: "layout arrange default restore",
    run: resetPanels,
  },
] as const satisfies Command[];

export type CommandId = (typeof list)[number]["id"];

/** Every action in the app. Menus, toolbars, search and shortcuts all read from this list. */
export const commands: readonly Command[] = list;

export function commandOf(id: CommandId): Command {
  const command = commands.find((each) => each.id === id);
  if (!command) throw new Error(`There is no command called ${id}.`);
  return command;
}

/** Why a command can't be used right now, if it can't. */
export const whyNotRun = (command: Command) =>
  whyNotWhileRendering(command) ??
  // What is open already can be closed.
  (command.isOn?.() ? undefined : whyNotSelected(command.id)) ??
  whyNotAtEnd(command) ??
  command.whyNot?.();

export function runCommand(command: Command) {
  const reason = whyNotRun(command);
  say(reason ?? "");
  if (reason) return;
  selectAtEnd(command);
  command.run();
}
