import { useEffect, useMemo } from "react";
import { BufferAttribute, BufferGeometry } from "three";

import { usePreview } from "@/model/preview";
import { useSelection } from "@/model/selection";
import type { Solid } from "@/server/shapes";
import { useServer } from "@/server/store";
import { Around } from "@/view/Around";
import { themeColor } from "@/view/themeColor";

import { crestsOf } from "./crests";
import { faceCalled, solidOf, useLook } from "./look";
import { useThread } from "./state";

function Crests({ solid, step }: { solid: Solid; step: string }) {
  const lines = useMemo(
    () =>
      new BufferGeometry().setAttribute("position", new BufferAttribute(crestsOf(solid, step), 3)),
    [solid, step],
  );
  useEffect(() => () => lines.dispose(), [lines]);
  return (
    <lineSegments geometry={lines}>
      <lineBasicMaterial color={themeColor("selected")} />
    </lineSegments>
  );
}

function around(name: string, part: string | undefined, color: "selected" | "hovered") {
  const [solid, face] = [solidOf(part), faceCalled(name, part)];
  return solid && face && <Around {...{ solid, face, color }} />;
}

/** The face that was picked, and how the thread winds, so that it shows in every way of looking. */
export function ThreadView() {
  const draft = useThread((state) => state.draft);
  const hovered = useSelection((state) => state.hovered);
  const preview = usePreview((state) => state.preview);
  // Where they are changes with these.
  useLook((state) => state.base);
  useServer((state) => state.solids);
  if (!draft) return null;
  const made = preview?.step ? preview.solids.parts.find(({ id }) => id === draft.part) : undefined;
  return (
    <>
      {draft.face && around(draft.face, draft.part, "selected")}
      {hovered?.kind === "face" && around(hovered.name, hovered.part, "hovered")}
      {made && preview?.step && <Crests solid={made} step={preview.step} />}
    </>
  );
}
