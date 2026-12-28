"""The real server, minus loading the CAD libraries. The page's tests start this."""

import argparse
import asyncio
import os
from pathlib import Path
from threading import Timer

from everydaycad import server
from everydaycad.server import make_app, serve

server.LOOK_EVERY = 0.05  # or many tests wait for it

parser = argparse.ArgumentParser()
parser.add_argument("folder", type=Path)
parser.add_argument("--port", type=int)
parser.add_argument("--stop-with", type=int)
parser.add_argument("--keep-in", type=Path)
parser.add_argument("--crash-after", type=float, help="seconds")
options = parser.parse_args()
if options.crash_after is not None:
    Timer(options.crash_after, os._exit, args=[3]).start()
app = make_app(options.folder, options.folder, None, options.keep_in)
asyncio.run(serve(app, options.port, options.stop_with))
