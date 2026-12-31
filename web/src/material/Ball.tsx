import { cn } from "cn";

/** A picture of a material. Until there is one, or where the browser can't draw it, only its color. */
export function Ball({
  picture,
  color,
  isSmall,
}: {
  picture: string | undefined;
  /** Without one, it stands for several materials, and is a dashed ring. */
  color: string | undefined;
  isSmall?: boolean;
}) {
  const inside = isSmall ? "m-0.5 size-5" : "m-1 size-12";
  if (!color)
    return <span className={cn("rounded-full border border-dashed border-muted", inside)} />;
  if (picture) return <img src={picture} alt="" className={isSmall ? "size-6" : "size-14"} />;
  return <span className={cn("rounded-full", inside)} style={{ background: color }} />;
}
