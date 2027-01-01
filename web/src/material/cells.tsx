import { cn } from "cn";
import { useEffect, useRef } from "react";

import type { EcadFile, OwnMaterial } from "@/format";
import { renameMaterial } from "@/state/file";
import { colorMaterial, lookOf, shadeMaterial } from "@/state/materials";

import { useMaterials } from "./state";
import { keepTried, stopTrying, tryOut, useTrying } from "./trying";

/* What can be changed in the row of a material that someone made. */

/** Keeps the name when you leave it. An empty one goes back to what it was, and so does Esc. */
export function NameCell({ own, tabIndex }: { own: OwnMaterial; tabIndex: number }) {
  const { id, name } = own;
  const field = useRef<HTMLInputElement>(null);
  const isNaming = useMaterials((state) => state.naming === id);
  useEffect(() => {
    if (!isNaming) return undefined;
    // What asked for this, such as a menu, closes first and gives up the keyboard.
    const soon = setTimeout(() => {
      useMaterials.setState({ naming: undefined });
      field.current?.scrollIntoView({ block: "nearest" });
      field.current?.focus();
      field.current?.select();
    });
    return () => clearTimeout(soon);
  }, [isNaming]);
  const keep = () => {
    const typed = field.current?.value.trim();
    if (typed && typed !== name) renameMaterial(id, typed);
    else if (field.current) field.current.value = name;
  };
  return (
    <input
      key={name}
      ref={field}
      aria-label={`Name of ${name}`}
      title={name}
      autoComplete="off"
      tabIndex={tabIndex}
      className="h-control w-full min-w-0 truncate rounded-control px-1.5 hover:bg-well focus:bg-input"
      defaultValue={name}
      onBlur={keep}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.stopPropagation();
        event.preventDefault();
        if (event.key === "Escape") event.currentTarget.value = name;
        // The row goes on with the keyboard.
        event.currentTarget.closest("tr")?.focus();
      }}
    />
  );
}

/** One of the two colors. What is being picked shows at once, and is saved when that is done. */
export function ColorCell({
  file,
  own,
  kind,
  tabIndex,
  className,
}: {
  file: EcadFile;
  own: OwnMaterial;
  kind: "Simple" | "Realistic";
  tabIndex: number;
  className?: string;
}) {
  const { id, name } = own;
  const input = useRef<HTMLInputElement>(null);
  const isSimple = kind === "Simple";
  const { shaded, color } = lookOf(file, id);
  const saved = isSimple ? shaded : color;
  const tried = useTrying(({ material, look }) =>
    material === id ? (isSimple ? look?.shaded : look?.color) : undefined,
  );
  // React calls every move of the mouse in the color window a change. This is when it closes.
  useEffect(() => {
    const field = input.current;
    const keep = () => {
      keepTried();
      field?.blur();
    };
    field?.addEventListener("change", keep);
    return () => {
      field?.removeEventListener("change", keep);
      if (useTrying.getState().material === id) stopTrying();
    };
  }, [id]);
  return (
    <input
      ref={input}
      type="color"
      aria-label={`${kind} color of ${name}`}
      data-color={kind}
      tabIndex={tabIndex}
      className={cn(
        "h-6 w-12 cursor-pointer rounded-control border border-border bg-input p-0.5",
        className,
      )}
      value={tried ?? saved}
      onChange={({ target }) => {
        // Esc in the color window puts back what was there.
        if (target.value === saved) stopTrying();
        else
          tryOut(file, id, (now) =>
            (isSimple ? shadeMaterial : colorMaterial)(now, id, target.value),
          );
      }}
      onBlur={keepTried} // A click beside the window comes here first.
    />
  );
}
