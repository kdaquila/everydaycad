import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Camera } from "@/format";
import { EmptyState } from "@/pieces/EmptyState";
import { CheckField, SelectField } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { ListRow } from "@/pieces/ListRow";
import { MenuAction } from "@/pieces/MenuAction";
import { RenameField } from "@/pieces/RenameField";
import { removeCamera, renameCamera, useCurrentDocument } from "@/state/file";

import { copyCamera, goTo, saveCamera, setLens, setShape, switchEdge, updateCamera } from "./mode";
import { SHAPES, shapeName } from "./pose";
import { useActiveCamera, useCameras } from "./state";

const setRenaming = (renaming: string | undefined) => useCameras.setState({ renaming });

function CameraRow({ camera, isActive }: { camera: Camera; isActive: boolean }) {
  const { id, name } = camera;
  const isRenaming = useCameras((state) => state.renaming === id);
  const [isOpen, setOpen] = useState(false);
  if (isRenaming)
    return (
      <RenameField
        name={name}
        onKeep={(typed) => renameCamera(id, typed)}
        onClose={() => setRenaming(undefined)}
      />
    );
  return (
    <ListRow
      icon="camera"
      name={name}
      isSelected={isActive}
      onClick={() => goTo(id)}
      onContextMenu={(event) => {
        event.preventDefault();
        setOpen(true);
      }}
      actions={
        <DropdownMenu open={isOpen} onOpenChange={setOpen}>
          <DropdownMenuTrigger render={<Button size="icon" aria-label={`Options for ${name}`} />}>
            <Icon name="more" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <MenuAction icon="rename" name="Rename" onClick={() => setRenaming(id)} />
            <MenuAction
              icon="camera"
              name="Update from this view"
              onClick={() => updateCamera(camera)}
            />
            <MenuAction icon="copy" name="Duplicate" onClick={() => copyCamera(id)} />
            <MenuAction icon="delete" name="Delete" onClick={() => removeCamera(id)} />
          </DropdownMenuContent>
        </DropdownMenu>
      }
    />
  );
}

/** What can be changed about the camera that someone went to. */
function ActiveCamera({ camera }: { camera: Camera }) {
  const showsEdge = useCameras((state) => state.showsEdge);
  const { shape, lens = "perspective" } = camera;
  // A script can give it any shape.
  const isUsual = SHAPES.some((each) => shapeName(each) === shapeName(shape));
  const shapes = isUsual ? SHAPES : [shape, ...SHAPES];
  return (
    <section
      aria-label={camera.name}
      className="flex flex-col gap-1.5 px-2 @xl:w-80 @max-[13rem]:[&_label.grid]:grid-cols-1 @max-[13rem]:[&_label.grid]:gap-0.5"
    >
      <Button
        variant="link"
        className="justify-start px-0"
        title="Gives this camera the view as it is now"
        onClick={() => updateCamera(camera)}
      >
        Update from this view
      </Button>
      <SelectField
        label="Shape"
        value={shapeName(shape)}
        options={shapes.map((each) => [shapeName(each), shapeName(each)])}
        onChange={(picked) => {
          const next = shapes.find((each) => shapeName(each) === picked);
          if (next) setShape(camera, next);
        }}
      />
      <SelectField
        label="Lens"
        value={lens}
        options={[
          ["perspective", "Perspective"],
          ["orthographic", "Orthographic"],
        ]}
        onChange={(picked) =>
          setLens(camera, picked === "orthographic" ? "orthographic" : "perspective")
        }
      />
      <CheckField label="Edge of the picture" isOn={showsEdge} onChange={switchEdge} />
    </section>
  );
}

/** The views of this document that were saved with a name. */
export function CamerasPanel() {
  const document = useCurrentDocument();
  const active = useActiveCamera();
  if (!document) return null;
  const { cameras = [] } = document;
  return (
    // The settings are beside the list if there is room, as the panel at the bottom is low.
    <div className="flex flex-col gap-1 px-1.5 pb-3 @xl:flex-row @xl:gap-4">
      <div className="flex min-w-0 flex-col gap-1 @xl:flex-1">
        <Button variant="link" className="justify-start px-2" onClick={saveCamera}>
          <Icon name="plus" />
          <span className="truncate">Save this view</span>
        </Button>
        {!cameras.length && (
          <EmptyState title="No cameras yet">
            Save a view to come back to it later, or to make a picture from it.
          </EmptyState>
        )}
        <div>
          {cameras.map((camera) => (
            <CameraRow key={camera.id} camera={camera} isActive={camera.id === active?.id} />
          ))}
        </div>
      </div>
      {active && <ActiveCamera camera={active} />}
    </div>
  );
}
