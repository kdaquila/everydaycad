import { useServer } from "@/server/store";
import { capital, whoMade } from "@/state/who";

/**
 * A soft border around the view while a script has the open file open, and for a while after. It is
 * a hint: the view under it works as always.
 */
export function ScriptAtWork() {
  const script = useServer((state) => state.working[state.name ?? ""]);
  const by = script?.by ?? [];
  const isOver = script?.is_over;
  const verb = isOver ? "was just" : by.length > 1 ? "are" : "is";
  return (
    <div
      className={`pointer-events-none absolute inset-0 ${
        by.length ? `border-2 ${isOver ? "border-link/30" : "border-link/70"}` : ""
      }`}
    >
      {/* Always here, because screen readers only notice changes to something that already was. */}
      <output
        aria-label="Scripts"
        className="absolute top-0 left-0 max-w-full truncate rounded-br-control bg-bar/90 px-2.5 py-1 text-small text-link empty:hidden"
      >
        {by.length > 0 && `${capital(whoMade(by))} ${verb} working on this file`}
      </output>
    </div>
  );
}
