import { SizeInput } from "@/pieces/SizeInput";
import { useServer } from "@/server/store";
import { Said } from "@/pieces/Said";
import { useLengths } from "@/units/now";

import { ENDS, waysOf } from "./choice";
import { isLooked } from "./look";
import { change, problemsIn } from "./mode";
import { slidable, slideTo, tidied, trackOf, valuesNow } from "./slide";
import { type Draft, useJoint, type Way } from "./state";

/* The part of the joint's panel about moving: where it stops, and a slider. */

const WORDS = {
  angle: {
    name: "Angle",
    unit: "°",
    limits: "Turns",
    least: "Lowest angle",
    most: "Highest angle",
  },
  distance: {
    name: "Distance",
    unit: "mm",
    limits: "Slides",
    least: "Lowest distance",
    most: "Highest distance",
  },
} as const satisfies Record<Way, Record<string, string>>;

/** From where to where it goes. Both are empty if it doesn't stop. */
function LimitFields({ draft, way }: { draft: Draft; way: Way }) {
  const { limits, unit, least, most } = WORDS[way];
  const lengths = useLengths();
  const [low, high] = ENDS[way];
  const problem = problemsIn(draft)[high];
  const field = (name: typeof low | typeof high, label: string) => (
    <SizeInput
      className="px-1.5"
      aria-label={label}
      aria-invalid={Boolean(problem)}
      placeholder="any"
      isLength={way === "distance"}
      value={draft[name]}
      onType={(typed) => change({ [name]: typed })}
    />
  );
  return (
    <div>
      <div className="grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2 text-muted">
        <span>{limits}</span>
        <span className="flex items-center gap-1.5">
          {field(low, least)}
          to
          {field(high, most)}
          {way === "distance" ? lengths.unit : unit}
        </span>
      </div>
      {problem && (
        <p className="mt-1 ml-21.5 text-small text-error-text">
          <Said text={problem} />
        </p>
      )}
    </div>
  );
}

const shown = (value: number) => String(Math.round(value * 10) / 10 + 0);

function Slider({ draft, way }: { draft: Draft; way: Way }) {
  const look = useJoint((state) => state.look);
  const slid = useJoint((state) => state.slid);
  const lengths = useLengths();
  const { name, unit } = WORDS[way];
  const track = look && trackOf(draft, look, way);
  if (!track) return null;
  const { [way]: value = 0 } = valuesNow({ look, slid });
  const text =
    way === "distance" && lengths.isInches
      ? lengths.full(value)
      : `${shown(value)}${unit === "mm" ? " mm" : unit}`;
  return (
    <div className="grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2">
      <span className="text-muted">
        {name}
        <span className="block text-small text-text tabular-nums">{text}</span>
      </span>
      <input
        type="range"
        aria-label={name}
        aria-valuetext={text}
        className="w-full accent-accent"
        min={track.min}
        max={track.max}
        step={track.step}
        value={value}
        // While something is typed, the engine hasn't looked at this joint yet.
        disabled={!isLooked(look)}
        onChange={({ target }) => slideTo(way, tidied(Number(target.value), track))}
      />
    </div>
  );
}

export function Movement({ draft }: { draft: Draft }) {
  const look = useJoint((state) => state.look);
  useServer((state) => state.solids);
  const ways = waysOf(draft.kind);
  if (!ways.length) return null;
  const { min, max } = look?.turns ?? {};
  const isAllRound = min !== undefined && max !== undefined && max - min >= 360;
  return (
    <fieldset aria-label="How it moves" className="flex flex-col gap-2">
      {ways.map((way) => (
        <LimitFields key={way} draft={draft} way={way} />
      ))}
      {isAllRound && (
        <p className="text-small text-warning">
          That is all the way round, so it doesn't stop anywhere.
        </p>
      )}
      {slidable(draft, look).map((way) => (
        <Slider key={way} draft={draft} way={way} />
      ))}
    </fieldset>
  );
}
