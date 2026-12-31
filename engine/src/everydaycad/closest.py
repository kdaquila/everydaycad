"""Finds what someone most likely meant by a name that isn't there."""

import difflib
import re
from collections.abc import Collection, Iterable

from everydaycad.materials import OLD_NAMES

MOST = 12  # to list. More than that is no help.


def closest(word: str, there: Iterable[str]) -> str | None:
    """The one name that is nearly this one, if there is one."""
    names = list(dict.fromkeys(there))
    if (now := OLD_NAMES.get(_plain(word))) in names:
        return now
    plain = {name: _plain(name) for name in names}
    same = [name for name in names if plain[name] == _plain(word)]
    if len(same) == 1:
        return same[0]
    # A whole piece of a path, such as `bore` for `variables/bore/value`.
    inside = [name for name in names if word and word in name.split("/")]
    if len(inside) == 1:
        return inside[0]
    # Another number is another thing, so `l7` never means `l1`.
    others = [it for it in plain.values() if _letters(it) != _letters(_plain(word))]
    near = difflib.get_close_matches(_plain(word), others, 1, 0.75)
    return next((name for name in names if near and plain[name] == near[0]), None)


def _letters(word: str) -> str:
    return re.sub(r"\d+", "#", word)


def _same_start(a: str, b: str) -> int:
    pairs = zip(a, b, strict=False)
    return next((i for i, (x, y) in enumerate(pairs) if x != y), min(len(a), len(b)))


def is_typo(new: str, old: str) -> bool:
    """Whether a new name is most likely an old one with a slip in it. This has to be
    sure, as `rail` and `rails` can both be meant."""
    if re.sub(r"\d", "", new) == re.sub(r"\d", "", old):
        return False  # `hole2` after `hole1`, or after `hole`
    if _plain(new) == _plain(old):
        return True
    pieces = [new.split("_"), old.split("_")]
    if len(pieces[0]) != len(pieces[1]):
        return False
    # `side_a` and `side_b` differ in a whole piece.
    other = [(a, b) for a, b in zip(*pieces, strict=True) if a != b]
    if len(other) != 1:
        return False
    new, old = other[0]
    if min(len(new), len(old)) < 4 or new[0] != old[0]:
        return False
    if f"{new}s" == old or new == f"{old}s":
        return False
    start = _same_start(new, old)
    end = _same_start(new[start:][::-1], old[start:][::-1])
    a, b = new[start : len(new) - end], old[start : len(old) - end]
    if len(a) == len(b) == 1:
        return len(new) >= 6 and end > 0
    if len(a) == 1 and not b and not end:
        return False  # one more letter at the end is likely meant
    return {len(a), len(b)} == {0, 1} or (len(a) == 2 and a == b[::-1])


def _plain(word: str) -> str:
    return word.casefold().replace("_", "").replace("-", "").replace(" ", "")


def quoted(words: Iterable[str], last: str = "or") -> str:
    """`"a", "b" or "c"`."""
    texts = [f'"{word}"' for word in words]
    if len(texts) < 2:
        return "".join(texts)
    return f"{', '.join(texts[:-1])} {last} {texts[-1]}"


def instead(word: str, there: Collection[str]) -> str:
    """What to say after "There is no ...": what was meant, or what there is."""
    if near := closest(word, there):
        return f'Did you mean "{near}"?'
    return listing(there)


def listing(there: Collection[str]) -> str:
    listed = list(dict.fromkeys(there))
    more = len(listed) - MOST
    names = ", ".join(listed[:MOST]) + (f" and {more} more" if more > 0 else "")
    return f"There is: {names or 'none'}."
