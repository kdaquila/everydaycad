import { useThree } from "@react-three/fiber";
import { memo, useEffect, useLayoutEffect, useMemo } from "react";
import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  MeshLambertMaterial,
} from "three";

import { type ShownPart, useShownParts } from "@/model/open";
import { isIn, type Picked, useSelection } from "@/model/selection";
import type { Face, Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";

import { edgePieces } from "./edgePieces";
import { themeColor } from "./themeColor";
import { fitted, useView, zoomToFit } from "./view";
import { WideLine } from "./WideLine";

const PART_COLORS = ["part-1", "part-2", "part-3", "part-4", "part-5"];
/** Three.js measures light differently from the mockup's version, by exactly this much. */
const BRIGHTNESS = 0.62 * Math.PI;

function Lights() {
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

/** Looks for a face: as it is, under the mouse, and selected. */
function makeMaterials(color: string, isXray: boolean, isWireframe: boolean) {
  const plain = new Color(themeColor(color));
  const options = {
    side: DoubleSide,
    // Pushes faces back a little, so that the lines along their edges are never hidden.
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    transparent: isXray,
    opacity: isXray ? 0.42 : 1,
    depthWrite: !isXray,
  };
  const light = plain.clone().lerp(new Color(themeColor("light")), 0.35);
  return [
    new MeshLambertMaterial({ ...options, color: plain, visible: !isWireframe }),
    // In a wireframe there is nothing to light up, so the face itself shines through.
    new MeshLambertMaterial({
      ...options,
      color: light,
      ...(isWireframe && { transparent: true, opacity: 0.3, depthWrite: false }),
    }),
    new MeshLambertMaterial({
      ...options,
      opacity: isXray ? 0.8 : 1,
      color: themeColor("selected-face"),
      emissive: themeColor("selected-glow"),
    }),
  ];
}

function lookOf(face: Face, part: string, selected: Picked[], hovered: Picked | null) {
  const isSelected = selected.some(
    (thing) =>
      (thing.kind === "step" && face.names.some((name) => name.startsWith(`${thing.name}/`))) ||
      (thing.kind === "part" && thing.part === part) ||
      (thing.kind === "face" && thing.part === part && thing.name === face.name),
  );
  if (isSelected) return SELECTED;
  const isHovered = hovered?.kind === "face" && hovered.part === part && hovered.name === face.name;
  return isHovered ? HOVERED : PLAIN;
}

/** Draws neighbouring faces that look the same in one go. */
function applyLooks(geometry: BufferGeometry, faces: Face[], looks: number[]) {
  geometry.clearGroups();
  let start = 0;
  faces.forEach((face, index) => {
    const end = face.start + face.triangles;
    if (looks[index] === looks[index + 1]) return;
    geometry.addGroup(start * 3, (end - start) * 3, looks[index]);
    start = end;
  });
}

function makeFaces({ positions, normals, triangles }: Solid) {
  return new BufferGeometry()
    .setAttribute("position", new BufferAttribute(positions, 3))
    .setAttribute("normal", new BufferAttribute(normals, 3))
    .setIndex(new BufferAttribute(triangles, 1));
}

/** In a big file most parts stay the same after a change, and those are left alone. */
const Part = memo(function Part({ solid, index }: ShownPart) {
  const shading = useView((view) => view.shading);
  const isXray = useView((view) => view.xray);
  const selected = useSelection((state) => state.selected);
  const hovered = useSelection((state) => state.hovered);
  const invalidate = useThree((state) => state.invalidate);

  const faces = useMemo(() => makeFaces(solid), [solid]);
  const edges = useMemo(
    () => new BufferGeometry().setAttribute("position", new BufferAttribute(edgePieces(solid), 3)),
    [solid],
  );
  const isWireframe = shading === "wireframe";
  const color = PART_COLORS[index % PART_COLORS.length]!;
  const materials = useMemo(
    () => makeMaterials(color, isXray, isWireframe),
    [color, isXray, isWireframe],
  );
  useEffect(() => () => faces.dispose(), [faces]);
  useEffect(() => () => edges.dispose(), [edges]);
  useEffect(() => () => materials.forEach((material) => material.dispose()), [materials]);

  useLayoutEffect(() => {
    const looks = solid.faces.map((face) => lookOf(face, solid.id, selected, hovered));
    applyLooks(faces, solid.faces, looks);
    invalidate();
  }, [solid, faces, selected, hovered, invalidate]);

  return (
    <>
      <mesh geometry={faces} material={materials} />
      {shading !== "shaded" && (
        <lineSegments geometry={edges}>
          <lineBasicMaterial color={themeColor(isWireframe ? "edge-alone" : "edge")} />
        </lineSegments>
      )}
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
}: {
  at: [number, number, number];
  color: string;
  size?: number;
}) {
  const place = useMemo(() => new Float32Array(at), [at]);
  return (
    <points renderOrder={2}>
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
  const parts = useShownParts();
  const solid = parts.find((part) => part.solid.id === thing.part)?.solid;
  const color = isSelected ? "selected" : "hovered";
  if (thing.kind === "edge") {
    const edge = solid?.edges.find(({ name }) => name === thing.name);
    return edge && <WideLine points={edge.line} color={color} width={isSelected ? 4 : 3} onTop />;
  }
  if (thing.kind !== "corner") return null;
  const corner = solid?.corners.find(({ name }) => name === thing.name);
  return corner && <Dot at={corner.at} color={color} />;
}

/** The parts of the open document. */
export function Parts() {
  const parts = useShownParts();
  const selected = useSelection((state) => state.selected);
  const hovered = useSelection((state) => state.hovered);
  const isOpen = useServer((state) => state.solids !== null);
  useEffect(() => {
    if (!isOpen) return;
    // A sketch opened before this keeps its view. What you go back to afterwards shows it all.
    const { open } = useSketch.getState();
    if (!open) zoomToFit();
    else
      useSketch.setState({
        open: { ...open, view: { ...open.view, pose: fitted(open.view.pose) } },
      });
  }, [isOpen]);

  return (
    <>
      <Lights />
      {parts.map((part) => (
        <Part key={part.solid.id} {...part} />
      ))}
      {hovered && !isIn(selected, hovered) && <Mark thing={hovered} isSelected={false} />}
      {selected.map((thing) => (
        <Mark key={`${thing.kind} ${thing.part} ${thing.name}`} thing={thing} isSelected />
      ))}
    </>
  );
}
