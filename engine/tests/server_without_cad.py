"""The real server, minus loading the CAD libraries. The page's tests start this."""

import argparse
import asyncio
from pathlib import Path

from everydaycad.server import make_app, serve

parser = argparse.ArgumentParser()
parser.add_argument("folder", type=Path)
parser.add_argument("--port", type=int)
parser.add_argument("--stop-with", type=int)
options = parser.parse_args()
app = make_app(options.folder, options.folder, lambda: None)
asyncio.run(serve(app, options.port, options.stop_with))
