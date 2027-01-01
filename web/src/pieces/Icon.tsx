import { cn } from "cn";
import type { ReactNode } from "react";

/* Our own drawings, 20 by 20. `f` is the part that gets the blue fill. */
const f = { className: "fill-icon-fill stroke-icon-line" };
const box = "M3 7l7-4 7 4v7l-7 4-7-4z";
/** Lit from above, so that it looks solid without any lines. */
const cube = (
  <g className="stroke-none">
    <path className="fill-icon-line" d="M3 7l7-4 7 4-7 4z" />
    <path className="fill-icon-fill" d="M3 7l7 4v7l-7-4z" />
    <path className="fill-icon-shade" d="M17 7l-7 4v7l7-4z" />
  </g>
);

const drawings = {
  sketch: (
    <>
      <path d="M3 13l5-9 9 3-4 9z" />
      <path {...f} d="M9 11l5-5 2 2-5 5H9z" />
    </>
  ),
  plane: (
    <>
      <path d="M2 16h16" />
      <path {...f} d="M3 13L8 4l9-1.5-5 9z" />
    </>
  ),
  import: (
    <>
      <path d="M3 9v7a1 1 0 001 1h12a1 1 0 001-1V9" />
      <path {...f} d="M10 13l-4-4h2.5V3h3v6H14z" />
    </>
  ),
  axis: (
    <>
      <path d="M3.5 16.5L16 4" strokeDasharray="4 2 1 2" />
      <path {...f} d="M17.5 2.5l-1.2 4.4-3.2-3.2z" />
    </>
  ),
  ucs: (
    <>
      <path d="M8 12V3M8 12h9M8 12l-5 5M6 5l2-2 2 2M15 10l2 2-2 2M3 14.2V17h2.8" />
      <circle {...f} cx="8" cy="12" r="2" />
    </>
  ),
  rectangle: (
    <>
      <path d="M4 5h12v10H4z" />
      <circle {...f} cx="4" cy="5" r="1.6" />
      <circle {...f} cx="16" cy="15" r="1.6" />
    </>
  ),
  circle: (
    <>
      <circle cx="10" cy="10" r="7" />
      <circle {...f} cx="10" cy="10" r="1.5" />
    </>
  ),
  arc: <path d="M4 15a11 11 0 0112-11" />,
  conic: (
    <>
      <path d="M3 16C6 7 14 7 17 16" />
      <path d="M3 16L10 3l7 13" strokeDasharray="1.5 1.8" />
      <circle {...f} cx="10" cy="3" r="1.5" />
    </>
  ),
  midLine: (
    <>
      <path d="M3 17L17 3" />
      <circle {...f} cx="10" cy="10" r="1.8" />
    </>
  ),
  centerRectangle: (
    <>
      <path d="M3 4.5h14v11H3z" />
      <path d="M3 4.5l14 11M17 4.5l-14 11" strokeDasharray="1.5 1.8" strokeWidth="1" />
      <circle {...f} cx="10" cy="10" r="1.5" />
    </>
  ),
  threeRectangle: (
    <>
      <path d="M2.5 11.5L12 4l5.5 5L8 16.5z" />
      <circle {...f} cx="2.5" cy="11.5" r="1.5" />
      <circle {...f} cx="12" cy="4" r="1.5" />
      <circle {...f} cx="17.5" cy="9" r="1.5" />
    </>
  ),
  twoCircle: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M3 10h14" strokeDasharray="1.5 1.8" strokeWidth="1" />
      <circle {...f} cx="3" cy="10" r="1.5" />
      <circle {...f} cx="17" cy="10" r="1.5" />
    </>
  ),
  threeCircle: (
    <>
      <circle cx="10" cy="10" r="7" />
      <circle {...f} cx="10" cy="3" r="1.5" />
      <circle {...f} cx="3.94" cy="13.5" r="1.5" />
      <circle {...f} cx="16.06" cy="13.5" r="1.5" />
    </>
  ),
  touchTwoCircle: (
    <>
      <path d="M3 2v15h15" />
      <circle {...f} cx="9" cy="11" r="6" />
    </>
  ),
  touchThreeCircle: (
    <>
      <path d="M10 1.5L1.5 17h17z" />
      <circle {...f} cx="10" cy="12.1" r="4.9" />
    </>
  ),
  centerArc: (
    <>
      <path d="M15.5 14.5A11 11 0 004.5 3.5" />
      <path d="M4.5 3.5v11h11" strokeDasharray="1.5 1.8" strokeWidth="1" />
      <circle {...f} cx="4.5" cy="14.5" r="1.5" />
    </>
  ),
  tangentArc: (
    <>
      <path d="M2.5 16H8" />
      <path className="stroke-icon-line" d="M8 16a8.5 8.5 0 008.5-8.5V4" />
      <circle {...f} cx="8" cy="16" r="1.5" />
    </>
  ),
  centerSlot: (
    <>
      <path d="M6.5 6h7a4 4 0 010 8h-7a4 4 0 010-8z" />
      <circle {...f} cx="10" cy="10" r="1.6" />
    </>
  ),
  endSlot: (
    <>
      <path d="M6.5 6h7a4 4 0 010 8h-7a4 4 0 010-8z" />
      <circle {...f} cx="2.5" cy="10" r="1.6" />
      <circle {...f} cx="17.5" cy="10" r="1.6" />
    </>
  ),
  arcSlot: (
    <>
      <path d="M2 14a8 8 0 0116 0 2.4 2.4 0 01-4.8 0 3.2 3.2 0 00-6.4 0A2.4 2.4 0 012 14z" />
    </>
  ),
  midSidePolygon: (
    <>
      <path d="M10 3l6.5 3.75v6.5L10 17l-6.5-3.75v-6.5z" />
      <circle {...f} cx="10" cy="10" r="1.4" />
      <circle {...f} cx="16.5" cy="10" r="1.4" />
    </>
  ),
  edgePolygon: (
    <>
      <path d="M10 3l6.5 3.75v6.5L10 17l-6.5-3.75v-6.5z" />
      <circle {...f} cx="16.5" cy="6.75" r="1.5" />
      <circle {...f} cx="16.5" cy="13.25" r="1.5" />
    </>
  ),
  move: (
    <path d="M10 2.5v15M2.5 10h15M8 4.5l2-2 2 2M8 15.5l2 2 2-2M4.5 8l-2 2 2 2M15.5 8l2 2-2 2" />
  ),
  turn: <path d="M16 10a6 6 0 11-2-4.5M14.5 2v4h-4" />,
  polygon: <path d="M10 3l6.5 3.75v6.5L10 17l-6.5-3.75v-6.5z" />,
  slot: (
    <>
      <path d="M6.5 6h7a4 4 0 010 8h-7a4 4 0 010-8z" />
      <circle {...f} cx="6.5" cy="10" r="1.4" />
      <circle {...f} cx="13.5" cy="10" r="1.4" />
    </>
  ),
  picture: (
    <>
      <path d="M3 4.5h14v11H3z" />
      <path d="M3 13.5l4-4 3.5 3.5 2.5-2.5 4 4" />
      <circle {...f} cx="13" cy="7.8" r="1.3" />
    </>
  ),
  project: (
    <>
      <path {...f} d="M6 3h11l-3 5H3z" />
      <path d="M3 17h11l3-5" />
      <path d="M3 10.5v4M14 10.5v4" strokeDasharray="1.5 1.5" />
    </>
  ),
  point: (
    <>
      <path d="M10 3v3.5M10 13.5V17M3 10h3.5M13.5 10H17" />
      <circle {...f} cx="10" cy="10" r="1.8" />
    </>
  ),
  dimension: <path d="M3 5v10M17 5v10M3 10h14M6 7l-3 3 3 3M14 7l3 3-3 3" />,
  coincident: (
    <>
      <path d="M3 15L15 3" />
      <circle {...f} cx="9" cy="9" r="2.6" />
    </>
  ),
  separate: (
    <>
      <path d="M7 13l-4.5 4.5M13 7l4.5-4.5" />
      <circle {...f} cx="7" cy="13" r="1.8" />
      <circle {...f} cx="13" cy="7" r="1.8" />
    </>
  ),
  level: (
    <>
      <path d="M3 16h9M16 3v9" />
      <circle {...f} cx="3.5" cy="16" r="1.7" />
      <circle {...f} cx="16" cy="3.5" r="1.7" />
    </>
  ),
  midpoint: (
    <>
      <path d="M3 15h14M3 12v6M17 12v6" />
      <path {...f} d="M10 14L6.5 7h7z" />
    </>
  ),
  horizontal: (
    <>
      <path d="M3 10h14" strokeWidth="2" />
      <path d="M5 6v8M15 6v8" />
    </>
  ),
  vertical: (
    <>
      <path d="M10 3v14" strokeWidth="2" />
      <path d="M6 5h8M6 15h8" />
    </>
  ),
  tangent: (
    <>
      <path d="M3 16h14" />
      <circle {...f} cx="10" cy="10.5" r="5.5" />
    </>
  ),
  equal: <path d="M4 7.5h12M4 12.5h12" strokeWidth="2" />,
  parallel: <path d="M4 16L10 4M10 16l6-12" strokeWidth="2" />,
  perpendicular: (
    <>
      <path d="M3 16h14M10 16V4" strokeWidth="2" />
      <path {...f} d="M10 12h4v4h-4z" />
    </>
  ),
  extrude: (
    <>
      <path d="M3 12l7-3 7 3-7 4z" />
      <path {...f} d="M10 11V2M7 5l3-3 3 3" />
    </>
  ),
  revolve: (
    <>
      <path d="M10 2v16" />
      <path {...f} d="M12 5h4v10h-4z" />
      <path d="M7 5c-5 2-5 8 0 10" />
    </>
  ),
  sweep: (
    <>
      <path d="M3 16C3 8 9 9 16 4" />
      <circle {...f} cx="3.5" cy="15" r="2" />
    </>
  ),
  loft: <path d="M3 16h14M7 5h6M3 16L7 5M17 16L13 5" />,
  box: (
    <>
      <path {...f} d="M3 8h9v9H3z" />
      <path d="M3 8l5-5h9v9l-5 5M12 8l5-5" />
    </>
  ),
  cylinder: (
    <>
      <path d="M4 5.5v9c0 3.3 12 3.3 12 0v-9" />
      <ellipse {...f} cx="10" cy="5.5" rx="6" ry="2.5" />
    </>
  ),
  sphere: (
    <>
      <circle {...f} cx="10" cy="10" r="7" />
      <path d="M3 10c0 3.2 14 3.2 14 0" />
    </>
  ),
  pipe: (
    <>
      <path d="M2.5 14.5V9a6.5 6.5 0 016.5-6.5h5.5M9.5 14.5V11A1.5 1.5 0 0111 9.5h3.5" />
      <ellipse {...f} cx="6" cy="14.5" rx="3.5" ry="2" />
      <ellipse {...f} cx="14.5" cy="6" rx="2" ry="3.5" />
    </>
  ),
  coil: (
    <>
      <path d="M4 5c0-2.5 12-2.5 12 0S4 7.5 4 10s12 2.5 12 0M4 10c0 2.5 12 2.5 12 5" />
      <path d="M4 15c0 2.5 12 2.5 12 0" />
      <circle {...f} cx="4" cy="15" r="1.7" />
    </>
  ),
  hole: (
    <>
      <path d="M3 6.5h14V16H3z" />
      <path {...f} d="M8 6.5h4V13l-2 1.5L8 13z" />
    </>
  ),
  fillet: (
    <>
      <path d="M4 17V10a6 6 0 016-6h7" />
      <path {...f} d="M4 10a6 6 0 016-6" />
      <path d="M4 4h1M4 7V4h3" strokeDasharray="1 2" />
    </>
  ),
  chamfer: <path d="M4 17v-7l6-6h7" />,
  shell: (
    <>
      <path d="M3 5h14v11H3z" />
      <path d="M6 5v8h8V5" />
    </>
  ),
  thread: (
    <>
      <path {...f} d="M6 2h8v16H6z" />
      <path d="M5 7l10-3M5 11l10-3M5 15l10-3" />
    </>
  ),
  array: <path d="M3 3h5v5H3zM12 3h5v5h-5zM3 12h5v5H3zM12 12h5v5h-5z" />,
  mirror: <path d="M10 2v16M8 5L3 15h5zM12 5l5 10h-5z" />,
  joint: (
    <>
      <circle {...f} cx="10" cy="10" r="2" />
      <path d="M10 10V3M10 10l6 4M10 10l-6 4" />
    </>
  ),
  combine: (
    <>
      <path {...f} d="M3 3h9v5h5v9H8v-5H3z" />
      <path d="M8 12V8h4" strokeDasharray="1.5 1.5" />
    </>
  ),
  rigidGroup: (
    <>
      <path {...f} d="M3 3h8v8H3z" />
      <path d="M9 11v6h8V9h-6" />
    </>
  ),
  ground: <path d="M10 3v7M3.5 10h13M6 13.5h8M8.5 17h3" />,
  group: <path d="M3 5h5l2 2.5h7V16H3z" />,
  steps: (
    <>
      <path d="M6 10h2M12 10h2M2 7h4v6H2zM8 7h4v6H8z" />
      <path {...f} d="M14 7h4v6h-4z" />
    </>
  ),
  part: <path d={`${box}M3 7l7 4 7-4M10 11v7`} />,
  undo: <path d="M7 5L3 9l4 4M3 9h9a4 4 0 010 8H9" />,
  redo: <path d="M13 5l4 4-4 4M17 9H8a4 4 0 000 8h3" />,
  delete: <path d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11" />,
  file: <path d="M5 2h7l4 4v12H5zM12 2v4h4" />,
  folder: <path d="M2.5 16V4.5H8l2 2.5h7.5v9z" />,
  home: (
    <>
      <path d="M1.8 9.8L10 3l8.2 6.8M4.5 8v9h11V8" />
      <path {...f} d="M8.25 17v-5.5h3.5V17z" />
    </>
  ),
  history: <path d="M4 10a6.5 6.5 0 102-4.7L4 7M4 3v4h4M10.5 6.5V10l2.5 2" />,
  save: <path d="M4 4h10l2 2v10H4zM7 4v4h6V4M7 16v-5h6v5" />,
  snap: <path d="M4 3v7a6 6 0 0012 0V3h-4v7a2 2 0 01-4 0V3zM4 6h4M12 6h4" />,
  grid: <path d="M3 3h14v14H3zM3 8h14M3 12.5h14M8 3v14M12.5 3v14" />,
  axes: (
    <>
      <path d="M8 12V3M8 12h9M8 12l-5 5" />
      <circle {...f} cx="8" cy="12" r="2" />
    </>
  ),
  shown: (
    <>
      <path d="M2 10c2-3.5 4.7-5.2 8-5.2s6 1.7 8 5.2c-2 3.5-4.7 5.2-8 5.2S4 13.5 2 10z" />
      <circle {...f} cx="10" cy="10" r="2.5" />
    </>
  ),
  hidden: (
    <>
      <path d="M2 10c2-3.5 4.7-5.2 8-5.2s6 1.7 8 5.2c-2 3.5-4.7 5.2-8 5.2S4 13.5 2 10z" />
      <path d="M4 16.5l12-13" />
    </>
  ),
  xray: (
    <>
      <path d="M3 3h10v10H3z" strokeDasharray="2 2" />
      <path d="M7 7h10v10H7z" />
    </>
  ),
  section: (
    <>
      <path d="M3 7l7-4 7 4v7l-7 4-7-4z" strokeDasharray="2 2" />
      <path {...f} d="M3 7l7 4v7l-7-4z" />
      <path d="M10 11l7-4" />
    </>
  ),
  fit: (
    <>
      <path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" />
      <path {...f} d="M7 7h6v6H7z" />
    </>
  ),
  wireframe: (
    <path d="M3 7h10v10H3zM7 3h10v10H7zM3 7l4-4M13 7l4-4M13 17l4-4M3 17l4-4" strokeWidth="1.2" />
  ),
  shaded: cube,
  edges: (
    <>
      {cube}
      <path className="stroke-text" d={`${box}M3 7l7 4 7-4M10 11v7`} strokeWidth="1.2" />
    </>
  ),
  materials: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path {...f} d="M10 3a7 7 0 010 14c-4-4-4-10 0-14z" />
    </>
  ),
  light: (
    <>
      <circle {...f} cx="10" cy="10" r="3.4" />
      <path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.5 4.5l1.3 1.3M14.2 14.2l1.3 1.3M15.5 4.5l-1.3 1.3M5.8 14.2l-1.3 1.3" />
    </>
  ),
  // A saved camera is one for films, and the one for photos takes a snapshot.
  camera: (
    <>
      <path d="M2.5 6h10v8.5h-10z" />
      <path {...f} d="M12.5 9l5-2.5V14l-5-2.5z" />
    </>
  ),
  snapshot: (
    <>
      <path d="M2.5 6.5h3L7 4h6l1.5 2.5h3V16h-15z" />
      <circle {...f} cx="10" cy="11" r="3" />
    </>
  ),
  orthographic: <path d="M4 7h9v9H4zM4 7l4-3h9v9l-4 3M13 7l4-3" />,
  perspective: <path d="M3 5h10v11H3zM3 5l8-1h6v7l-4 5M13 5l4-1" />,
  line: (
    <>
      <path d="M4 16L16 4" />
      <circle {...f} cx="4" cy="16" r="1.8" />
      <circle {...f} cx="16" cy="4" r="1.8" />
    </>
  ),
  construction: <path d="M3 17L17 3" strokeDasharray="3 2.5" />,
  // How lines go through a point.
  automatic: (
    <>
      <path d="M3 16C4 8 6 5 10 5s6 3 7 11" />
      <circle {...f} cx="10" cy="5" r="2" />
    </>
  ),
  symmetric: (
    <>
      <path d="M4 17c0-6 2-10 6-10s6 4 6 10M3 7h14" />
      <circle {...f} cx="10" cy="7" r="2" />
      <path d="M3 5.5v3M17 5.5v3" />
    </>
  ),
  smooth: (
    <>
      <path d="M4 17c0-6 2-10 6-10s6 4 6 10M7 7h10" />
      <circle {...f} cx="10" cy="7" r="2" />
      <path d="M6 5.5v3M17 5.5v3" />
    </>
  ),
  free: (
    <>
      <path d="M3 16c1-5 3-7 7-7 3 0 5 3 6 7M10 9L4 5M10 9l5-6" />
      <circle {...f} cx="10" cy="9" r="2" />
    </>
  ),
  corner: (
    <>
      <path d="M4 16V4h12" />
      <circle {...f} cx="4" cy="4" r="2" />
    </>
  ),
  play: <path {...f} d="M6 4l10 6-10 6z" />,
  stop: <path {...f} d="M5 5h10v10H5z" />,
  previous: <path d="M15 4l-8 6 8 6zM5 4v12" />,
  next: <path d="M5 4l8 6-8 6zM15 4v12" />,
  // Plain ones, for the window itself.
  search: (
    <>
      <circle cx="9" cy="9" r="5.5" />
      <path d="M13 13l4 4" />
    </>
  ),
  layout: <path d="M3 4h14v12H3zM7.5 4v12M7.5 12H17" />,
  settings: (
    <>
      <path d="M3 6h14M3 14h14" />
      <circle {...f} cx="7" cy="6" r="2.2" />
      <circle {...f} cx="13" cy="14" r="2.2" />
    </>
  ),
  check: <path d="M4 10.5l4 4 8-9" />,
  close: <path d="M5 5l10 10M15 5L5 15" />,
  plus: <path d="M10 4v12M4 10h12" />,
  minus: <path d="M4 10h12" />,
  more: <path d="M5 10h.01M10 10h.01M15 10h.01" strokeWidth="2.5" />,
  grip: (
    <path
      d="M7.5 5h.01M12.5 5h.01M7.5 10h.01M12.5 10h.01M7.5 15h.01M12.5 15h.01"
      strokeWidth="2.5"
    />
  ),
  rename: <path d="M4 16l1-4 8-8 3 3-8 8zM11 6l3 3" />,
  describe: <path d="M3.5 5h13M3.5 10h13M3.5 15h8" />,
  copy: <path d="M7 7h9v9H7zM13 7V4H4v9h3" />,
  paste: <path d="M7 5H4.5v12h11V5H13M7 3.5h6v3H7zM7.5 10h5M7.5 13h5" />,
  aside: <path d="M8 6l4 4-4 4" />,
  down: <path d="M6 8l4 4 4-4" />,
  back: <path d="M16 10H4M9 5l-5 5 5 5" />,
  up: <path d="M6 12l4-4 4 4" />,
  left: <path d="M10 6l-4 4 4 4M15 6l-4 4 4 4" />,
  right: <path d="M10 6l4 4-4 4M5 6l4 4-4 4" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof drawings;

/** A large one is for a picture that stands above its text, and its lines are as thin as those of the others. */
export function Icon({ name, isLarge }: { name: IconName; isLarge?: boolean }) {
  return (
    <svg
      className={cn(
        "pointer-events-none shrink-0 fill-none stroke-current",
        isLarge ? "size-icon-large stroke-[1.15]" : "size-icon stroke-[1.5]",
      )}
      viewBox="0 0 20 20"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {drawings[name]}
    </svg>
  );
}
