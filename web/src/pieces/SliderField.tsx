import { cn } from "cn";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { NumberInput } from "./NumberInput";
import { Said } from "./Said";

const shownAs = (value: number) => String(Math.round(value * 1000) / 1000);

/**
 * A slider from 0 to 1, with a field for the exact number beside it. Every move is told with
 * `onTry`, and `onDone` says when the slider is let go or the number is typed.
 */
export function SliderField({
  label,
  name = label,
  subject,
  value,
  whyNot,
  onTry,
  onDone,
}: {
  label: string;
  /** What screen readers call it, if the label alone doesn't say. */
  name?: string;
  /** What the number belongs to. A wrong number that was typed for another one goes. */
  subject?: string;
  value: number;
  /** Why it does nothing right now. */
  whyNot?: string;
  onTry: (value: number) => void;
  onDone: () => void;
}) {
  const [typed, setTyped] = useState<string>();
  const [before, setBefore] = useState({ subject, value });
  if (before.subject !== subject || before.value !== value) {
    setBefore({ subject, value });
    setTyped(undefined);
  }
  const isHeld = useRef(false); // By the mouse, a finger or a pen.
  const problemId = useId();
  const isEmpty = !typed?.trim();
  const now = Number(typed);
  const problem = isEmpty || (now >= 0 && now <= 1) ? undefined : "Type a number from 0 to 1.";
  function finish() {
    if (typed === undefined || problem) return;
    setTyped(undefined);
    // Only a number that isn't the one it shows, as that one is rounded.
    if (isEmpty || shownAs(now) === shownAs(value)) return;
    onTry(now);
    onDone();
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Now, as the number can turn on the next field, which Tab is about to look for.
    if (event.key === "Tab") flushSync(finish);
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.stopPropagation();
    if (event.key === "Escape") flushSync(() => setTyped(undefined));
    event.currentTarget.blur();
  }
  return (
    <div title={whyNot}>
      <div className="grid grid-cols-[78px_minmax(0,1fr)_2.75rem] items-center gap-x-2 @max-[13rem]:grid-cols-[minmax(0,1fr)_2.75rem]">
        <span
          aria-hidden
          className={cn("@max-[13rem]:col-span-2", whyNot ? "text-unavailable" : "text-muted")}
        >
          {label}
        </span>
        <input
          type="range"
          aria-label={name}
          className="w-full min-w-0 accent-accent"
          min={0}
          max={1}
          step={0.01}
          value={value}
          disabled={Boolean(whyNot)}
          onChange={({ target }) => {
            setTyped(undefined);
            onTry(Number(target.value));
          }}
          onPointerDown={() => {
            isHeld.current = true;
          }}
          onPointerUp={({ currentTarget }) => {
            isHeld.current = false;
            onDone();
            currentTarget.blur(); // So that the keys are for the view again, as after a click on a button.
          }}
          onPointerCancel={() => {
            isHeld.current = false;
            onDone();
          }}
          onKeyUp={() => {
            if (!isHeld.current) onDone(); // Letting go of Shift doesn't end a drag.
          }}
          onBlur={() => {
            isHeld.current = false;
            onDone();
          }}
        />
        <NumberInput
          inputMode="decimal"
          aria-label={name}
          aria-invalid={Boolean(problem)}
          aria-describedby={problem && problemId}
          className="px-1.5 disabled:text-unavailable"
          disabled={Boolean(whyNot)}
          value={typed ?? shownAs(value)}
          onChange={({ target }) => setTyped(target.value)}
          onBlur={finish}
          onKeyDown={onKeyDown}
        />
      </div>
      {problem && (
        <p id={problemId} className="mt-1 text-small wrap-anywhere text-error-text">
          <Said text={problem} />
        </p>
      )}
    </div>
  );
}
