import { cn } from "cn";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Tip } from "@/pieces/Tip";
import { ToolGroup } from "@/pieces/ToolButton";

import { switchesOf } from "./choice";
import { AXES, type Axis, COLORS, type Free, isAllFree } from "./freeing";
import { setFree, switchFree } from "./mode";
import type { Draft } from "./state";

/* What the joint holds and what it leaves free, one movement at a time. */

const TEXTS = { x: "text-axis-x", y: "text-axis-y", z: "text-axis-z" } as const;

/** The name of a direction, in the color that its line has in the view. */
const Direction = ({ axis, isOn }: { axis: Axis; isOn?: boolean }) => (
  <span className={cn("font-bold", !isOn && TEXTS[axis])}>{axis}</span>
);

/** One of a few things that exclude each other. */
export function Segment({
  isOn,
  isWide,
  label,
  help,
  onPick,
  children,
}: {
  isOn: boolean;
  /** As wide as the others, whatever is in it. */
  isWide?: boolean;
  label: string;
  help?: string;
  onPick: () => void;
  children: ReactNode;
}) {
  const button = (
    <button
      type="button"
      aria-pressed={isOn}
      aria-label={label}
      className={cn(
        "h-control min-w-0 flex-auto px-0.5 text-small hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent",
        isWide && "flex-1",
      )}
      onClick={onPick}
    >
      {children}
    </button>
  );
  if (!help) return button;
  return (
    <Tip name={label} help={help} side="bottom">
      {button}
    </Tip>
  );
}

const EVERYTHING: Free = { slides: [...AXES], turns: "free" };
const NOTHING: Free = { slides: [], turns: undefined };

function Slide({ axis, slides }: { axis: Axis; slides: Axis[] }) {
  const isFree = slides.includes(axis);
  const others = (it: Axis) => (it === axis ? !isFree : slides.includes(it));
  const flip = () => switchFree({ slides: AXES.filter(others) });
  const along = `Slide along ${axis}, the ${COLORS[axis]} line`;
  return (
    <div className="grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2">
      <span className="text-muted">
        Slide <Direction axis={axis} />
      </span>
      <ToolGroup label={along}>
        <Segment isWide isOn={!isFree} label={`Hold ${axis}`} onPick={() => isFree && flip()}>
          Held
        </Segment>
        <Segment isWide isOn={isFree} label={`Free ${axis}`} onPick={() => isFree || flip()}>
          Free
        </Segment>
      </ToolGroup>
    </div>
  );
}

export function Switches({ draft }: { draft: Draft }) {
  const free = switchesOf(draft);
  if (!free) return null;
  const { slides, turns } = free;
  return (
    <fieldset aria-label="What is held and what is free" className="flex min-w-0 flex-col gap-1.5">
      {AXES.map((axis) => (
        <Slide key={axis} axis={axis} slides={slides} />
      ))}
      <div className="grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2">
        <span className="text-muted">Turn</span>
        <ToolGroup label="Turn">
          <Segment
            isOn={!turns}
            label="Hold every turn"
            onPick={() => switchFree({ turns: undefined })}
          >
            Held
          </Segment>
          {AXES.map((axis) => (
            <Segment
              key={axis}
              isOn={turns === axis}
              label={`Turn around ${axis}, the ${COLORS[axis]} line`}
              onPick={() => switchFree({ turns: axis })}
            >
              <Direction axis={axis} isOn={turns === axis} />
            </Segment>
          ))}
          <Segment
            isOn={turns === "free"}
            label="Turn every way"
            onPick={() => switchFree({ turns: "free" })}
          >
            Free
          </Segment>
        </ToolGroup>
      </div>
      <div className="mt-0.5 flex gap-2">
        <Button
          className="min-w-0 flex-1 bg-raised px-0.5 text-text"
          aria-disabled={!slides.length && !turns}
          onClick={() => setFree(NOTHING)}
        >
          <span className="text-small">Hold everything</span>
        </Button>
        <Button
          className="min-w-0 flex-1 bg-raised px-0.5 text-text"
          aria-disabled={isAllFree(free)}
          onClick={() => setFree(EVERYTHING)}
        >
          <span className="text-small">Free everything</span>
        </Button>
      </div>
    </fieldset>
  );
}
