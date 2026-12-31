# Trial: what Open CASCADE can round

For [issue 369](https://github.com/kdaquila/everydaycad/issues/369). This is not part of the app, nothing in the app uses it, and it isn't in the tests. What came out is in [Engine findings](../../docs/engine-findings.md#what-can-be-rounded-and-what-cant).

It rounds and bevels random parts just as the app does, through the app's own [blending.py](../../engine/src/everydaycad/blending.py) in a process that may crash. From the main folder:

```
uv run --project engine python experiments/fillets/trials.py single 0 100 single.jsonl
uv run --project engine python experiments/fillets/tables.py single single.jsonl
uv run --project engine python experiments/fillets/shrink.py single.jsonl simple.jsonl
```

That is 100 parts from seed 0, the tables for them, and then the plainest part on which each failure still happens. `tables.py patterns` counts the same file by what the edge is like, `reach` compares the largest size with the room, and `simplest` is for what `shrink.py` wrote. The same seed gives the same part. What is in the file already isn't done again, so it can be stopped and started. It uses two processes at a time, and waits if less than 2 GB of memory is free. 100 parts take one to a few minutes.

| Kind | What it tries |
|---|---|
| `single` | One edge of a mixed part, in eight sizes, from 0.05 to 1.3 of what there is room for. Then the largest that works. If one fails: a bit smaller, a chamfer instead, or together with the edges it runs into |
| `several` | Two to four edges that share a corner or a face, all at once and one after the other in each order |
| `tops` | The upright edges of a part and all those around its top, in five ways, with five sizes for the top |
| `feet` | A block on a plate: two edges of its foot and the upright one between them, in seven ways |
| `rims` | The rim of a round part, where a hole breaks through it |
| `angles` | One edge between two flat faces, at each angle |
| `tips` | One edge up to a tip where 3 to 8 edges meet, and several of them together. The tips are even or uneven |
| `times` | How long it takes to look at a part, to try a size, and to find the largest one. With one process |

| File | What is in it |
|---|---|
| `parts.py` | The random parts: a base, up to three things on it or in it, and the plain ones for one question |
| `looking.py` | What can be told about an edge before trying: how it ends, the angle, and the room there is |
| `asking.py`, `worker.py` | The process that does the work. `worker.py` adds where it went wrong, and how clean the new corners are |
| `trials.py` | The trials |
| `shrink.py`, `tables.py` | The plainest parts that fail, and the tables |

**Room** is the largest ball that touches both faces all along the edge, before it gets to the next edge of one of them, or the fillet reaches an edge that is behind them, such as that of a pocket. For a chamfer it is how far both faces go.

**Poor** is a result that passes all of the app's checks, but has one of these at a new corner:

- A sliver: a new edge shorter than a tenth of the size.
- A step: a short new piece in the border of an old face, less than half the size long, that turns off by 8 to 60 degrees and ends more than a fiftieth of the size off the line.

What is left of an old edge doesn't count, however short.
