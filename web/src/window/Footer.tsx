import { useWindow } from "@/state/window";
import { gridStep } from "@/view/orbit";
import { useView } from "@/view/view";

/** Along the bottom of the view: what just happened on the left, and measurements on the right. */
export function Footer() {
  const message = useWindow((state) => state.hovered || state.notice);
  const showGrid = useWindow((state) => state.showGrid);
  const step = useView((view) => gridStep(view.pose.distance));
  return (
    <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 flex flex-wrap-reverse items-end justify-between gap-2">
      {/* Always here, because screen readers only notice changes to something that already was. */}
      <output>
        {message && (
          <span className="block rounded-control bg-bar/90 px-2.5 py-1.5">{message}</span>
        )}
      </output>
      <p
        aria-label="Measurements"
        className="ml-auto flex gap-3 rounded-control bg-bar/90 px-2.5 py-1.5 text-muted tabular-nums"
      >
        <span>Nothing selected</span>
        {showGrid && <span>Grid {step} mm</span>}
      </p>
    </div>
  );
}
