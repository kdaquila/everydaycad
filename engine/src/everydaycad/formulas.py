"""Works out formulas such as `width / 2 + 3 mm`, without ever running them as code.

Every value carries its units as powers of length and angle, so that a length plus an
angle is caught and explained. The rules are those of `docs/mockup/expr.js`.
"""

import math
import re
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass, replace

from everydaycad.format import UNITS, no_variable
from everydaycad.format_types import Size, Variable


class FormulaError(ValueError):
    """A formula that can't be worked out, with the reason in plain words."""


@dataclass(frozen=True)
class Quantity:
    """A number in mm and degrees, with its units: length 2 is an area."""

    value: float
    length: float = 0
    angle: float = 0

    @property
    def plain(self) -> bool:
        return not self.length and not self.angle

    def __str__(self) -> str:
        names: dict[tuple[float, float], str] = {
            (0, 0): "a plain number",
            (1, 0): "a length",
            (2, 0): "an area",
            (3, 0): "a volume",
            (0, 1): "an angle",
        }
        return names.get((self.length, self.angle), "a mix of units")


UNIT = {
    "mm": Quantity(1, length=1),
    "cm": Quantity(10, length=1),
    "m": Quantity(1000, length=1),
    "in": Quantity(25.4, length=1),
    "deg": Quantity(1, angle=1),
}
assert set(UNIT) == UNITS

TOKEN = re.compile(
    r"\s*(?:(?P<number>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)"
    rf"(?:\s*(?P<unit>{'|'.join(UNIT)})\b)?|(?P<name>[A-Za-z_]\w*)|(?P<sign>\S))"
)


class Formulas:
    """Works out sizes, using one file's variables."""

    def __init__(self, variables: Iterable[Variable] = ()) -> None:
        variables = list(variables)
        self._variables = {variable.name: variable.value for variable in variables}
        self._times = Counter(variable.name for variable in variables)
        self._known: dict[str, Quantity] = {}

    def length(self, size: Size) -> float:
        """A size in mm. A plain number counts as mm."""
        result = self.quantity(size)
        if not result.plain and (result.length, result.angle) != (1, 0):
            raise FormulaError(f"This needs a length, but the result is {result}.")
        return result.value

    def angle(self, size: Size) -> float:
        """A size in degrees. A plain number counts as degrees."""
        result = self.quantity(size)
        if not result.plain and (result.length, result.angle) != (0, 1):
            raise FormulaError(f"This needs an angle, but the result is {result}.")
        return result.value

    def number(self, size: Size) -> float:
        """A plain number, such as a percentage or a ratio."""
        result = self.quantity(size)
        if not result.plain:
            message = f"This needs a plain number, but the result is {result}."
            raise FormulaError(message)
        return result.value

    def quantity(self, size: Size) -> Quantity:
        if isinstance(size, str):
            try:
                result = _Parser(size, self._variable).result()
            except RecursionError as error:
                raise FormulaError("This formula is nested too deeply.") from error
            except FormulaError:
                raise
            except (
                ArithmeticError,
                ValueError,
            ) as error:  # such as the sine of infinity
                raise FormulaError("That doesn't work out to a number.") from error
        elif isinstance(size, int | float):
            result = Quantity(size)
        else:
            message = "This has to be a number, or a formula in text"
            if hasattr(size, "__float__"):
                message += f", not {type(size).__name__}. Write float(...) around it"
            raise FormulaError(f"{message}.")
        if not math.isfinite(result.value):
            raise FormulaError("That doesn't work out to a number.")
        return result

    def values(self, names: Iterable[str]) -> tuple[tuple[str, str], ...]:
        """What each of these that is a variable comes to, or why it doesn't."""

        def value(name: str) -> str:
            try:
                return repr(self._variable(name))
            except FormulaError as error:
                return str(error)

        return tuple((it, value(it)) for it in names if it in self._variables)

    def _variable(self, name: str) -> Quantity:
        """Works out what a variable needs before the variable itself.

        Going one at a time keeps long chains quick, and clear of Python's limit on how
        deep calls can go.
        """
        path: list[str] = [] if name in self._known else [name]
        while path:
            size = self._size(path[-1])
            needs = (
                token["name"]
                for token in TOKEN.finditer(size if isinstance(size, str) else "")
                if token["name"] in self._variables and token["name"] not in self._known
            )
            need = next(needs, None)
            if need is None:
                self._known[path[-1]] = self.quantity(size)
                path.pop()
            elif need in path:
                loop = [*path[path.index(need) :], need]
                message = f"Going in circles: {' needs '.join(loop)}."
                raise FormulaError(f"{message} Give one of them a number.")
            else:
                path.append(need)
        return self._known[name]

    def _size(self, name: str) -> Size:
        if name not in self._variables:
            raise FormulaError(no_variable(name, self._variables))
        if self._times[name] > 1:
            raise FormulaError(f'Two variables are called "{name}". Rename one.')
        return self._variables[name]


def _same_units(a: Quantity, b: Quantity, verb: str) -> tuple[Quantity, Quantity]:
    """A plain number takes on the units of whatever it meets."""
    if a.plain:
        return replace(b, value=a.value), b
    if b.plain:
        return a, replace(a, value=b.value)
    if (a.length, a.angle) != (b.length, b.angle):
        raise FormulaError(f"You can't {verb} {a} and {b}.")
    return a, b


def _sqrt(a: Quantity) -> Quantity:
    if a.value < 0:
        raise FormulaError("You can't take the square root of a negative number.")
    return Quantity(math.sqrt(a.value), a.length / 2, a.angle / 2)


def _keeping_units(change: Callable[[float], float]) -> Callable[[Quantity], Quantity]:
    return lambda a: replace(a, value=change(a.value))


def _of_angle(work_out: Callable[[float], float]) -> Callable[[Quantity], Quantity]:
    def result(a: Quantity) -> Quantity:
        if not a.plain and (a.length, a.angle) != (0, 1):
            raise FormulaError(f"This needs an angle, but got {a}.")
        return Quantity(work_out(math.radians(a.value)))

    return result


ONE_VALUE = {
    "sqrt": _sqrt,
    "abs": _keeping_units(abs),
    "round": _keeping_units(lambda value: math.floor(value + 0.5)),
    "floor": _keeping_units(math.floor),
    "ceil": _keeping_units(math.ceil),
    "sin": _of_angle(math.sin),
    "cos": _of_angle(math.cos),
    "tan": _of_angle(math.tan),
}


class _Parser:
    """Reads a formula from left to right. Each method handles one level of it."""

    def __init__(self, text: str, variable: Callable[[str], Quantity]) -> None:
        self._tokens = list(TOKEN.finditer(text))
        self._next = 0
        self._variable = variable

    def result(self) -> Quantity:
        if not self._tokens:
            raise FormulaError("Type a number or a formula.")
        result = self._sum()
        if self._next < len(self._tokens):
            token = self._tokens[self._next]
            if token["sign"]:
                raise FormulaError(f'Didn\'t expect "{token["sign"]}" here.')
            raise FormulaError(f'Put a sign like + or * before "{token[0].strip()}".')
        return result

    def _take(self, signs: str) -> str:
        """The next sign, if it is one of these."""
        if self._next < len(self._tokens):
            sign = self._tokens[self._next]["sign"]
            if sign and sign in signs:
                self._next += 1
                return sign
        return ""

    def _sum(self) -> Quantity:
        total = self._product()
        while sign := self._take("+-"):
            verb = "add" if sign == "+" else "subtract"
            total, other = _same_units(total, self._product(), verb)
            change = other.value if sign == "+" else -other.value
            total = replace(total, value=total.value + change)
        return total

    def _product(self) -> Quantity:
        a = self._signed()
        while sign := self._take("*/"):
            b = self._signed()
            if sign == "*":
                a = Quantity(a.value * b.value, a.length + b.length, a.angle + b.angle)
            elif b.value:
                a = Quantity(a.value / b.value, a.length - b.length, a.angle - b.angle)
            else:
                raise FormulaError("You can't divide by zero.")
        return a

    def _signed(self) -> Quantity:
        sign = self._take("+-")
        if not sign:
            return self._power()
        a = self._signed()
        return replace(a, value=-a.value) if sign == "-" else a

    def _power(self) -> Quantity:
        a = self._atom()
        if not self._take("^"):
            return a
        power = self._signed()
        if not power.plain:
            raise FormulaError("A power has to be a plain number.")
        if a.value < 0 and not power.value.is_integer():
            raise FormulaError("That doesn't work out to a number.")
        by = power.value
        return Quantity(float(a.value) ** by, a.length * by, a.angle * by)

    def _atom(self) -> Quantity:
        if self._next == len(self._tokens):
            raise FormulaError("The formula stops too early.")
        token = self._tokens[self._next]
        self._next += 1
        if token["number"]:
            number = float(token["number"])
            unit = UNIT.get(token["unit"] or "", Quantity(1))
            return replace(unit, value=number * unit.value)
        if token["name"] == "pi":
            return Quantity(math.pi)
        if token["name"] in ONE_VALUE or token["name"] in {"min", "max"}:
            return self._function(token["name"])
        if token["name"]:
            return self._variable(token["name"])
        if token["sign"] == "(":
            inside = self._sum()
            self._close()
            return inside
        raise FormulaError(f'Didn\'t expect "{token["sign"]}" here.')

    def _function(self, name: str) -> Quantity:
        if not self._take("("):
            raise FormulaError(f"{name} needs brackets, like {name}(9).")
        values = [self._sum()]
        while self._take(","):
            values.append(self._sum())
        self._close()
        if name in ONE_VALUE:
            if len(values) > 1:
                raise FormulaError(f"{name} takes one value.")
            return ONE_VALUE[name](values[0])
        best = values[0]
        for value in values[1:]:
            best, value = _same_units(best, value, "compare")
            pick = min if name == "min" else max
            best = replace(best, value=pick(best.value, value.value))
        return best

    def _close(self) -> None:
        if not self._take(")"):
            raise FormulaError("A closing bracket is missing.")
