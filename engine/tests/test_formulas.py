"""Formulas, their units, and what they refuse."""

import subprocess
import sys

import pytest

from everydaycad.format_types import Variable
from everydaycad.formulas import FormulaError, Formulas

VARIABLES = [
    Variable(name="width", value=60),
    Variable(name="half", value="width / 2"),
    Variable(name="tilt", value="30 deg"),
    Variable(name="a", value="b + 1"),
    Variable(name="b", value="a"),
]


@pytest.mark.parametrize(
    ("formula", "expected"),
    [
        (8, 8),
        ("width / 2 + 3", 33),
        ("half * 2", 60),
        ("1 in + 1 cm", 35.4),
        ("2in", 50.8),
        ("1.5e1", 15),
        ("2 + 3 * 4", 14),
        ("(2 + 3) * 4", 20),
        ("-2 ^ 2", -4),
        ("2 ^ 3 ^ 2", 512),
        ("2 ^ -1", 0.5),
        ("10 - 4 - 3", 3),
        ("24 / 4 / 2", 3),
        ("sqrt(3 mm * 3 mm + 4 mm * 4 mm)", 5),
        ("10 * sin(tilt)", 5),
        ("10 * cos(60)", 5),
        ("max(width, 10 mm, 70)", 70),
        ("round(2.5) + floor(-0.5) + ceil(0.1) + abs(-1)", 4),
        ("pi", 3.141592653589793),
    ],
)
def test_works_out(formula: float | str, expected: float):
    assert Formulas(VARIABLES).length(formula) == pytest.approx(expected)


@pytest.mark.parametrize(
    ("formula", "message"),
    [
        ("", "Type a number"),
        ("2 +", "stops too early"),
        ("2 3", 'before "3"'),
        ("2 $ 3", 'expect "\\$"'),
        ("(2", "closing bracket"),
        ("sqrt 9", "needs brackets"),
        ("sqrt(4, 9)", "takes one value"),
        ("depth", 'no variable called "depth"'),
        ("a", "circles: a needs b needs a"),
        ("1 / 0", "divide by zero"),
        ("0 ^ -1", "doesn't work out"),
        ("(-8) ^ 0.5", "doesn't work out"),
        ("9 ^ 9 ^ 9", "doesn't work out"),
        ("1e999", "doesn't work out"),
        ("sqrt(-1)", "negative number"),
        ("3 mm + 2 deg", "add a length and an angle"),
        ("3 mm * 2 mm", "the result is an area"),
        ("30 deg", "the result is an angle"),
        ("sin(3 mm)", "needs an angle, but got a length"),
        ("2 ^ (3 mm)", "plain number"),
        ("(" * 100_000, "nested too deeply"),
        ("__import__('os')", "Didn't expect|no variable"),
        ("width.real", "expect"),
    ],
)
def test_refuses(formula: str, message: str):
    with pytest.raises(FormulaError, match=message):
        Formulas(VARIABLES).length(formula)


def test_a_failed_variable_can_be_asked_for_again():
    formulas = Formulas(VARIABLES)
    for _ in range(2):
        with pytest.raises(FormulaError, match="circles: a needs b needs a"):
            formulas.length("a")


def test_long_chains_of_variables_stay_quick():
    chain = [Variable(name="v0", value=1)]
    chain += [
        Variable(name=f"v{n}", value=f"v{n - 1} + v{n - 1}") for n in range(1, 60)
    ]
    assert Formulas(chain).length("v59") == 2**59


def test_loads_without_the_cad_libraries():
    code = (
        "import sys, everydaycad, everydaycad.formulas;"
        "print({'build123d', 'nanocct', 'planegcs', 'numpy'} & set(sys.modules))"
    )
    result = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, check=True
    )
    assert result.stdout.strip() == "set()"
