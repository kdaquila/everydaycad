import { cn } from "cn";

import { Icon, type IconName } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { Said } from "@/pieces/Said";

import { startRattle, stepRattle, stopRattle, useRattle } from "./rattle";
import { rulesInWords } from "./rules";
import { useSolving } from "./solving";

/* What is still loose in the open sketch, in its panel, and how quickly that is worked out. */

/** Slower than this, in milliseconds, a drag no longer feels like it follows the mouse. */
const SLOW_PULL = 33;
/** Slower than this, a change takes a moment to show. */
const SLOW_LOOK = 300;

const typical = (times: number[]) => times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)];
const inWords = (time: number) => (time < 10 ? time.toFixed(1) : time.toFixed(0));

/** A quiet dot, unless solving is slow enough to notice. */
function Speed() {
  const pulls = useSolving((state) => state.pulls);
  const look = useSolving((state) => state.look);
  const pull = typical(pulls);
  if (look === undefined && pull === undefined) return null;
  const isLookSlow = look !== undefined && look > SLOW_LOOK;
  const isSlow = (pull ?? 0) > SLOW_PULL || isLookSlow;
  const parts = [
    ...(pull === undefined
      ? []
      : [
          `A step of a drag takes ${inWords(pull)} ms, and ${inWords(Math.max(...pulls))} at worst.`,
        ]),
    ...(look === undefined ? [] : [`The last change took ${inWords(look)} ms to work out.`]),
  ];
  return (
    <Tip
      name={isSlow ? "Solving is slow here" : "Solving is quick"}
      help={`${parts.join(" ")}${isSlow ? " Fewer shapes in one sketch help." : ""}`}
      side="bottom"
    >
      <button
        type="button"
        aria-label={isSlow ? "Solving is slow here" : "Solving is quick"}
        className="flex h-control min-w-5 shrink-0 cursor-default items-center justify-end gap-1.5 text-small text-warning"
      >
        {isSlow && `${inWords(Math.max(pull ?? 0, isLookSlow ? look : 0))} ms`}
        <span className={cn("size-1.5 rounded-full", isSlow ? "bg-warning" : "bg-unavailable")} />
      </button>
    </Tip>
  );
}

function RattleButton({
  name,
  icon,
  help,
  whyNot,
  onClick,
}: {
  name: string;
  icon: IconName;
  help?: string;
  whyNot?: string;
  onClick: () => void;
}) {
  return (
    <Tip {...{ name, help, whyNot }} side="bottom">
      <button
        type="button"
        aria-label={name}
        className="flex size-control items-center justify-center rounded-control text-muted hover:bg-raised hover:text-text aria-disabled:text-unavailable"
        onClick={() => {
          if (!whyNot) onClick();
        }}
      >
        <Icon name={icon} />
      </button>
    </Tip>
  );
}

/** How much can still move, and Rattle, which shows it. */
export function SolvingRows() {
  const freedoms = useSolving((state) => state.freedoms);
  const problem = useSolving((state) => state.problem);
  const clashing = useSolving((state) => state.clashing);
  const sketch = useSolving((state) => state.sketch);
  const isEmpty = sketch && !sketch.shapes.length && !sketch.points.length;
  const { freedoms: playing, at } = useRattle();
  const count = freedoms ?? 0;
  const state = problem
    ? "Clashes"
    : playing
      ? `Way ${at + 1} of ${playing.length}`
      : !sketch
        ? "Checking…"
        : isEmpty
          ? "Nothing drawn yet"
          : count
            ? `${count} ${count === 1 ? "way" : "ways"} to move`
            : "Fully held";
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-0.5">
        <output className={cn("min-w-0 flex-1 truncate", problem && "text-error-text")}>
          {state}
        </output>
        <Speed />
        {playing && <RattleButton name="Back" icon="previous" onClick={() => stepRattle(-1)} />}
        <RattleButton
          name={playing ? "Stop" : "Rattle"}
          icon={playing ? "stop" : "play"}
          help={
            playing
              ? "Puts everything back."
              : "Sways each way that it can still move, one after the other. Nothing is saved."
          }
          whyNot={
            problem
              ? "Remove what clashes first."
              : isEmpty
                ? "Draw something first."
                : sketch && !count
                  ? "Nothing can move. Everything is held."
                  : undefined
          }
          onClick={() => {
            if (!stopRattle()) void startRattle();
          }}
        />
        {playing && <RattleButton name="Next" icon="next" onClick={() => stepRattle(1)} />}
      </div>
      {problem && (
        <p className="text-small text-error-text">
          {sketch && clashing.length ? (
            `These can't all be true: ${rulesInWords(sketch, clashing)}. Remove one of them.`
          ) : (
            <Said text={problem} />
          )}
        </p>
      )}
    </div>
  );
}
