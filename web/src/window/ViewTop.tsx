import { cn } from "cn";

import { CameraLabel } from "@/cameras/CameraLabel";
import { useActiveCamera } from "@/cameras/state";
import { RenderBar } from "@/render/RenderView";
import { useRender } from "@/render/state";
import { hasTurnedAway } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { useView } from "@/view/view";
import { ViewCube } from "@/view/ViewCube";

import { NoticeBar } from "./NoticeBar";
import { ViewBar } from "./ViewBar";

/** Whether "Back to sketch" shows. It is at the left, and in a narrow view on the second line. */
function useIsBackShown() {
  useSketch((state) => state.open);
  return useView(hasTurnedAway);
}

/**
 * What floats at the top of the 3D view. Nothing in it is over something else: a message is on the
 * first line, in the middle or as near to it as the menus let it. It goes below that line, to the left
 * of the view cube, if a camera has its name there or if the view is too narrow.
 */
export function ViewTop() {
  const isRendering = useRender((state) => state.render !== undefined);
  const hasCamera = useActiveCamera() !== undefined;
  const isBackShown = useIsBackShown();
  return (
    // A message that is unfolded goes over the panel of a tool.
    <div className="pointer-events-none absolute inset-x-2 top-2 @container has-data-unfolded:z-30">
      <div
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_minmax(0,auto)_minmax(max-content,1fr)] gap-x-2",
          // Leaves room for "Back to sketch" on the same line.
          isBackShown &&
            "@2xl:grid-cols-[minmax(150px,1fr)_minmax(0,auto)_minmax(max-content,1fr)]",
        )}
      >
        <div className="col-start-2 row-start-1 min-w-0 *:pointer-events-auto">
          <CameraLabel />
        </div>
        <div className="col-start-3 row-start-1 justify-self-end *:pointer-events-auto">
          <ViewBar />
        </div>
        <div
          className={cn(
            "col-span-full row-start-2 flex min-w-0 justify-center self-start has-data-news:mt-2",
            // Beside the view cube. The bar of a snapshot is wider, so that is below it.
            !isRendering && "@xs:pr-35 @2xl:pl-35",
            isBackShown && "@max-2xl:has-data-news:mt-12",
            !hasCamera &&
              (isBackShown
                ? "@2xl:col-span-1 @2xl:col-start-2 @2xl:row-start-1 @2xl:px-0 @2xl:has-data-news:mt-0"
                : "@md:col-span-1 @md:col-start-2 @md:row-start-1 @md:px-0 @md:has-data-news:mt-0"),
          )}
        >
          <NoticeBar />
        </div>
        <div
          className={cn(
            "col-span-full mt-2 flex flex-col items-end gap-2 *:pointer-events-auto",
            isRendering ? "row-start-3" : "row-start-3 @xs:row-start-2",
          )}
        >
          {isRendering ? <RenderBar /> : <ViewCube />}
        </div>
      </div>
    </div>
  );
}
