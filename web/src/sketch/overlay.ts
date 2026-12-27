import { useSketch } from "./state";

function onWheel(event: WheelEvent) {
  event.preventDefault();
  useSketch.getState().element?.dispatchEvent(new WheelEvent(event.type, event));
}

/** The wheel zooms the view over an icon or label too. Without its own listener, Ctrl would zoom the page. */
export function passWheel(icons: HTMLElement | null) {
  icons?.addEventListener("wheel", onWheel, { passive: false });
  return () => icons?.removeEventListener("wheel", onWheel);
}
