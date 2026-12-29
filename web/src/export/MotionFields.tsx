import { Input } from "@/components/ui/input";
import type { EcadDocument } from "@/format";
import { SelectField, TextField } from "@/pieces/fields";

import { choose } from "./mode";
import { endsOf, keyOf, motionIn, movesIn } from "./motion";
import { useExport } from "./state";

const NONE = "";

/** The motion that goes along in a glTF file, if there is a joint that can make one. */
export function MotionFields({ document }: { document: EcadDocument }) {
  const seconds = useExport((state) => state.seconds);
  const all = movesIn(document);
  if (!all.length) return null;
  const motion = motionIn(document);
  const [least, most] = motion ? endsOf(document, motion.end) : [];
  const field = (name: "from" | "to", label: string, otherwise = "") => (
    <Input
      className="px-1.5"
      aria-label={label}
      placeholder={otherwise}
      value={motion?.[name]}
      onChange={({ target }) => motion && choose({ motion: { ...motion, [name]: target.value } })}
    />
  );
  return (
    <fieldset aria-label="Motion" className="flex flex-col gap-2">
      <SelectField
        label="Motion"
        value={motion ? keyOf(motion.end) : NONE}
        options={[[NONE, "None"], ...all.map(({ end, name }) => [keyOf(end), name] as const)]}
        onChange={(key) => {
          const end = all.find((each) => keyOf(each.end) === key)?.end;
          choose({ motion: end && { end, from: "", to: "" } });
        }}
      />
      {motion && (
        <>
          <div className="grid grid-cols-[78px_minmax(0,1fr)] items-center gap-2 text-muted">
            <span>From</span>
            <span className="flex items-center gap-1.5">
              {field("from", "Where it starts", least?.toString())}
              to
              {field("to", "Where it ends", most?.toString())}
              {motion.end.move === "turn" ? "°" : "mm"}
            </span>
          </div>
          <TextField
            label="Takes"
            unit="seconds"
            value={seconds}
            onChange={(typed) => choose({ seconds: typed })}
          />
        </>
      )}
      <p className="text-small text-muted">
        {motion
          ? "Everything that hangs together with this joint goes along. Blender and Godot play it."
          : "Pick a joint to have it move in Blender and Godot."}
      </p>
    </fieldset>
  );
}
