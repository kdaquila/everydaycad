import { useThree } from "@react-three/fiber";
import { memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  GreaterDepth,
  type Material,
  type Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshPhysicalMaterial,
} from "three";

import { useDeleting } from "@/deleting/state";
import type { PartPlace } from "@/format";
import { useHidden } from "@/hiding/look";
import { useAsDrawn } from "@/model/open";
import { useHoldLook } from "@/move/joined";
import { matrixOf, placingOf } from "@/move/placing";
import { usePreview } from "@/model/preview";
import { isIn, isMadeBy, isThreadedBy, type Picked, useSelection } from "@/model/selection";
import { useTrying } from "@/material/trying";
import { isMadeByCut } from "@/section/cut";
import { useVisibleParts, useWholeParts, type VisiblePart } from "@/section/shown";
import { type Face, type Solid, threadStart } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { useCurrentDocument } from "@/state/file";

import { Around } from "./Around";
import { useBox } from "./box";
import { edgePieces } from "./edgePieces";
import { BEHIND, Edges, ON_LINES } from "./Edges";
import type { Look } from "@/state/materials";
import { Grooves, useGrooved } from "./Grooves";

import { isDark } from "./looks";
import { Outline } from "./Outline";
import { spotPlace } from "./pick";
import {
  BEHIND_NEAREST,
  CLEAR,
  CLEAR_BEHIND,
  coverOf,
  HOW_FAR,
  howFar,
  howFarGrooves,
  NEAREST,
  PUSHED,
} from "./seenThrough";
import { linear, realMaterial, tone, wear } from "./realMaterial";
import { RealLights } from "./RealLights";
import { themeColor } from "./themeColor";
import { striped } from "./stripes";
import { onThread, type ThreadPictures, useThreadPictures } from "./threadPictures";
import { fitted, useView, type View, zoomToFit } from "./view";
import { WideLine } from "./WideLine";

/** Three.js measures light differently from the mockup's version, by exactly this much. */
const BRIGHTNESS = 0.62 * Math.PI;

function PlainLights() {
  return (
    <>
      <hemisphereLight args={[themeColor("light"), themeColor("light-below"), BRIGHTNESS]} />
      <directionalLight
        color={themeColor("light")}
        intensity={BRIGHTNESS}
        position={[-120, -190, 260]}
      />
    </>
  );
}

const PLAIN = 0;
const HOVERED = 1;
const SELECTED = 2;
const DOOMED = 3;
/** What a section view made: as it is, with the part or step selected, and with all of it going. */
const CUT = 4;
const CUT_SELECTED = 5;
const CUT_DOOMED = 6;
/** What is threaded, in Realistic: as it is, and under the mouse. */
const THREAD = 7;
const THREAD_HOVERED = 8;
/** The same, with real grooves. */
const GROOVES = 9;
const GROOVES_HOVERED = 10;
/** The grooves are drawn there instead. */
const LEFT_OUT = -1;
/** One for every state, or what is left out would be drawn too. */
const howFarOfAll = Array.from({ length: GROOVES_HOVERED + 1 }, () => howFar);

/** How the faces are drawn. Within one of these only numbers change, which `paint` does. */
interface Drawing {
  shading: View["shading"];
  /** Whether you see through them, also where their material isn't clear. */
  isClear: boolean;
  /** At full transparency, only what is selected or under the mouse still has faces. */
  isGone: boolean;
  /** Without faces, the triangles of a mesh stand in for the edges that it doesn't have. */
  hasWires: boolean;
}

/** What is selected stays clear to see, however far you see through the rest. */
const litOf = (cover: number) => 0.65 + 0.35 * cover;
/** And so does what is under the mouse. */
const HOVERED_OPACITY = 0.3;

/** Changes only the numbers, as new materials would have to be compiled for each step of a drag. */
function paint(
  materials: (Material & { color: Color })[],
  look: Look,
  { shading, isClear }: Drawing,
  /** How much a face covers, where its material isn't clear by itself. */
  cover: number,
  /** And how much one does that is selected. */
  litCover: number,
  /** And at least one that is under the mouse. */
  hoveredCover: number,
  isBoxed = false,
) {
  const [plain, lighter, , , cut, , , ...threaded] = materials;
  const [, lighterThread, , lighterGrooves] = threaded;
  const plainOnes = [plain, lighter, cut, ...threaded];
  const isReal = shading === "realistic";
  const seen = { transparent: isClear, opacity: cover, depthWrite: !isClear };
  for (const each of materials) {
    if (each instanceof MeshBasicMaterial) continue;
    each.opacity = plainOnes.includes(each) ? cover : litCover;
  }
  const read = isReal ? linear : (text: string) => new Color(text);
  const color = read(isReal ? look.color : look.shaded);
  for (const each of plainOnes) {
    each?.color.copy(color);
    if (each instanceof MeshPhysicalMaterial)
      wear(each, threaded.includes(each) ? onThread(look) : look, seen);
  }
  for (const each of isClear ? [lighter, lighterThread, lighterGrooves] : [])
    if (each) each.opacity = Math.max(each.opacity, hoveredCover);
  // Only a little lighter would be hard to see through a box that is drawn over it.
  const [lit, much] = isBoxed ? ["hovered", 0.85] : ["light", 0.35];
  for (const each of [lighter, lighterThread, lighterGrooves])
    each?.color.lerp(read(themeColor(lit)), much);
}

/** What a section view cut through. Without faces, only its outline shows. */
function makeCutMaterials(drawing: Drawing, leansBack: boolean) {
  const [plain, , selected, doomed] = makeMaterials(drawing, 0);
  return [plain!, selected!, doomed!].map((each) => {
    each.visible = !drawing.isGone;
    return striped(each, leansBack);
  });
}

/** How a face is drawn: as it is, under the mouse, and selected. `paint` gives the first two their look. `wires` is
 * how many triangles a mesh has, and 0 for other parts. */
function makeMaterials(
  { shading, isClear, isGone, hasWires }: Drawing,
  wires: number,
  thread?: Partial<ThreadPictures>,
) {
  const options = {
    side: DoubleSide,
    ...PUSHED,
    transparent: isClear,
    depthWrite: !isClear,
  };
  // The more triangles there are, the fainter each is, or together they would look solid.
  const inWires =
    hasWires && wires > 0
      ? new MeshBasicMaterial({
          wireframe: true,
          transparent: true,
          opacity: Math.min(Math.max(20 / Math.sqrt(wires), 0.04), 0.35),
          depthWrite: false,
        })
      : undefined;
  if (shading === "realistic") {
    const surface = {
      ...options,
      ...(thread && {
        ...(thread.normal
          ? { normalMap: thread.normal, clearcoatNormalMap: thread.normal }
          : { vertexColors: true }),
        map: thread.shade,
        // Or lacquer and black plastic would shine in the root too.
        clearcoatMap: thread.shade,
        specularColorMap: thread.shade,
      }),
    };
    return [
      inWires ?? realMaterial(undefined, { ...surface, visible: !isGone }, tone),
      realMaterial(undefined, surface, tone),
      new MeshLambertMaterial({ ...options, ...glowing("selected-face") }),
      new MeshLambertMaterial({ ...options, ...glowing("doomed-face") }),
    ];
  }
  return [
    inWires ?? new MeshLambertMaterial({ ...options, visible: !isGone }),
    new MeshLambertMaterial(options),
    new MeshLambertMaterial({
      ...options,
      color: themeColor("selected-face"),
      emissive: themeColor("selected-glow"),
    }),
    new MeshLambertMaterial({
      ...options,
      color: themeColor("doomed-face"),
      emissive: themeColor("doomed-glow"),
    }),
  ];
}

/** For every state a face can be in, by its number. */
const makeAllMaterials = (
  drawing: Drawing,
  index: number,
  wires: number,
  thread?: ThreadPictures,
) => [
  ...makeMaterials(drawing, wires),
  ...makeCutMaterials(drawing, index % 2 === 1),
  ...(thread ? makeMaterials(drawing, wires, thread).slice(0, 2) : []),
  // The grooves lean by themselves, and say how much light gets into them.
  ...(thread ? makeMaterials(drawing, wires, { shade: thread.shade }).slice(0, 2) : []),
];

/** Mostly its own glow, so that it is the same color in every light. */
function glowing(name: Parameters<typeof themeColor>[0]) {
  const color = new Color(themeColor(name));
  return {
    color: color.clone().multiplyScalar(0.2),
    emissive: color.multiplyScalar(0.75),
  };
}

const isDoomed = ({ names }: Face, doomed: ReadonlySet<string>) =>
  doomed.size > 0 && names.some((name) => doomed.has(name.split("/", 1)[0]!));

/** Whether this is the whole part, or the step that made every face of it. */
export const isAllOf = ({ kind, part, name }: Picked, { id, faces }: Solid) =>
  part === id &&
  (kind === "part" || (kind === "step" && faces.every((face) => isMadeBy(name, face))));

function stateOf(
  face: Face,
  part: string,
  selected: Picked[],
  hovered: Picked | null,
  /** Whether a box that is being drawn takes the part. */
  isBoxed: boolean,
  doomed: ReadonlySet<string>,
  /** Whether a thread that is selected lights up its face. */
  lightsThreads: boolean,
  step?: string,
) {
  if (isMadeByCut(face)) return CUT;
  if (isDoomed(face, doomed)) return DOOMED;
  if (step && isMadeBy(step, face)) return SELECTED;
  const isSelected = selected.some(
    (thing) =>
      (thing.kind === "step" &&
        (isMadeBy(thing.name, face) || (lightsThreads && isThreadedBy(thing.name, face)))) ||
      (thing.kind === "part" && thing.part === part) ||
      (thing.kind === "face" && thing.part === part && thing.name === face.name),
  );
  if (isSelected) return SELECTED;
  const isHovered =
    isBoxed ||
    (hovered?.part === part &&
      (hovered.kind === "part" || (hovered.kind === "face" && hovered.name === face.name)));
  return isHovered ? HOVERED : PLAIN;
}

/** Draws neighbouring faces in the same state in one go. Those with a thread can be two pieces. */
function applyStates(
  geometry: BufferGeometry,
  solid: Solid,
  states: number[],
  showsThreads: boolean,
  /** The faces that have real grooves. */
  grooved: ReadonlySet<number>,
) {
  const pieces = solid.faces.flatMap((face, index) => {
    const state = states[index]!;
    const end = face.start + face.triangles;
    const hasGrooves = grooved.has(index);
    const isLit = state !== PLAIN && state !== HOVERED;
    if (!hasGrooves && (!showsThreads || isLit)) return [{ end, state }];
    const thread = hasGrooves ? LEFT_OUT : state === PLAIN ? THREAD : THREAD_HOVERED;
    const from = threadStart(solid, face);
    return [...(from > face.start ? [{ end: from, state }] : []), { end, state: thread }].slice(
      0,
      from === end ? 1 : 2,
    );
  });
  geometry.clearGroups();
  let start = 0;
  pieces.forEach(({ end, state }, index) => {
    if (state === pieces[index + 1]?.state) return;
    if (state !== LEFT_OUT) geometry.addGroup(start * 3, (end - start) * 3, state);
    start = end;
  });
}

function makeFaces({ positions, normals, turns, triangles }: Solid) {
  const faces = new BufferGeometry()
    .setAttribute("position", new BufferAttribute(positions, 3))
    .setAttribute("normal", new BufferAttribute(normals, 3))
    .setIndex(new BufferAttribute(triangles, 1));
  if (turns) faces.setAttribute("uv1", new BufferAttribute(turns, 2));
  return faces;
}

/** Lines that can be told from a face, and from the view behind it once that shows through. */
function edgeColorOn(face: string, opacity: number) {
  if (!opacity) return "edge-alone";
  // You look through a front and a back.
  const seen = new Color(themeColor("view")).lerp(new Color(face), 1 - (1 - opacity) ** 2);
  return isDark(`#${seen.getHexString()}`, opacity) ? "edge-on-dark" : "edge";
}

/** In a big file most parts stay the same after a change, and those are left alone. */
const Part = memo(function Part(part: VisiblePart) {
  const { whole, drawn, place, outline, index, look } = part;
  // One that is moved doesn't have to be made again, unless a section view cuts through it.
  const isCut = part.solid !== whole;
  const solid = isCut ? part.solid : drawn;
  const matrix = useMemo(() => matrixOf(placingOf(isCut ? undefined : place)), [isCut, place]);
  return (
    <group matrix={matrix} matrixAutoUpdate={false}>
      <Body {...{ solid, drawn, outline, index, look }} />
    </group>
  );
});

interface BodyProps extends Pick<VisiblePart, "drawn" | "outline" | "index" | "look"> {
  /** What there is to see of it, where the group around it doesn't have to move it any more. */
  solid: Solid;
}

/** What is selected, where a rigid group stands for all of its parts. */
function useLit() {
  const selected = useSelection((state) => state.selected);
  const groups = useCurrentDocument()?.rigid_groups;
  return useMemo(() => {
    if (!selected.some(({ kind }) => kind === "rigid_group")) return selected;
    return selected.flatMap((thing): Picked[] =>
      thing.kind === "rigid_group"
        ? (groups?.find(({ id }) => id === thing.name)?.parts ?? []).map((part) => ({
            kind: "part",
            part,
            name: "",
          }))
        : [thing],
    );
  }, [selected, groups]);
}

/** By itself, as nothing in it changes while a part only moves. */
const Body = memo(function Body(part: BodyProps) {
  const { solid, drawn, outline, index, look: saved } = part;
  const shading = useView((view) => view.shading);
  const transparency = useView((view) => view.transparency);
  const hasEdges = useView((view) => view.edges);
  const selected = useLit();
  const hovered = useSelection((state) => state.hovered);
  const isBoxed = useBox((state) => state.parts.has(solid.id));
  const step = usePreview((state) => state.preview?.step);
  const doomed = useDeleting((state) => state.doomed);
  const invalidate = useThree((state) => state.invalidate);

  const faces = useMemo(() => makeFaces(solid), [solid]);
  const edges = useMemo(() => {
    const lines = [...solid.edges.map(({ line }) => line), ...outline];
    return new BufferGeometry().setAttribute(
      "position",
      new BufferAttribute(edgePieces(solid, lines), 3),
    );
  }, [solid, outline]);
  const wires = solid.mesh ? solid.triangles.length / 3 : 0;
  const isReal = shading === "realistic";
  // In the Realistic mode, a selected part only gets orange edges, or you couldn't see its material.
  // A step that made all of it, such as the one that was just added, counts as the part.
  const isWhole = selected.some((thing) => isAllOf(thing, drawn));
  const isOutlined = isReal && isWhole;
  const tried = useTrying(({ shown, look }) => (shown.includes(solid.id) ? look : undefined));
  const look = tried ?? saved;
  const thread = useThreadPictures(isReal && solid.turns !== undefined);
  const [isClear, isGone] = [transparency > 0, transparency === 1];
  const drawing = useMemo<Drawing>(
    () => ({ shading, isClear, isGone, hasWires: isGone && hasEdges }),
    [shading, isClear, isGone, hasEdges],
  );
  // The look is painted on, so that changing it makes nothing anew.
  const materials = useMemo(
    () => makeAllMaterials(drawing, index, wires, thread),
    [drawing, index, wires, thread],
  );
  /** How much one face of it covers what is behind it. */
  const opacity = (isReal ? look.opacity : 1) * (1 - transparency);
  // Through see-through lines, see-through faces behind them have to show too. `Edges` says how.
  const showsBehind = useView((view) => view.edges && view.edgeStrength < 1) && opacity < 1;
  const behind = useMemo(
    () =>
      showsBehind
        ? makeAllMaterials(drawing, index, wires, thread).map((each) =>
            Object.assign(each, { depthFunc: GreaterDepth, ...ON_LINES }),
          )
        : [],
    [showsBehind, drawing, index, wires, thread],
  );
  const cover = useMemo(() => coverOf(transparency), [transparency]);
  const isClearItself = isReal && look.opacity < 1;
  const showsNearest = cover.nearest > 0 && !isClearItself;
  const showsClearBehind = cover.nearest > 0 && isClearItself;
  const clearBehind = useMemo(
    () =>
      showsClearBehind
        ? makeAllMaterials(drawing, index, wires, thread).map((each) =>
            Object.assign(each, BEHIND_NEAREST),
          )
        : [],
    [showsClearBehind, drawing, index, wires, thread],
  );
  const nearest = useMemo(
    () => (showsNearest ? makeAllMaterials(drawing, index, wires, thread) : []),
    [showsNearest, drawing, index, wires, thread],
  );
  useLayoutEffect(() => {
    const lit = litOf(cover.all);
    paint(materials, look, drawing, cover.all, lit, HOVERED_OPACITY, isBoxed);
    paint(behind, look, drawing, cover.all, lit, HOVERED_OPACITY, isBoxed);
    paint(clearBehind, look, drawing, cover.all, lit, HOVERED_OPACITY, isBoxed);
    paint(nearest, look, drawing, cover.nearest, cover.nearest, 0, isBoxed);
    invalidate();
  }, [materials, behind, clearBehind, nearest, look, drawing, cover, isBoxed, invalidate]);
  const holdLook = useHoldLook(solid.id);
  const edgeColor = edgeColorOn(isReal ? look.color : look.shaded, opacity);
  useEffect(() => () => faces.dispose(), [faces]);
  useEffect(() => () => edges.dispose(), [edges]);
  useEffect(() => () => materials.forEach((each) => each.dispose()), [materials]);
  useEffect(() => () => behind.forEach((each) => each.dispose()), [behind]);
  useEffect(() => () => nearest.forEach((each) => each.dispose()), [nearest]);
  useEffect(() => () => clearBehind.forEach((each) => each.dispose()), [clearBehind]);

  const body = useRef<Mesh>(null);
  const grooved = useGrooved(solid, thread !== undefined, body);
  const states = useMemo(() => {
    const things = isOutlined ? selected.filter((thing) => !isAllOf(thing, drawn)) : selected;
    const isGoing = drawn.faces.every((face) => isDoomed(face, doomed));
    const cut = isGoing ? CUT_DOOMED : isWhole && !isOutlined ? CUT_SELECTED : CUT;
    return solid.faces.map((face) => {
      const state = stateOf(face, solid.id, things, hovered, isBoxed, doomed, !isReal, step);
      return state === CUT ? cut : state;
    });
  }, [solid, drawn, selected, hovered, isBoxed, isWhole, isOutlined, isReal, doomed, step]);
  useLayoutEffect(() => {
    const without = new Set(grooved.map(({ face }) => face));
    applyStates(faces, solid, states, thread !== undefined, without);
    invalidate();
  }, [faces, solid, states, thread, grooved, invalidate]);
  const grooveState = (face: number) => {
    const state = states[face]!;
    return state === PLAIN ? GROOVES : state === HOVERED ? GROOVES_HOVERED : state;
  };
  const castShadow = isReal && opacity === 1;
  const renderOrder = isClearItself ? CLEAR : 0;

  return (
    <>
      <mesh
        ref={body}
        geometry={faces}
        material={materials}
        castShadow={castShadow}
        receiveShadow={isReal}
        renderOrder={renderOrder}
      />
      <Grooves
        threads={grooved}
        materialOf={(face) => materials[grooveState(face)]}
        castShadow={castShadow}
        renderOrder={renderOrder}
      />
      {showsClearBehind && (
        <>
          <mesh
            geometry={faces}
            material={clearBehind}
            receiveShadow={isReal}
            renderOrder={CLEAR_BEHIND}
          />
          <Grooves
            threads={grooved}
            materialOf={(face) => clearBehind[grooveState(face)]}
            renderOrder={CLEAR_BEHIND}
          />
        </>
      )}
      {showsNearest && (
        <>
          <mesh geometry={faces} material={howFarOfAll} renderOrder={HOW_FAR} />
          <mesh geometry={faces} material={nearest} receiveShadow={isReal} renderOrder={NEAREST} />
          <Grooves threads={grooved} materialOf={() => howFarGrooves} renderOrder={HOW_FAR} />
          <Grooves
            threads={grooved}
            materialOf={(face) => nearest[grooveState(face)]}
            renderOrder={NEAREST}
          />
        </>
      )}
      {isOutlined ? (
        <Outline edges={edges} />
      ) : (
        holdLook && <Outline edges={edges} color={holdLook} width={2} />
      )}
      {showsBehind && <mesh geometry={faces} material={behind} renderOrder={BEHIND} />}
      {hasEdges && <Edges geometry={edges} color={edgeColor} />}
    </>
  );
});

let dot: CanvasTexture | undefined;

/** A white dot with a dark rim. The rim stays dark whatever color the dot is given. */
function dotPicture() {
  if (dot) return dot;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const draw = canvas.getContext("2d");
  if (draw) {
    draw.arc(32, 32, 27, 0, 2 * Math.PI);
    draw.fillStyle = themeColor("light");
    draw.fill();
    draw.strokeStyle = themeColor("edge");
    draw.lineWidth = 7;
    draw.stroke();
  }
  dot = new CanvasTexture(canvas);
  return dot;
}

/** Over everything else, and as big at any distance. The size is in pixels. */
export function Dot({
  at,
  color,
  size = 14,
  order = 2,
}: {
  at: [number, number, number];
  color: string;
  size?: number;
  /** Of things that are drawn over everything, a higher one goes over a lower one. */
  order?: number;
}) {
  const place = useMemo(() => new Float32Array(at), [at]);
  return (
    <points renderOrder={order}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[place, 3]} />
      </bufferGeometry>
      <pointsMaterial
        map={dotPicture()}
        color={themeColor(color)}
        size={size}
        sizeAttenuation={false}
        depthTest={false}
        transparent
      />
    </points>
  );
}

/** An edge or a corner that is selected or under the mouse, over everything else. */
function Mark({ thing, isSelected }: { thing: Picked; isSelected: boolean }) {
  const parts = useVisibleParts();
  const solid = parts.find((part) => part.solid.id === thing.part)?.solid;
  const color = isSelected ? "selected" : "hovered";
  if (thing.kind === "edge") {
    // A section view can leave more than one piece of it.
    const pieces = solid?.edges.filter(({ name }) => name === thing.name);
    return pieces?.map(({ line }) => (
      <WideLine
        key={line.slice(0, 3).join()}
        points={line}
        color={color}
        width={isSelected ? 4 : 3}
        onTop
      />
    ));
  }
  if (thing.kind === "spot") {
    const at = solid && spotPlace(solid, thing.name);
    return at && <Dot at={at} color={color} />;
  }
  // Its face doesn't light up in Realistic, or you couldn't see the thread.
  if (thing.kind === "step")
    return parts.flatMap(({ solid: each }) =>
      each.faces
        .filter((face) => isThreadedBy(thing.name, face))
        .map((face) => (
          <Around key={`${each.id} ${face.name}`} solid={each} face={face} color="selected" />
        )),
    );
  if (thing.kind !== "corner") return null;
  const corner = solid?.corners.find(({ name }) => name === thing.name);
  return corner && <Dot at={corner.at} color={color} />;
}

/** Where a part really is, while the view has it where it was drawn. */
function Ghost({ solid, place }: { solid: Solid; place: PartPlace }) {
  const edges = useMemo(
    () =>
      new BufferGeometry().setAttribute(
        "position",
        new BufferAttribute(
          edgePieces(
            solid,
            solid.edges.map(({ line }) => line),
          ),
          3,
        ),
      ),
    [solid],
  );
  useEffect(() => () => edges.dispose(), [edges]);
  const matrix = useMemo(() => matrixOf(placingOf(place)), [place]);
  return (
    <group matrix={matrix} matrixAutoUpdate={false}>
      <lineSegments geometry={edges}>
        <lineBasicMaterial color={themeColor("edge-alone")} transparent opacity={0.3} />
      </lineSegments>
    </group>
  );
}

/** What later steps had made of a part, while the engine is still busy with the one that is changing. */
function Faded() {
  const solid = usePreview((state) => state.preview?.solids.faded);
  const faces = useMemo(() => solid && makeFaces(solid), [solid]);
  useEffect(() => () => faces?.dispose(), [faces]);
  const document = useCurrentDocument();
  const hidden = useHidden();
  const hasNearest = useView((view) => coverOf(view.transparency).nearest > 0);
  const index = document?.parts.findIndex(({ id }) => id === solid?.id) ?? -1;
  if (!solid || !faces || index < 0 || hidden.has(solid.id)) return null;
  // Once in front of see-through parts, and once behind their nearest faces.
  return [false, ...(hasNearest ? [true] : [])].map((isBehind) => (
    <mesh key={String(isBehind)} geometry={faces} renderOrder={isBehind ? CLEAR_BEHIND : 1}>
      <meshLambertMaterial
        {...(isBehind && BEHIND_NEAREST)}
        color={themeColor("light")}
        side={DoubleSide}
        transparent
        opacity={0.22}
        depthWrite={false}
        polygonOffset
        polygonOffsetFactor={2}
        polygonOffsetUnits={2}
      />
    </mesh>
  ));
}

function Ghosts() {
  const solids = useServer((state) => state.solids);
  const document = useCurrentDocument();
  const hidden = useHidden();
  if (!useAsDrawn()) return null;
  return document?.parts.map(({ id, place }) => {
    const solid = place && !hidden.has(id) && solids?.parts.find((each) => each.id === id);
    return solid && <Ghost key={id} solid={solid} place={place} />;
  });
}

/** The parts of the open document. */
export function Parts() {
  // The light and the shadows on the ground stay as they are when the view is cut open.
  const parts = useWholeParts();
  const visible = useVisibleParts();
  const selected = useSelection((state) => state.selected);
  const hovered = useSelection((state) => state.hovered);
  const isOpen = useServer((state) => state.solids !== null);
  const isReal = useView((view) => view.shading === "realistic");
  useEffect(() => {
    if (!isOpen) return;
    // A sketch opened before this keeps its view. What you go back to afterwards shows it all.
    const { open } = useSketch.getState();
    if (open)
      useSketch.setState({
        open: { ...open, view: { ...open.view, pose: fitted(open.view.pose) } },
      });
    // Someone can have gone to a camera before the parts were there.
    else if (!useView.getState().camera) zoomToFit();
  }, [isOpen]);

  return (
    <>
      {isReal ? <RealLights parts={parts} /> : <PlainLights />}
      {visible.map((part) => (
        <Part key={part.solid.id} {...part} />
      ))}
      <Ghosts />
      <Faded />
      {hovered && !isIn(selected, hovered) && <Mark thing={hovered} isSelected={false} />}
      {selected.map((thing) => (
        <Mark key={`${thing.kind} ${thing.part} ${thing.name}`} thing={thing} isSelected />
      ))}
    </>
  );
}
