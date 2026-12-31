import { WideDialog } from "@/components/ui/dialog";
import { SelectField } from "@/pieces/fields";
import { useWindow } from "@/state/window";
import { changeSettings, useSettings } from "@/units/settings";

function Units() {
  const { unit, hasFractions } = useSettings();
  return (
    <section aria-labelledby="settings-units" className="flex flex-col gap-2">
      <h3 id="settings-units" className="font-semibold">
        Units
      </h3>
      <SelectField
        label="New files"
        value={unit}
        options={[
          ["mm", "Millimeters"],
          ["in", "Inches"],
        ]}
        onChange={(picked) => changeSettings({ unit: picked === "in" ? "in" : "mm" })}
      />
      <SelectField
        label="Inches as"
        value={hasFractions ? "fractions" : "decimals"}
        options={[
          ["fractions", "Fractions, such as 23/32"],
          ["decimals", "Decimals, such as 0.719"],
        ]}
        onChange={(picked) => changeSettings({ hasFractions: picked === "fractions" })}
      />
      <p className="text-small text-muted">
        A file keeps its own unit. To change the one that is open, use Units in the File menu.
      </p>
    </section>
  );
}

/** What someone can set for themselves, on this computer. Each kind of setting has a section. */
export function SettingsDialog() {
  const isOpen = useWindow((state) => state.showsSettings);
  return (
    <WideDialog
      title="Settings"
      isSmall
      open={isOpen}
      onOpenChange={(showsSettings) => useWindow.setState({ showsSettings })}
    >
      <Units />
    </WideDialog>
  );
}
