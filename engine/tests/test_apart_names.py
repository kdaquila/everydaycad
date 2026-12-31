"""Names of rounded edges and corners, after a line in them got another id."""

import everydaycad as ecad
from everydaycad import apart, format


def test_what_a_name_is_made_of_stays_from_old_to_new():
    steps = ["s", "a", "f"]
    corner = "a/top & f/corner(a/l10+a/l3+a/top)[near f/side(a/l10+a/top)]"
    shuffled = "a/top & f/corner(a/l3+a/top+a/l10)[near f/side(a/top+a/l10)]"
    assert format.in_order(shuffled, steps) == corner
    inside = "g/side(f/side(a/l4+a/l12)+a/top)"
    assert format.in_order(inside, steps) == "g/side(a/top+f/side(a/l12+a/l4))"
    assert format.in_order("g/side(a/top+a/tip(s2)+a/tip(s10(w1)))", steps) == (
        "g/side(a/tip(s10(w1))+a/tip(s2)+a/top)"
    )
    assert format.in_order("a/l4 & a/l12", steps) == "a/l4 & a/l12"
    # The sides of an axis that one line has. The page does the same, in edits.test.ts.
    sides = "f/corner(a/l3+a/l1(start)+a/l2(start)+a/l1(end))"
    assert format.in_order(sides, steps) == (
        "f/corner(a/l1(end)+a/l1(start)+a/l2(start)+a/l3)"
    )


def test_a_corner_is_found_after_its_line_got_another_id():
    model = ecad.new("Test")
    part = model.add_part("Part")
    sketch = part.add_sketch("S")
    sketch.rectangle(30, 30)
    part.extrude(sketch, 12, name="A")
    part.fillet(["a/p4", "a/l3 & a/top", "a/l4 & a/top"], 3, name="F")
    corner = next(it for it in part.corners if "corner(" in it.name and it.lasting)
    part.add_point("P", corner)
    assert model.problems == []
    file = model.file
    here = ("documents", file.documents[0].id, "steps", "s", "shapes", "l4")
    apart.rename(file, {here: "l10"})
    assert model.problems == []
