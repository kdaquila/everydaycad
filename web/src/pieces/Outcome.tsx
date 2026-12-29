import { Said } from "./Said";

/** What the engine says about a step that is being made: what is wrong with it, and what it breaks. */
export function Outcome({
  problem,
  breaks = [],
}: {
  problem?: string;
  /** Other steps that would no longer work, each with its name and why. */
  breaks?: { name: string; message: string }[];
}) {
  return (
    // Always here, because screen readers only notice changes to something that already was.
    <output className="flex flex-col gap-1.5 text-small wrap-anywhere empty:hidden">
      {problem && (
        <p className="text-error-text">
          <Said text={problem} />
        </p>
      )}
      {breaks.map(({ name, message }) => (
        <p key={name} className="text-warning">
          {name} won't work after this. <Said text={message} />
        </p>
      ))}
    </output>
  );
}
