import { Icon } from "@/pieces/Icon";
import { ToolButton } from "@/pieces/ToolButton";
import { useRender } from "@/render/state";

import { leave } from "./mode";
import { useActiveCamera } from "./state";

/** Says which camera you look through, with the way out. The free view has none. */
export function CameraLabel() {
  const camera = useActiveCamera();
  const isRendering = useRender((state) => state.render !== undefined);
  if (!camera) return null;
  return (
    <fieldset
      aria-label={`Looking through ${camera.name}`}
      className="flex h-control max-w-72 min-w-0 items-center gap-1.5 overflow-hidden rounded-control bg-well pl-2"
    >
      <Icon name="camera" />
      <span className="truncate" title={camera.name}>
        {camera.name}
      </span>
      <ToolButton
        compact
        icon="close"
        name="Leave this camera"
        shortcut="Esc"
        help="The view stays where it is, and can be moved freely."
        whyNot={isRendering ? "Close the snapshot first." : undefined}
        onClick={leave}
      />
    </fieldset>
  );
}
