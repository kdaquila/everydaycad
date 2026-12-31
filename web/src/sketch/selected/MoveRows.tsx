import { type FormEvent, useRef, useState } from "react";

import type { Sketch } from "@/format";
import { ApplyButton } from "@/pieces/ApplyButton";
import { NumberInput } from "@/pieces/NumberInput";
import { Tip } from "@/pieces/Tip";
import { followingEdges } from "@/sketch/projecting";
import {
  bendBy,
  canShowTurn,
  movedBy,
  rhoChange,
  shiftBy,
  type Typed,
  useMoving,
} from "@/sketch/moving/state";
import { useEditing } from "@/sketch/tools/editing/editing";
import { say } from "@/state/window";
import { useLengths } from "@/units/now";
import { forFile, whyUnclear } from "@/units/typing";

type Fields = Typed & { rho?: string };
const NOTHING: Fields = { x: "", y: "", turn: "", rho: "" };
const ABOUT_RHO =
  "How far the curve goes towards its corner. Less than 0.5 is part of an ellipse, 0.5 a parabola, and more a hyperbola. A variable or formula works too.";
const row = "grid grid-cols-[58px_minmax(0,1fr)] items-center gap-2 px-1.5";

/** The rho of a conic curve, if it is the only thing here. One that is projected goes by its edge. */
function rhoOfOnly(sketch: Sketch, items: string[]) {
  const [only] = items;
  const conic = items.length === 1 && sketch.shapes.find(({ id }) => id === only);
  const isOwn = conic && conic.kind === "conic" && !followingEdges(sketch).has(conic.id);
  return isOwn ? conic.rho : undefined;
}

const inShort = (value: number) => String(Math.round(value * 100) / 100 + 0);

/** How far these have been dragged or turned, while that goes on. */
function useDragged(sketch: Sketch, items: string[]): Typed | undefined {
  const lengths = useLengths();
  const moving = useEditing((state) => state.moving);
  const turning = useMoving((state) => state.turning);
  const copied = useMoving((state) => state.copied);
  if (turning) return { x: "", y: "", turn: inShort(turning.angle) };
  if (!moving) return undefined;
  const by = copied ?? movedBy(sketch, moving, items);
  // Not all of it goes the same way, such as when only one end of a line is held.
  if (!by) return { x: "", y: "", turn: "" };
  return { x: lengths.shortly(by[0]), y: lengths.shortly(by[1]), turn: "" };
}

/** Exact amounts to move and turn what is selected by. They are used with Apply or Enter. */
export function MoveRows({ sketch, items }: { sketch: Sketch; items: string[] }) {
  const lengths = useLengths();
  const now = useDragged(sketch, items);
  const [typed, setTyped] = useState(NOTHING);
  const shown: Fields = now ?? typed;
  const isTyped = Object.values(typed).some((each) => each.trim());
  const rho = rhoOfOnly(sketch, items);
  const [only] = items;
  const form = useRef<HTMLFormElement>(null);
  const isBusy = useRef(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (isBusy.current) return; // A double click moves it once.
    isBusy.current = true;
    await apply().finally(() => {
      isBusy.current = false;
    });
  }

  async function apply() {
    const clean = {
      x: forFile(typed.x.trim()),
      y: forFile(typed.y.trim()),
      turn: typed.turn.trim(),
    };
    const unclear = whyUnclear(clean.x) ?? whyUnclear(clean.y);
    if (unclear) {
      say(unclear);
      return;
    }
    const bend = typed.rho?.trim();
    const withBend = bend && only ? await rhoChange(only, bend) : undefined;
    if (bend && !withBend) return;
    const isMove = clean.x || clean.y || clean.turn;
    if (!isMove && !withBend) return;
    const isDone =
      isMove || !withBend
        ? await shiftBy(sketch, items, clean, withBend)
        : await bendBy(sketch, withBend);
    if (!isDone) return;
    setTyped(NOTHING);
    // So that Ctrl+Z takes back the change, and not what was typed.
    if (
      document.activeElement instanceof HTMLElement &&
      form.current?.contains(document.activeElement)
    )
      document.activeElement.blur();
  }

  const field = (name: keyof Fields, label: string, placeholder = "0") => (
    <NumberInput
      aria-label={label}
      placeholder={now ? "" : placeholder}
      inputMode="text"
      className="h-7 px-1.5"
      data-turn={name === "turn" || undefined}
      value={shown[name] ?? ""}
      readOnly={now !== undefined}
      onChange={({ target }) => setTyped({ ...typed, [name]: target.value })}
    />
  );
  return (
    <form
      ref={form}
      aria-label="Move by"
      className="flex flex-col gap-2 text-muted"
      onSubmit={(event) => void submit(event)}
    >
      <div className={row}>
        Move by
        <div className="flex gap-2">
          <label className="flex flex-1 items-center gap-1">
            X {field("x", `Move along X, in ${lengths.name}`)}
          </label>
          <label className="flex flex-1 items-center gap-1">
            Y {field("y", `Move along Y, in ${lengths.name}`)}
          </label>
        </div>
      </div>
      {rho !== undefined && (
        <Tip name="Rho" help={ABOUT_RHO} side="right">
          {/* That is no change, but what it is. */}
          <label className={row}>
            Rho
            {field(
              "rho",
              "How far the curve goes towards its corner, from 0.01 to 0.99",
              typeof rho === "number" ? inShort(rho) : rho,
            )}
          </label>
        </Tip>
      )}
      <div className="flex items-center justify-between gap-2 pr-1.5">
        {canShowTurn(sketch, items) && (
          <label className="grid grid-cols-[58px_60px_auto] items-center gap-2 px-1.5">
            Turn {field("turn", "Turn, in degrees")}
            <span className="-ml-1">°</span>
          </label>
        )}
        <span className="ml-auto">
          <ApplyButton
            whyNot={now ? "Let go first." : isTyped ? undefined : "Type how far first."}
          />
        </span>
      </div>
    </form>
  );
}
