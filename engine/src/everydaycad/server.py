"""The local server: gives the page its files, and tells it when they change on disk.

Start it with `python -m everydaycad.server [folder]`. What it and the page say to each
other is in `schema/messages.schema.json`. To add a message, put it there, run
`npm run generate`, and answer it in `Server._answer`.

It listens on this computer only, turns other websites away, and only touches the
`.ecad.json` files directly inside its folder.
"""

import argparse
import asyncio
import hashlib
import json
import logging
import ntpath
import os
from collections.abc import Callable, Iterable
from contextlib import suppress
from itertools import count
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from aiohttp import WSMsgType, web
from aiohttp.typedefs import Handler
from pydantic import Field, TypeAdapter, ValidationError

from everydaycad import format
from everydaycad.format import FormatError, parse, patiently, to_text, write_text
from everydaycad.message_types import (
    Broken,
    Changed,
    Conflict,
    Engine,
    Failed,
    Files,
    Grab,
    Look,
    Measure,
    Measured,
    Open,
    Opened,
    PageMessage,
    Problem,
    Pull,
    Rattle,
    Removed,
    Save,
    Saved,
    ServerMessage,
    Sway,
)
from everydaycad.sketch_desk import SketchDesk
from everydaycad.worker import (
    Answer,
    Build,
    Built,
    Job,
    Loaded,
    News,
    Question,
    Worker,
)

ENDING = ".ecad.json"
PORT = 4870
LOOK_EVERY = 0.25  # seconds
BIGGEST_MESSAGE = 64 * 1024 * 1024  # bytes, the same as in store.ts
BUILT_PAGE = Path(__file__).parents[3] / "web" / "dist"

# What a file on disk looks like from outside. None means that it isn't there.
type Stamp = tuple[int, ...] | None

READ_MESSAGE: TypeAdapter[PageMessage] = TypeAdapter(
    Annotated[PageMessage, Field(discriminator="kind")]
)
log = logging.getLogger(__name__)


class ChangedMeanwhile(Exception):
    """Something else wrote to the file since the page last saw it."""


class NoSuchFile(Exception):
    pass


class Page:
    """One connected browser page."""

    def __init__(self, socket: web.WebSocketResponse) -> None:
        self.socket = socket
        # Every file the page has opened, with the revision it was last told about.
        self.known: dict[str, str | None] = {}
        # The contents of the file it has open, and whether it was sent their shapes.
        self.showing: Build | None = None
        self.is_drawn = False
        self.sketching = SketchDesk()
        self._outbox = asyncio.Queue[str | bytes]()

    def send(self, message: ServerMessage | bytes) -> None:
        """Messages go out in this order, and a slow page never holds up the others."""
        self._outbox.put_nowait(
            message
            if isinstance(message, bytes)
            else message.model_dump_json(exclude_none=True)
        )

    async def deliver(self) -> None:
        with suppress(ConnectionError):
            while True:
                message = await self._outbox.get()
                if isinstance(message, bytes):
                    await self.socket.send_bytes(message)
                else:
                    await self.socket.send_str(message)


class Server:
    def __init__(self, folder: Path, load_engine: Callable[[], None] | None) -> None:
        self.folder = folder.resolve(strict=True)
        self.pages: set[Page] = set()
        self.engine = Engine(kind="engine", status="loading")
        self._worker = (
            Worker(load_engine, self._hear, self._is_wanted) if load_engine else None
        )
        # The last shapes of each file that a page has open.
        self._shapes: dict[str, Built] = {}
        # Held while files are read, written or compared, so that news and replies
        # are always in the order that things happened.
        self._lock = asyncio.Lock()
        self._stamps: dict[str, Stamp] = {}
        self._compared: dict[str, Stamp] = {}

    async def start(self, _app: web.Application) -> None:
        self._stamps = _look(self.folder)
        self._watching = asyncio.create_task(self._watch())
        if self._worker:
            self._working = asyncio.create_task(self._worker.run())
        else:
            self._hear(Loaded())

    async def stop(self, _app: web.Application) -> None:
        self._watching.cancel()
        if self._worker:
            self._working.cancel()
            await asyncio.wait([self._working])
        for page in list(self.pages):
            await page.socket.close()

    # Building

    def _show(self, page: Page, name: str, revision: str, data: bytes) -> None:
        """Send a page the shapes of what it now has open, once they are built."""
        page.showing = Build(name, revision, data)
        built = self._shapes.get(name)
        page.is_drawn = built is not None and built.revision == revision
        if built and page.is_drawn:
            page.send(built.message)
        elif self._worker:
            self._worker.give(page.showing)
        if self._worker:  # What it showed before may be under way.
            self._worker.look_again()

    def _is_wanted(self, job: Job) -> bool:
        if isinstance(job, Build):
            return any(page.showing == job and not page.is_drawn for page in self.pages)
        return any(
            id(page) == job.asker and page.showing == job.build for page in self.pages
        )

    def _show_next(self, page: Page, name: str, revision: str, data: bytes) -> None:
        """The same, but after the reply that is being made."""
        asyncio.get_running_loop().call_soon(self._show, page, name, revision, data)

    def _hear(self, news: News) -> None:
        match news:
            case Loaded(error=None):
                self.engine = Engine(kind="engine", status="ready")
                self._tell_all(self.engine)
            case Loaded(error=error):
                message = f"The CAD libraries didn't load: {error}"
                self.engine = Engine(kind="engine", status="failed", message=message)
                self._tell_all(self.engine)
            case Built():
                showing = {page.showing.name for page in self.pages if page.showing}
                self._shapes[news.name] = news
                for name in self._shapes.keys() - showing:
                    del self._shapes[name]
                for page in self.pages:
                    now = page.showing
                    if now and (now.name, now.revision) == (news.name, news.revision):
                        page.is_drawn = True
                        page.send(news.message)
            case Answer():
                for page in self.pages:
                    if id(page) == news.asker:
                        page.send(news.measured)

    def _tell_all(self, message: ServerMessage) -> None:
        for page in self.pages:
            page.send(message)

    # Answering the page

    async def connect(self, request: web.Request) -> web.WebSocketResponse:
        if "Origin" not in request.headers:  # Browsers always say where they come from.
            raise web.HTTPForbidden(text="Only the EverydayCAD page can connect here.")
        socket = web.WebSocketResponse(
            timeout=1, compress=False, max_msg_size=BIGGEST_MESSAGE
        )
        await socket.prepare(request)
        page = Page(socket)
        page.send(Files(kind="files", names=sorted(self._stamps)))
        page.send(self.engine)
        self.pages.add(page)
        delivery = asyncio.create_task(page.deliver())
        try:
            async for message in socket:
                if message.type is WSMsgType.TEXT:
                    reply = await self._reply(page, message.data)
                    if reply:
                        page.send(reply)
        finally:
            self.pages.discard(page)
            delivery.cancel()
        return socket

    async def _reply(self, page: Page, text: str) -> ServerMessage | None:
        try:
            message = READ_MESSAGE.validate_json(text, strict=True)
        except ValidationError:
            log.exception("The page sent something the server can't read.")
            problem = "The server couldn't read what the page sent."
            return _failed(None, "invalid", format.Problem("", problem))
        try:
            return await self._answer(page, message)
        except FormatError as error:
            return _failed(message.id, "invalid", *error.problems)
        except NoSuchFile as error:
            problem = f'There is no file called "{error}" in this folder.'
            return _failed(message.id, "missing", format.Problem("", problem))
        except OSError as error:
            problem = f"The disk said no: {error.strerror or error}."
            return _failed(message.id, "disk", format.Problem("", problem))
        except Exception as error:
            log.exception("Something went wrong while answering the page.")
            problem = f"Something went wrong: {error}"
            return _failed(message.id, "unknown", format.Problem("", problem))

    async def _answer(self, page: Page, message: PageMessage) -> ServerMessage | None:
        """Only for quick work: a page's next message waits until this is done.

        Anything that needs the CAD libraries goes to the worker, and `_hear` sends its
        reply when it is ready.
        """
        match message:
            case Open():
                return await self._open(page, message)
            case Save():
                return await self._save(page, message)
            case Measure():
                now = page.showing
                asked = (message.name, message.revision)
                if not self._worker or not now or (now.name, now.revision) != asked:
                    return Measured(kind="measured", reply_to=message.id)
                self._worker.give(Question(id(page), message, now))
                return None
            case Look() | Grab() | Pull() | Rattle() | Sway():
                # Not in the worker, where a drag would wait for the solids.
                return await asyncio.to_thread(page.sketching.answer, message)

    async def _open(self, page: Page, message: Open) -> Opened:
        name = message.name
        async with self._lock:
            if name not in await asyncio.to_thread(_look, self.folder):
                page.known[name] = None
                raise NoSuchFile(name)
            data = await asyncio.to_thread(patiently, (self.folder / name).read_bytes)
            revision = page.known[name] = _revision(data)
            file, problems = parse(data)
            self._show_next(page, name, revision, data)
            return Opened(
                kind="opened",
                reply_to=message.id,
                name=name,
                revision=revision,
                file=file.model_dump(exclude_defaults=True),
                problems=_plain(problems),
            )

    async def _save(self, page: Page, message: Save) -> Saved | Conflict:
        async with self._lock:
            name, revision, text, found = await asyncio.to_thread(self._store, message)
            page.known[name] = revision
            self._show_next(page, name, revision, text)
        problems = _plain(found)
        if name == message.name:
            return Saved(
                kind="saved",
                reply_to=message.id,
                name=name,
                revision=revision,
                problems=problems,
            )
        return Conflict(
            kind="conflict",
            reply_to=message.id,
            name=message.name,
            kept_as=name,
            revision=revision,
            problems=problems,
        )

    def _store(self, message: Save) -> tuple[str, str, bytes, list[format.Problem]]:
        """Write the file, or a copy beside it if something else changed it."""
        if not _allowed(message.name):
            problem = f'"{message.name}" can\'t be used as a name. It should be a plain'
            problem += f" file name that ends in {ENDING}."
            raise FormatError(format.Problem("", problem))
        file, problems = parse(json.dumps(message.file))
        text = to_text(file, just_parsed=True)
        revision = _revision(text.encode())
        stem = message.name.removesuffix(ENDING)
        copies = (f"{stem} (kept copy{n}){ENDING}" for n in _numbers())
        # The same contents are fine: a page that lost its connection saves again,
        # and may have a kept copy already.
        fine: set[str | None] = {None, message.revision, revision}
        name = message.name
        while True:
            try:
                write_text(
                    text, self.folder / name, _only_over(self.folder / name, fine)
                )
                return name, revision, text.encode(), problems
            except ChangedMeanwhile:
                name = next(copies)
                fine = {None, revision}

    # Watching the folder

    async def _watch(self) -> None:
        """Look at the folder a few times a second.

        This sees every way of changing a file, including replacing it, and needs no
        help from the operating system.
        """
        while True:
            await asyncio.sleep(LOOK_EVERY)
            try:
                async with self._lock:
                    await self._look_again()
            except OSError:
                pass  # Something is busy with the folder. Next time, then.
            except Exception:
                log.exception("Something went wrong while looking for changed files.")

    async def _look_again(self) -> None:
        before = self._stamps
        now = self._stamps = await asyncio.to_thread(_look, self.folder)
        if now.keys() != before.keys():
            self._tell_all(Files(kind="files", names=sorted(now)))
        for name in {name for page in self.pages for name in page.known}:
            stamp = now.get(name)
            # Only once it has settled, as it may still be half written.
            settled = stamp == before.get(name)
            if settled and self._compared.get(name, ()) != stamp:
                await self._compare(name, stamp)
                self._compared[name] = stamp

    async def _compare(self, name: str, stamp: Stamp) -> None:
        """Tell the pages that know this file if it isn't what they last knew."""
        data = revision = None
        if stamp:
            data = await asyncio.to_thread((self.folder / name).read_bytes)
            revision = _revision(data)
        outdated = [
            page
            for page in self.pages
            if name in page.known and page.known[name] != revision
        ]
        if not outdated:
            return
        news = _news(name, data)
        for page in outdated:
            page.known[name] = revision
            page.send(news)
            is_open = page.showing is not None and page.showing.name == name
            if is_open and data is not None and isinstance(news, Changed):
                self._show(page, name, news.revision, data)


def _failed(
    id: int | None,
    reason: Literal["missing", "invalid", "disk", "unknown"],
    *problems: format.Problem,
) -> Failed:
    return Failed(kind="failed", reply_to=id, reason=reason, problems=_plain(problems))


def _news(name: str, data: bytes | None) -> Changed | Broken | Removed:
    if data is None:
        return Removed(kind="removed", name=name)
    try:
        file, problems = parse(data)
    except FormatError as error:
        return Broken(kind="broken", name=name, problems=_plain(error.problems))
    return Changed(
        kind="changed",
        name=name,
        revision=_revision(data),
        file=file.model_dump(exclude_defaults=True),
        problems=_plain(problems),
    )


def _look(folder: Path) -> dict[str, Stamp]:
    stamps: dict[str, Stamp] = {}
    with os.scandir(folder) as entries:
        for entry in entries:
            if _allowed(entry.name) and entry.is_file(follow_symlinks=False):
                with suppress(FileNotFoundError):
                    # Windows only keeps the entry itself up to date now and then.
                    stat = os.stat(entry.path, follow_symlinks=False)
                    stamps[entry.name] = (stat.st_mtime_ns, stat.st_size, stat.st_ino)
    return stamps


def _allowed(name: str) -> bool:
    """A plain, visible name with no folder in it, that works on Windows and Linux."""
    return (
        name.endswith(ENDING)
        and not name.startswith(".")
        and name.isprintable()
        and ntpath.basename(name) == name
        and not ntpath.isreserved(name)
    )


def _only_over(path: Path, fine: set[str | None]) -> Callable[[], None]:
    """Stops a save if the file holds anything else than what is fine to replace."""

    def check() -> None:
        if path.is_symlink():
            raise ChangedMeanwhile
        try:
            on_disk = _revision(path.read_bytes())
        except FileNotFoundError:
            on_disk = None
        if on_disk not in fine:
            raise ChangedMeanwhile

    return check


def _numbers() -> Iterable[str]:
    yield ""
    yield from (f" {n}" for n in count(2))


def _revision(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _plain(problems: Iterable[format.Problem]) -> list[Problem]:
    return [Problem(where=p.where, message=p.message) for p in problems]


# Starting and stopping


@web.middleware
async def only_our_page(request: web.Request, handler: Handler) -> web.StreamResponse:
    """Other websites can reach this computer through the browser. Turn them away.

    A site can point its own name at 127.0.0.1, which shows in Host. Otherwise its name
    shows in Origin.
    """
    host = request.headers.get("Host", "")
    origin = request.headers.get("Origin")
    try:
        local = urlsplit(f"//{host}").hostname in {"127.0.0.1", "localhost"}
    except ValueError:
        local = False
    if not local or origin not in {None, f"http://{host}"}:
        raise web.HTTPForbidden(text="Only the EverydayCAD page can connect here.")
    return await handler(request)


def make_app(
    folder: Path, page: Path, load_engine: Callable[[], None] | None
) -> web.Application:
    """`load_engine` runs in the process that builds the solids. Without it, nothing is
    built, for tests that don't need it."""
    server = Server(folder, load_engine)
    app = web.Application(middlewares=[only_our_page])
    app.on_startup.append(server.start)
    app.on_shutdown.append(server.stop)
    app.router.add_get("/ws", server.connect)

    async def index(_request: web.Request) -> web.StreamResponse:
        if not (page / "index.html").is_file():
            text = "The page isn't built yet. Run `npm run dev`, or build it first."
            return web.Response(status=404, text=text)
        # Its name never changes, so the browser has to ask each time.
        headers = {"Cache-Control": "no-cache"}
        return web.FileResponse(page / "index.html", headers=headers)

    app.router.add_get("/", index)
    if page.is_dir():
        app.router.add_static("/", page)
    return app


def load_cad_libraries() -> None:
    import build123d  # noqa: F401
    import planegcs  # noqa: F401


async def serve(app: web.Application, port: int, stop_with: int | None) -> None:
    runner = web.AppRunner(app, access_log=None, shutdown_timeout=1)
    await runner.setup()
    try:
        try:
            await web.TCPSite(runner, "127.0.0.1", port).start()
        except OSError:
            print(f"Port {port} is taken, so another one is used.", flush=True)
            await web.TCPSite(runner, "127.0.0.1", 0).start()
        # `npm run dev` reads the address from this line.
        print(
            f"EverydayCAD is at http://127.0.0.1:{runner.addresses[0][1]}", flush=True
        )
        if stop_with is None:
            await asyncio.Event().wait()
        else:
            await _hang_up(stop_with)
    finally:
        await runner.cleanup()


async def _hang_up(port: int) -> None:
    """Wait for the program that started this one to stop, however it stops.

    Waiting for stdin to close would be simpler, but on Windows that keeps the CAD
    libraries from loading: they look at stdin too, and get stuck.
    """
    with suppress(ConnectionError):
        reader, writer = await asyncio.open_connection("127.0.0.1", port)
        await reader.read()
        writer.close()


def main() -> None:
    parser = argparse.ArgumentParser(prog="everydaycad.server", description=__doc__)
    parser.add_argument("folder", nargs="?", type=Path, default=Path())
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--page", type=Path, default=BUILT_PAGE, help="the built page")
    parser.add_argument(
        "--stop-with",
        type=int,
        metavar="PORT",
        help="stop when the program listening on this local port hangs up",
    )
    options = parser.parse_args()
    if not options.folder.is_dir():
        parser.error(f"There is no folder called {options.folder}.")
    logging.basicConfig(format="%(message)s")
    app = make_app(options.folder, options.page, load_cad_libraries)
    with suppress(KeyboardInterrupt):
        asyncio.run(serve(app, options.port, options.stop_with))


if __name__ == "__main__":
    main()
