"""Changes the bracket of `bracket.py`, which someone may have open in the app.

There is one file, and both of you work in it. Whatever they did meanwhile stays. Run it
with the file: `uv run --project engine python examples/scripts/change_a_file.py
my/folder/bracket.ecad.json`
"""

import sys
import warnings
from pathlib import Path

import everydaycad as ecad

path = Path(sys.argv[1] if len(sys.argv) > 1 else "bracket.ecad.json")

# What happened since your last save, and what they wrote down for you.
for change in ecad.changes_in(path, by="Agent"):
    print("They changed:", change)
model = ecad.open(path, by="Agent")
for note in model.notes.values():
    if not note.done:
        print(f"Open note on {note.part.name}: {note.text}")

# Go by names, not by position: they may have added or moved things.
bracket = model.parts["Bracket"]
before = bracket.volume

# Stronger: thicker, and with a rib in the corner. The rest follows the variable.
model.set_variable("thickness", 5)
plate = model.extrudes["Bracket"]
rib = bracket.add_sketch("Rib outline", on="XZ")
points = [("thickness", "thickness"), ("depth / 2", "thickness")]
points.append(("thickness", "height / 3"))
corners = [rib.point(at) for at in points]
lines = rib.path(corners, closed=True).shapes
rib.set_point_type(corners[1], "free")  # So its sloping side becomes a curve.
step = bracket.extrude(rib, 2, back=2, name="Rib")
assert not model.problems, model.problems
print(f"{bracket.volume / before - 1:.0%} more steel, with {len(lines)} sides of a rib")

for note in bracket.notes.values():
    if "20 kg" in note.text:
        note.text += " It has a rib now."
        note.done = True

# Saving puts both together, and warns about what came in. If both of you changed the
# same thing, nothing is saved, and you choose. Here the person wins.
with warnings.catch_warnings(record=True) as came_in:
    warnings.simplefilter("always")
    try:
        model.save(by="Agent", note="Thicker, with a rib")
    except ecad.ConflictError as clash:
        for conflict in clash.conflicts:
            print("Both changed", conflict.key)
        theirs = {conflict.key: "theirs" for conflict in clash.conflicts}
        model.save(by="Agent", note="Thicker, with a rib", choose=theirs)
for warning in came_in:
    print(warning.message)

# Both changes are in the model now, so check it once more before you stop.
print("Thickness:", model.variables["thickness"], "Problems:", len(model.problems))
newest = ecad.history(path)[0]
print("Newest version:", newest.note, "by", " and ".join(newest.by))
