"""Finds what someone most likely meant by a name that isn't there."""

import difflib
from collections.abc import Collection, Iterable

MOST = 12  # to list. More than that is no help.


def closest(word: str, there: Iterable[str]) -> str | None:
    """The one name that is nearly this one, if there is one."""
    names = list(dict.fromkeys(there))
    plain = {name: _plain(name) for name in names}
    same = [name for name in names if plain[name] == _plain(word)]
    if len(same) == 1:
        return same[0]
    # A whole piece of a path, such as `bore` for `variables/bore/value`.
    inside = [name for name in names if word and word in name.split("/")]
    if len(inside) == 1:
        return inside[0]
    near = difflib.get_close_matches(_plain(word), plain.values(), 2, 0.75)
    if not near:
        return None
    return next(name for name in names if plain[name] == near[0])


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
    listed = list(dict.fromkeys(there))
    more = len(listed) - MOST
    names = ", ".join(listed[:MOST]) + (f" and {more} more" if more > 0 else "")
    return f"There is: {names or 'none'}."
