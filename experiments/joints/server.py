"""The other end of the last measurement. `measure.py` starts it."""

import sys

from aiohttp import web
from threadpoolctl import threadpool_limits

from measure import FLAT, drags
from solver import Drag


async def talk(request: web.Request) -> web.WebSocketResponse:
    socket = web.WebSocketResponse()
    await socket.prepare(request)
    known = drags()
    drag = None
    async for message in socket:
        data = message.json()
        if "grab" in data:
            maker, part, spot, _ = known[data["grab"]]
            assembly = maker.done()
            drag = Drag(assembly, assembly.start(), part, spot, FLAT)
            await socket.send_json({})
        elif drag:
            pose = drag.pull(data["mouse"])
            await socket.send_json({"at": pose.at.tolist(), "turn": pose.turn.tolist()})
    return socket


async def ready(_: web.Application) -> None:
    print("ready", flush=True)


if __name__ == "__main__":
    app = web.Application()
    app.router.add_get("/", talk)
    app.on_startup.append(ready)
    with threadpool_limits(1):
        web.run_app(app, host="127.0.0.1", port=int(sys.argv[1]), print=None)
