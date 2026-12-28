# Trial: how to solve joints

For [issue 42](https://github.com/kdaquila/everydaycad/issues/42). This is not part of the app, and nothing in the app uses it. What came out is in [Engine findings](../../docs/engine-findings.md#joints-between-parts).

With [uv](https://docs.astral.sh/uv/), from this folder:

```
uv run measure.py               # everything, which takes several minutes
uv run measure.py drags-own     # one part, up to about a minute
uv run draw.py clips            # makes the moving pictures
```

The parts are `drags-`, and `folds-`, each with `own`, `scipy` or `mujoco` behind it, and `least`, `wrong`, `settings`, `physics`, `saved`, `again` and `server`. uv fetches NumPy, SciPy and MuJoCo into a place of its own, not into the project. Times only mean something when the PC is quiet, so each part ends with how busy it was.

| File | What is in it |
|---|---|
| `solver.py` | Our own solver, with NumPy only |
| `mechanisms.py` | The four-bars, the piano action and the others |
| `ways.py` | Our solver, SciPy and MuJoCo behind the same few functions |
| `checks.py` | Checks that a joint holds, with other formulas than the solver's |
| `measure.py`, `server.py` | The tests, and the server for the last one |
| `draw.py` | The clips |

The piano action has a key, wippen, jack, hammer butt and damper lever, with round numbers instead of a real piano's. Its contacts are Pin-Slot joints and one Motion Link, so it can't show the hammer flying free.
