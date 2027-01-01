"""The local server: gives the page its files, and tells it when they change on disk.

Start it with `python -m everydaycad.server [folder]`. What it and the page say to each
other is in `schema/messages.schema.json`. To add a message, put it there, run
`npm run generate`, and answer it in `Server._answer`.

It listens on this computer only, turns other websites away, and only touches the
`.ecad.json` files directly inside a folder, and what is in `pictures` and `imports`
there. That is the folder it was started for, or one that the person at the app chose.
Only the picture of a snapshot goes in any folder, and never over another file.
A file that isn't saved yet is a draft, and only in memory. `drafts.py` has those.
Each page stays with one folder, which is in its address: `/ws?folder=<id>`.
"""

import argparse
import asyncio
import itertools
import json
import logging
import math
import sys
import time
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import asdict, dataclass
from importlib.metadata import version
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from aiohttp import WSMsgType, web
from aiohttp.typedefs import Handler
from pydantic import Field, TypeAdapter, ValidationError

from everydaycad import format, imports, linework, pictures, snapshots, worker
from everydaycad.browsing import aside, list_folder, path_from, usual_places
from everydaycad.disk import Busy
from everydaycad.drafts import Drafts, IsSaved, WentTo, is_draft
from everydaycad.folder import (
    Folder,
    NoSuchFile,
    NotNow,
    Stamp,
    is_allowed,
    plain,
    plain_authors,
)
from everydaycad.format import FormatError
from everydaycad.format_types import EcadFile
from everydaycad.joint_desk import JointDesk
from everydaycad.kept import SUFFIX, Author, same_name, sha256
from everydaycad.known_folders import KnownFolders, id_of
from everydaycad.message_types import (
    Changed,
    Conflict,
    CopySaved,
    DraftSaved,
    DriveJoint,
    Engine,
    Export,
    Failed,
    Files,
    GetVersion,
    Grab,
    HoldPart,
    HoldTurn,
    Join,
    ListVersions,
    Look,
    LookJoints,
    Measure,
    Measured,
    MeetJoint,
    NameVersion,
    NoFolder,
    Open,
    PageMessage,
    Preview,
    Previewed,
    Pull,
    PullPart,
    Rattle,
    Renamed,
    RenameFile,
    Reshape,
    Save,
    SaveCopy,
    SaveDraft,
    Separate,
    ServerMessage,
    Shift,
    ShowAfter,
    ShowBefore,
    ShowVersion,
    StopExport,
    Sway,
    Trim,
    Turn,
    Working,
    WorkOut,
)
from everydaycad.sketch_desk import SketchDesk
from everydaycad.worker import (
    Answer,
    Build,
    Built,
    Draw,
    Job,
    Loaded,
    News,
    Question,
    Worker,
    not_exported,
    without_pictures,
)

PORT = 4870
LOOK_EVERY = 0.25  # seconds
REST_AFTER = 60  # seconds
RECENT = 5  # folders
SAVE_PATIENCE = 60  # seconds to write a big picture to a slow drive
TIDY_EVERY = 15  # seconds
BIGGEST_MESSAGE = 64 * 1024 * 1024  # bytes, the same as in store.ts
BUILT_PAGE = Path(__file__).parents[3] / "web" / "dist"

READ_MESSAGE: TypeAdapter[PageMessage] = TypeAdapter(
    Annotated[PageMessage, Field(discriminator="kind")]
)
TO_COMPARE = TypeAdapter(worker.Versions)
NO_ENGINE = "The CAD engine isn't running, so nothing can be imported."
log = logging.getLogger(__name__)


class Page:
    """One connected browser page."""

    def __init__(self, socket: web.WebSocketResponse) -> None:
        self.socket = socket
        # Every file the page has opened, with the revision it was last told about.
        self.known: dict[str, str | None] = {}
        # What it was told about scripts that work on those files.
        self.working: dict[str, tuple[tuple[Author, ...], bool]] = {}
        # The same for the last draft. Nothing of that is on the disk.
        self.draft: tuple[str, str] | None = None
        # The contents of the file it has open, and whether it was sent their shapes.
        self.showing: Build | None = None
        self.is_drawn = False
        # The pictures it waits for. Only the last ones it asked for count.
        self.pictures: Draw | None = None
        # What it wants to look at before saving. Only the last one counts.
        self.preview: worker.Preview | None = None
        # The export it waits for. Only the last one counts here too.
        self.export: worker.Export | None = None
        self.sketching = SketchDesk()
        self.moving = JointDesk()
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


class SharedEngine:
    """The CAD engine. It is slow to start, so all folders share one."""

    def __init__(self, load: Callable[[], None] | None) -> None:
        self.status = Engine(kind="engine", status="loading")
        self.numbers = itertools.count(1)
        """For whoever waits to hear what is in a file to import from."""
        self.servers: list[Server] = []
        self.drafts = Drafts()
        self.draft_lock = asyncio.Lock()
        """Held for all that happens to drafts, as pages in any folder can have one."""
        self.choose: Callable[[Path], Awaitable[Server]] | None = None
        """Lets pages work in a folder that the person at the app picked."""
        self.worker = Worker(load, self._hear, self._is_wanted) if load else None
        self._working: asyncio.Task[None] | None = None

    def start(self) -> None:
        if self.worker:
            self._working = asyncio.create_task(self.worker.run())
        else:
            self._hear(Loaded())

    async def stop(self) -> None:
        if self._working:
            self._working.cancel()
            await asyncio.wait([self._working])

    def _is_wanted(self, job: Job) -> bool:
        return any(server.is_wanted(job) for server in self.servers)

    def _hear(self, news: News) -> None:
        match news:
            case Loaded(error=None):
                self.status = Engine(kind="engine", status="ready")
            case Loaded(error=error):
                self.status = Engine(kind="engine", status="failed", message=error)
            case _:
                pass
        for server in self.servers:
            server.hear(news)


class Server:
    """Answers the pages that work in one folder."""

    def __init__(self, folder: Folder, shared: SharedEngine) -> None:
        self.folder = folder
        self.pages: set[Page] = set()
        self._shared = shared
        self._worker = shared.worker
        # Who waits to hear what is in a file to import from, by a number of its own.
        self._reading: dict[int, asyncio.Future[worker.Imported]] = {}
        self._comparing: dict[int, asyncio.Future[worker.Compared]] = {}
        # The last shapes of each file that a page has open.
        self._shapes: dict[str, Built] = {}
        # Held while files are read, written or compared, so that news and replies
        # are always in the order that things happened.
        self._lock = asyncio.Lock()
        self._stamps: dict[str, Stamp] = {}
        self._compared: dict[str, Stamp | None] = {}
        self._left = time.monotonic()  # when the last page went

    @property
    def engine(self) -> Engine:
        return self._shared.status

    async def start(self) -> None:
        """Raises an OSError if the folder can't be read."""
        await asyncio.to_thread(self.folder.settle)
        self._stamps = await asyncio.to_thread(self.folder.look)
        self._watching = asyncio.create_task(self._watch())

    async def stop(self) -> None:
        self._watching.cancel()
        for page in list(self.pages):
            await page.socket.close()

    # Building

    def _show(self, page: Page, name: str, revision: str, data: bytes) -> None:
        """Send a page the shapes of what it now has open, once they are built."""
        stamps = self._import_stamps(data)
        page.showing = Build(name, revision, data, stamps, self.folder.path)
        built = self._shapes.get(name)
        now = (revision, stamps)
        page.is_drawn = built is not None and (built.revision, built.imports) == now
        if built and page.is_drawn:
            page.send(built.message)
        elif self._worker:
            self._worker.give(page.showing)
        if self._worker:  # What it showed before may be under way.
            self._worker.look_again()

    def _import_stamps(self, data: bytes) -> tuple[imports.Stamp | None, ...]:
        names = imports.named_in(data)
        return imports.ImportFiles(self.folder.path).stamps(names) if names else ()

    def is_wanted(self, job: Job) -> bool:
        if isinstance(job, worker.Import):
            return job.asker in self._reading
        if isinstance(job, worker.Compare):
            return job.asker in self._comparing
        if isinstance(job, Build):
            return any(page.showing == job and not page.is_drawn for page in self.pages)
        if isinstance(job, Draw):
            return any(page.pictures == job for page in self.pages)
        if isinstance(job, worker.Preview):
            return any(page.preview == job for page in self.pages)
        if isinstance(job, worker.Export):
            return any(page.export is job for page in self.pages)
        return any(
            id(page) == job.asker and page.showing == job.build for page in self.pages
        )

    def _show_next(self, page: Page, name: str, revision: str, data: bytes) -> None:
        """The same, but after the reply that is being made."""
        asyncio.get_running_loop().call_soon(self._show, page, name, revision, data)

    def hear(self, news: News) -> None:
        match news:
            case Loaded(error=None):
                self._tell_all(self.engine)
            case Loaded():
                for waiting in self._reading.values():
                    if not waiting.done():
                        waiting.set_result(worker.Imported(problem=NO_ENGINE))
                for waiting in self._comparing.values():
                    if not waiting.done():
                        waiting.set_result(worker.Compared({}, NO_ENGINE))
                message = self.engine.message or ""
                self._tell_all(self.engine)
                for page in self.pages:
                    if page.preview:
                        page.send(Previewed(kind="previewed", reply_to=page.preview.id))
                        page.preview = None
                    if page.export:
                        page.send(not_exported(page.export.ask.id, message))
                        page.export = None
            case Built() if news.folder == self.folder.path:
                showing = {page.showing.name for page in self.pages if page.showing}
                self._shapes[news.name] = news
                for name in self._shapes.keys() - showing:
                    del self._shapes[name]
                for page in self.pages:
                    now = page.showing
                    made = (news.name, news.revision, news.imports)
                    if now and (now.name, now.revision, now.imports) == made:
                        page.is_drawn = True
                        page.send(news.message)
            case Answer(reply=worker.Imported()):
                waiting = self._reading.get(news.asker)
                if waiting and not waiting.done():
                    waiting.set_result(news.reply)
            case Answer(reply=worker.Compared()):
                waiting = self._comparing.get(news.asker)
                if waiting and not waiting.done():
                    waiting.set_result(news.reply)
            case Answer(reply=reply) if not isinstance(
                reply, worker.Imported | worker.Compared
            ):
                for page in self.pages:
                    if id(page) == news.asker:
                        page.send(reply)
            case _:  # For a page in another folder.
                pass

    def _files(self) -> Files:
        at = place_of(self.folder)
        return Files(
            kind="files",
            release=version("everydaycad"),
            folder=at.id,
            called=at.name,
            path=at.path,
            names=sorted(self._stamps),
        )

    def _tell_all(self, message: ServerMessage) -> None:
        for page in self.pages:
            page.send(message)

    # Answering the page

    async def connect(self, request: web.Request) -> web.WebSocketResponse:
        socket = web.WebSocketResponse(
            timeout=1, compress=False, max_msg_size=BIGGEST_MESSAGE
        )
        await socket.prepare(request)
        async with self._lock:
            if self._is_resting():
                with suppress(OSError):  # Then opening a file says what is wrong.
                    await self._look_again()
            self._left = math.inf
        page = Page(socket)
        page.send(self._files())
        page.send(self.engine)
        self.pages.add(page)
        # What is asked about joints has a line of its own. So a drag never waits for
        # anything else, such as a save. Neither does the shape of what is changed next.
        questions = asyncio.Queue[PageMessage | None]()
        about_joints = asyncio.Queue[PageMessage | None]()
        previews = asyncio.Queue[PageMessage | None]()
        delivery = asyncio.create_task(page.deliver())
        answering = asyncio.create_task(self._reply_to_all(page, questions))
        dragging = asyncio.create_task(self._reply_to_all(page, about_joints))
        previewing = asyncio.create_task(self._reply_to_all(page, previews))
        try:
            async for message in socket:
                if message.type is not WSMsgType.TEXT:
                    continue
                try:
                    asked = READ_MESSAGE.validate_json(message.data, strict=True)
                except ValidationError:
                    log.exception("The page sent something the server can't read.")
                    problem = "The server couldn't read what the page sent."
                    page.send(_failed(None, "invalid", format.Problem("", problem)))
                    continue
                is_drag = isinstance(
                    asked, LookJoints | MeetJoint | DriveJoint | HoldPart | PullPart
                )
                if isinstance(asked, Preview):
                    previews.put_nowait(asked)
                else:
                    (about_joints if is_drag else questions).put_nowait(asked)
            # Whatever it sent before it went, such as its last save, still counts.
            questions.put_nowait(None)
            await answering
        finally:
            self.pages.discard(page)
            if not self.pages:
                self._left = time.monotonic()
            for task in (delivery, answering, dragging, previewing):
                task.cancel()
        return socket

    async def _reply_to_all(
        self, page: Page, asked: asyncio.Queue[PageMessage | None]
    ) -> None:
        """One after the other, until there are no more."""
        while message := await asked.get():
            if reply := await self._reply(page, message):
                page.send(reply)

    async def _reply(self, page: Page, message: PageMessage) -> ServerMessage | None:
        try:
            return await self._answer(page, message)
        except FormatError as error:
            return _failed(message.id, "invalid", *error.problems)
        except NoSuchFile as error:
            problem = f'There is no file called "{error}" in this folder.'
            if not await self._is_there():
                return _failed(message.id, "disk", format.Problem("", self._gone()))
            return _failed(message.id, "missing", format.Problem("", problem))
        except IsSaved as error:  # By another page, or before the connection broke.
            return _draft_saved(error.draft, error.to)
        except NotThere as error:
            return _failed(message.id, "invalid", format.Problem("", str(error)))
        except NotNow as error:
            problem = "The file can't be read any more."
            if error.is_clash:
                problem = "That has changed again since, and the history of this folder"
                problem += " can't be written. So the file was left as it is."
            reason = "invalid" if error.is_clash else "unreadable"
            return _failed(message.id, reason, format.Problem("", problem))
        except Busy:
            problem = "Another program is busy with the files in this folder."
            return _failed(message.id, "disk", format.Problem("", problem))
        except OSError as error:
            problem = await self._why(error)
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
            case SaveDraft():
                return await self._save_draft(page, message)
            case SaveCopy():
                return await self._save_copy(message)
            case RenameFile():
                return await self._rename(message)
            case Measure():
                now = page.showing
                asked = (message.name, message.revision)
                if not self._worker or not now or (now.name, now.revision) != asked:
                    return Measured(kind="measured", reply_to=message.id)
                self._worker.give(Question(id(page), message, now))
                return None
            case ShowAfter() | ShowBefore():
                now = page.showing
                asked = (message.name, message.revision)
                if not self._worker or not now or (now.name, now.revision) != asked:
                    return Previewed(kind="previewed", reply_to=message.id)
                self._worker.give(
                    worker.After(id(page), message, now)
                    if isinstance(message, ShowAfter)
                    else worker.Before(id(page), message, now)
                )
                return None
            case Preview():
                if not self._worker or self.engine.status == "failed":
                    return Previewed(kind="previewed", reply_to=message.id)
                data = json.dumps(message.file).encode()
                build = Build(message.name, "", data, folder=self.folder.path)
                page.preview = worker.Preview(
                    id(page), message.id, build, message.first
                )
                self._worker.give(page.preview)
                return None
            case Export():
                if not self._worker or self.engine.status == "failed":
                    return not_exported(message.id, "The CAD engine isn't running.")
                data = json.dumps(message.file).encode()
                page.export = worker.Export(id(page), message, data, self.folder.path)
                self._worker.give(page.export)
                return None
            case StopExport():
                page.export = None
                if self._worker:
                    self._worker.look_again()
                return None
            case ListVersions():
                return await self._in_folder(self.folder.versions, message)
            case GetVersion():
                return await self._in_folder(self.folder.version, message)
            case NameVersion():
                return await self._in_folder(self.folder.name_version, message)
            case ShowVersion():
                looks = await self._in_folder(self.folder.sides, message)
                page.pictures = Draw(id(page), message.id, looks, self.folder.path)
                if not self._worker:
                    return without_pictures(page.pictures)
                self._worker.give(page.pictures)
                return None
            case (
                Look()
                | Reshape()
                | Grab()
                | Pull()
                | Shift()
                | HoldTurn()
                | Turn()
                | Rattle()
                | Sway()
                | WorkOut()
                | Trim()
                | Join()
                | Separate()
            ):
                # Not in the worker, where a drag would wait for the solids.
                return await asyncio.to_thread(page.sketching.answer, message)
            case LookJoints() | MeetJoint() | DriveJoint() | HoldPart() | PullPart():
                return await asyncio.to_thread(page.moving.answer, message)

    async def _why(self, error: OSError) -> str:
        if not await self._is_there():
            return self._gone()
        return f"The disk said no: {error.strerror or error}."

    async def _is_there(self) -> bool:
        return await asyncio.to_thread(self.folder.path.is_dir)

    def _gone(self) -> str:
        return f"The folder {place_of(self.folder).path} can't be found any more."

    async def _in_folder[M, R](self, action: Callable[[M], R], message: M) -> R:
        async with self._lock:
            return await asyncio.to_thread(action, message)

    async def _open(self, page: Page, message: Open) -> ServerMessage:
        if is_draft(message.name):
            return await self._open_draft(page, message)
        async with self._lock:
            if is_allowed(message.name):  # It may still come.
                self._now_knows(page, message.name, None)
            opened, data = await asyncio.to_thread(self.folder.open, message)
            page.preview = None  # It was for what was open before.
            self._follow(page, message.name, opened.name)
            self._now_knows(page, opened.name, opened.revision)
            self._show_next(page, opened.name, opened.revision, data)
            return opened

    async def _save(self, page: Page, message: Save) -> ServerMessage:
        if is_draft(message.name):
            return await self._change_draft(page, message)
        async with self._lock:
            reply, data = await asyncio.to_thread(self.folder.save, message)
            name = reply.kept_as if isinstance(reply, Conflict) else reply.name
            if not isinstance(reply, Conflict):
                self._follow(page, message.name, name)
            self._now_knows(page, name, reply.revision)
            self._show_next(page, name, reply.revision, data)
            return reply

    async def _rename(self, message: RenameFile) -> ServerMessage:
        async with self._lock:
            reply = await asyncio.to_thread(self.folder.rename, message)
            name, to = message.name, message.to
            for page in self.pages:
                # On Windows, a page can know it with other capitals.
                for old in [each for each in page.known if same_name(each, name)]:
                    # If it hasn't heard of the newest contents yet, `_watch` tells it.
                    known, now = page.known[old], page.showing
                    self._follow(page, old, to)
                    self._now_knows(page, to, known)
                    if now and now.name == old != to:
                        self._keep_shapes(old, to)
                        self._show(page, to, now.revision, now.data)
            return reply

    def _keep_shapes(self, name: str, now: str) -> None:
        """A file with another name doesn't have to be built again. That could even stop
        an export, as those only get so long while something else waits."""
        built = self._shapes.get(name)
        if built and now not in self._shapes:
            self._shapes[now] = worker.with_name(built, now)

    def _now_knows(self, page: Page, name: str, revision: str | None) -> None:
        """Remember what a page was told, and look at the file once more after that. If
        it was gone and is gone again by then, its stamp looks as if nothing happened.
        """
        page.known[name] = revision
        self._compared.pop(name, None)

    def _follow(self, page: Page, name: str, now: str) -> None:
        """Tell a page that a file it knows has another name, if it has."""
        if name != now:
            page.known.pop(name, None)
            if name in page.working:  # The page takes that along too.
                page.working[now] = page.working.pop(name)
            page.send(Renamed(kind="renamed", name=name, to=now))

    # Drafts

    async def _open_draft(self, page: Page, message: Open) -> ServerMessage:
        drafts = self._shared.drafts
        async with self._shared.draft_lock:
            opened = await asyncio.to_thread(drafts.open, message)
            if message.name != opened.name:
                page.send(Renamed(kind="renamed", name=message.name, to=opened.name))
            page.draft = opened.name, opened.revision
            page.preview = None
            data = drafts.find(opened.name).data
            self._show_next(page, opened.name, opened.revision, data)
            return opened

    async def _change_draft(self, page: Page, message: Save) -> ServerMessage:
        async with self._shared.draft_lock:
            reply = await asyncio.to_thread(self._shared.drafts.save, message)
            draft = self._shared.drafts.find(reply.name)
            page.draft = draft.name, draft.revision
            self._show_next(page, draft.name, draft.revision, draft.data)
            for server in self._shared.servers:
                for other in server.pages:
                    if not other.draft or other.draft[0] != draft.name:
                        continue
                    known = other.draft[1]
                    if other is page or known == draft.revision:
                        continue
                    other.send(draft.changed(known))
                    other.draft = draft.name, draft.revision
                    if other.showing and other.showing.name == draft.name:
                        other.preview = None
                        server._show(other, draft.name, draft.revision, draft.data)
            return reply

    async def _save_draft(self, page: Page, message: SaveDraft) -> ServerMessage | None:
        """Every page that has it goes on with the file, from what it holds now."""
        assert self._shared.choose
        async with self._shared.draft_lock:
            with self._shared.drafts.becoming_a_file(message.name) as (draft, went):
                path = path_from(message.path)
                if path is None:
                    raise NotThere("This isn't the whole path of a folder.")
                target = await self._shared.choose(path)
                await target._keep_draft(message.to, draft.file)
                at = place_of(target.folder)
                to = WentTo(at.id, at.name, at.path, message.to)
                went.append(to)
            for server in self._shared.servers:
                built = server._shapes.get(message.name)
                if built and message.to not in target._shapes:
                    target._shapes[message.to] = worker.with_name(built, message.to)
                for other in server.pages:
                    if other.draft and other.draft[0] == message.name:
                        other.draft = None
                        if other is not page:
                            other.send(_draft_saved(message.name, to))
            page.draft = None
            return _draft_saved(message.name, to, message.id)

    async def _keep_draft(self, name: str, file: EcadFile) -> None:
        async with self._lock:
            await asyncio.to_thread(self.folder.keep_draft, name, file)

    async def _save_copy(self, message: SaveCopy) -> ServerMessage:
        """Only the page that asks goes on with the copy. Others stay in the file."""
        assert self._shared.choose
        path = path_from(message.path)
        if path is None:
            raise NotThere("This isn't the whole path of a folder.")
        target = await self._shared.choose(path)
        try:
            async with target._lock:
                data = await asyncio.to_thread(
                    target.folder.keep_copy, message, self.folder.path
                )
        except Busy:
            raise
        except OSError as error:  # About that folder, as this one can be gone.
            raise NotThere(await target._why(error)) from None
        built = self._shapes.get(message.name)
        if built and message.to not in target._shapes:
            target._shapes[message.to] = worker.with_name(built, message.to)
        at = place_of(target.folder)
        return CopySaved(
            kind="copy_saved",
            reply_to=message.id,
            to=message.to,
            revision=sha256(data),
            folder=at.id,
            called=at.name,
            path=at.path,
        )

    # Pictures

    async def get_picture(self, request: web.Request) -> web.StreamResponse:
        found = await asyncio.to_thread(self.folder.picture, request.match_info["name"])
        if found is None:
            raise web.HTTPNotFound(text="That picture isn't there.")
        data, seen = found
        headers = {
            "Cache-Control": "no-cache",
            "Cross-Origin-Resource-Policy": "same-origin",
            "X-Content-Type-Options": "nosniff",
        }
        return web.Response(body=data, content_type=seen.media_type, headers=headers)

    async def add_picture(self, request: web.Request) -> web.StreamResponse:
        _only_from_page(request)
        try:
            data = await request.read()
            async with self._lock:
                name, seen = await asyncio.to_thread(
                    self.folder.keep_picture, request.query.get("name", ""), data
                )
        except (pictures.NotAPicture, web.HTTPRequestEntityTooLarge) as error:
            is_ours = isinstance(error, pictures.NotAPicture)
            why = str(error if is_ours else pictures.too_big())
            raise web.HTTPBadRequest(text=why) from None
        except OSError as error:
            why = await self._why(error)
            raise web.HTTPInternalServerError(text=why) from None
        size = {"width": seen.width, "height": seen.height}
        return web.json_response({"name": name, **size})

    # Files to import from

    async def add_import(self, request: web.Request) -> web.StreamResponse:
        """Find out what is in a file, and keep it if there is something in it."""
        _only_from_page(request)
        called = request.query.get("name", "")
        try:
            request = request.clone(client_max_size=imports.BIGGEST)
            data = await request.read()
            name = await asyncio.to_thread(imports.name_for, called, data)
            found = await self._look_in(name, data)
            async with self._lock:
                await asyncio.to_thread(self.folder.keep_import, name, data)
        except web.HTTPRequestEntityTooLarge:
            raise web.HTTPBadRequest(text=str(imports.too_big())) from None
        except imports.NotImported as error:
            raise web.HTTPBadRequest(text=str(error)) from None
        except OSError as error:
            why = await self._why(error)
            raise web.HTTPInternalServerError(text=why) from None
        return _found(name, found)

    async def read_drawing(self, request: web.Request) -> web.StreamResponse:
        """What lines are in a DXF or SVG file. Nothing is kept, as those go into the
        sketch itself."""
        _only_from_page(request)
        called = request.query.get("name", "")
        try:
            request = request.clone(client_max_size=linework.BIGGEST)
            data = await request.read()
            lines = await asyncio.to_thread(linework.read_lines, called, data)
        except web.HTTPRequestEntityTooLarge:
            raise web.HTTPBadRequest(text=linework.WHY["size"]) from None
        except linework.NotRead as error:
            raise web.HTTPBadRequest(text=str(error)) from None
        return web.json_response(asdict(lines))

    async def get_import(self, request: web.Request) -> web.StreamResponse:
        """What is in one that was kept before."""
        name = request.match_info["name"]
        try:
            data = await asyncio.to_thread(self.folder.imported, name)
            return _found(name, await self._look_in(name, data))
        except imports.NotImported as error:
            raise web.HTTPNotFound(text=str(error)) from None

    async def compare_imports(self, request: web.Request) -> web.StreamResponse:
        """What would mean another face after a newer file replaces an older one."""
        _only_from_page(request)
        try:
            files = TO_COMPARE.validate_json(await request.read())
        except ValidationError:
            raise web.HTTPBadRequest(text="That can't be compared.") from None
        if not self._worker or self.engine.status == "failed":
            raise web.HTTPServiceUnavailable(text=NO_ENGINE)
        number = next(self._shared.numbers)
        waiting = asyncio.get_running_loop().create_future()
        self._comparing[number] = waiting
        try:
            self._worker.give(worker.Compare(number, files, self.folder.path))
            found: worker.Compared = await waiting
        finally:
            del self._comparing[number]
            self._worker.look_again()
        return web.json_response(asdict(found))

    async def _look_in(self, name: str, data: bytes) -> worker.Imported:
        if not self._worker or self.engine.status == "failed":
            raise imports.NotImported(NO_ENGINE)
        number = next(self._shared.numbers)
        waiting = asyncio.get_running_loop().create_future()
        self._reading[number] = waiting
        try:
            self._worker.give(worker.Import(number, name, data))
            found: worker.Imported = await waiting
        finally:
            del self._reading[number]
            self._worker.look_again()
        if found.problem:
            raise imports.NotImported(found.problem)
        return found

    # Watching the folder

    async def _watch(self) -> None:
        """Look at the folder a few times a second, while a page is there.

        This sees every way of changing a file, including replacing it, and needs no
        help from the operating system.
        """
        tidied = time.monotonic()
        while True:
            await asyncio.sleep(LOOK_EVERY)
            if self._is_resting():
                continue
            try:
                async with self._lock:
                    await self._look_again()
                    if time.monotonic() > tidied + TIDY_EVERY:
                        tidied = time.monotonic()
                        await asyncio.to_thread(self.folder.settle)
            except OSError:
                if self.pages and not await self._is_there():
                    # They connect again, hear why that can't be, and try until it can.
                    # Then they save what they still have.
                    await asyncio.gather(*(page.socket.close() for page in self.pages))
                # Else something is busy with the folder. Next time, then.
            except Exception:
                log.exception("Something went wrong while looking for changed files.")

    def _is_resting(self) -> bool:
        """After a while without pages. By then, what a save swapped out is settled."""
        return time.monotonic() > self._left + REST_AFTER

    async def _look_again(self) -> None:
        before = self._stamps
        now = self._stamps = await asyncio.to_thread(self.folder.look)
        if now.keys() != before.keys():
            self._tell_all(self._files())
        await asyncio.to_thread(self.folder.scripts.look)
        self._tell_who_works()
        await self._look_at_imports()
        for name in {name for page in self.pages for name in page.known}:
            stamp = now.get(name)
            # Only once it has settled, as it may still be half written.
            settled = stamp == before.get(name)
            if settled and self._compared.get(name, ()) != stamp:
                is_there = await self._compare(name, stamp)
                # One that came back since the look has to be compared again, or
                # nobody hears of it if it is gone by the next look.
                if stamp is not None or not is_there:
                    self._compared[name] = stamp

    def _tell_who_works(self) -> None:
        """Tell each page about scripts that have its files open, if that is new."""
        for page in self.pages:
            for name in page.known:
                now = by, is_over = self.folder.scripts.on(name)
                if now != page.working.get(name, ((), True)):
                    page.working[name] = now
                    authors = plain_authors(by)
                    page.send(
                        Working(kind="working", name=name, by=authors, is_over=is_over)
                    )

    async def _look_at_imports(self) -> None:
        """Someone can put a missing one back, or take one away."""
        for page in list(self.pages):
            now = page.showing
            if not now or not now.imports:
                continue
            stamps = await asyncio.to_thread(self._import_stamps, now.data)
            if stamps != now.imports and page.showing is now:
                self._show(page, now.name, now.revision, now.data)

    async def _compare(self, name: str, stamp: Stamp | None) -> bool:
        """Tell the pages that know this file if it isn't what they last knew. Says
        whether it is there."""
        known = next(filter(None, (page.known.get(name) for page in self.pages)), None)
        now = await asyncio.to_thread(
            self.folder.now, name, is_there=bool(stamp), known=known
        )
        for page in list(self.pages):
            if name not in page.known:
                continue
            is_open = page.showing is not None and page.showing.name == name
            known = page.known[name]
            self._follow(page, name, now.name)
            self._now_knows(page, now.name, now.revision)
            is_new = known != now.revision
            can_be_shown = True
            if is_new:
                news = await asyncio.to_thread(self.folder.news, now, known)
                page.send(news)
                can_be_shown = isinstance(news, Changed)
            is_other = is_new or now.name != name
            if is_open and is_other and can_be_shown and now.data is not None:
                if is_new:
                    page.preview = None
                self._keep_shapes(name, now.name)
                self._show(page, now.name, now.revision or "", now.data)
        return now.data is not None


def _failed(
    id: int | None,
    reason: Literal["missing", "invalid", "unreadable", "disk", "unknown"],
    *problems: format.Problem,
) -> Failed:
    return Failed(kind="failed", reply_to=id, reason=reason, problems=plain(problems))


def _draft_saved(draft: str, to: WentTo, reply_to: int | None = None) -> DraftSaved:
    return DraftSaved(
        kind="draft_saved",
        reply_to=reply_to,
        name=draft,
        to=to.name,
        folder=to.folder,
        called=to.called,
        path=to.path,
    )


def _found(name: str, found: worker.Imported) -> web.Response:
    solids = [asdict(solid) for solid in found.solids]
    found_mesh = {"mesh": asdict(found.mesh)} if found.mesh else {}
    return web.json_response(
        {"name": name, "solids": solids, "warnings": found.warnings, **found_mesh}
    )


@dataclass(frozen=True)
class Place:
    """A folder, for the page to show."""

    id: str
    name: str
    path: str


def place_of(folder: Folder) -> Place:
    path = _shown(folder.path)
    return Place(folder.id, _shown(folder.path.name) or path, path)


def _shown(text: str | Path) -> str:
    """On Linux a name can have bytes that aren't text."""
    return str(text).encode("utf-8", "replace").decode()


class NotThere(Exception):
    """This folder or file can't be opened. The message says why."""

    def __init__(self, problem: str, *, is_gone: bool = False) -> None:
        super().__init__(_shown(problem))
        self.is_gone = is_gone
        """Whether it won't come back, unlike a folder on a drive that is away."""


class Folders:
    """All folders that pages work in. The server is started for the first one.

    A page names its folder by an id. It only gets one that the person at the app chose,
    when starting the server or in the page's window for that. That window can look
    around the disk, so every request for it has to come from the app's own page.
    """

    def __init__(
        self, first: Path, known: KnownFolders, load: Callable[[], None] | None
    ) -> None:
        self._first = first.resolve()
        self._known = known
        self._engine = SharedEngine(load)
        self._engine.choose = self._pick
        self._started: dict[str, asyncio.Task[Server]] = {}

    async def start(self, _app: web.Application) -> None:
        try:
            folder = await asyncio.to_thread(Folder, self._first)
            await asyncio.to_thread(self._known.add, folder.path)
            await self._serve(folder)
        except OSError as error:  # Pages in other folders can still go on.
            log.error(_unreadable(self._first, error))
        self._engine.start()

    async def stop(self, _app: web.Application) -> None:
        for server in self._engine.servers:
            await server.stop()
        await self._engine.stop()

    async def _serve(self, folder: Folder) -> Server:
        """There is only one for each folder, so all its pages hear of each other."""
        starting = self._started.get(folder.id)
        if not starting:
            starting = asyncio.create_task(self._start(folder))
            self._started[folder.id] = starting
        try:
            return await asyncio.shield(starting)
        except OSError:
            if self._started.get(folder.id) is starting:
                del self._started[folder.id]
            raise

    async def _start(self, folder: Folder) -> Server:
        server = Server(folder, self._engine)
        await server.start()
        self._engine.servers.append(server)
        return server

    async def _find(self, id: str | None) -> Server:
        """The one that a page asks for, or the first."""
        path = self._first
        if id is not None:
            found = await asyncio.to_thread(self._known.find, id)
            if found is None:
                problem = (
                    "EverydayCAD doesn't know this folder any more. Open it again."
                )
                raise NotThere(problem, is_gone=True)
            path = found
        folder = await self._folder(path)
        if id not in {None, folder.id}:  # It was a link, and leads elsewhere by now.
            raise NotThere(f"The folder {path} can't be found.")
        return await self._server(folder)

    async def _folder(self, path: Path) -> Folder:
        try:
            return await aside(lambda: Folder(path))
        except (FileNotFoundError, NotADirectoryError):
            raise NotThere(f"The folder {path} can't be found.") from None
        except OSError as error:
            raise NotThere(_unreadable(path, error)) from None

    async def _server(self, folder: Folder) -> Server:
        try:
            await aside(folder.look)
            return await self._serve(folder)
        except NotADirectoryError:
            raise NotThere(f"The folder {folder.path} can't be found.") from None
        except OSError as error:
            raise NotThere(_unreadable(folder.path, error)) from None

    async def connect(self, request: web.Request) -> web.WebSocketResponse:
        if "Origin" not in request.headers:  # Browsers always say where they come from.
            raise web.HTTPForbidden(text="Only the EverydayCAD page can connect here.")
        try:
            server = await self._find(request.query.get("folder"))
        except NotThere as problem:
            socket = web.WebSocketResponse(timeout=1)
            await socket.prepare(request)
            message = NoFolder(kind="no_folder", problem=str(problem))
            await socket.send_str(message.model_dump_json())
            await socket.close()
            return socket
        return await server.connect(request)

    def inside(
        self, answer: Callable[[Server, web.Request], Awaitable[web.StreamResponse]]
    ) -> Handler:
        """For what a page asks about its folder."""

        async def handler(request: web.Request) -> web.StreamResponse:
            _refuse_others(request)
            try:
                server = await self._find(request.query.get("folder"))
            except NotThere as problem:
                raise web.HTTPNotFound(text=str(problem)) from None
            return await answer(server, request)

        return handler

    # Going to another folder

    async def look(self, request: web.Request) -> web.StreamResponse:
        """Whether a page can go to this folder, and open this file there."""
        _refuse_others(request)
        try:
            server = await self._find(request.match_info["id"])
            # One of its own, as the server may be busy with the other in a thread.
            folder = await self._folder(server.folder.path)
            name = await self._try(folder, request.query.get("file"))
        except NotThere as problem:
            return web.json_response(_refused(problem))
        await asyncio.to_thread(self._known.add, folder.path)
        return web.json_response(_opens(folder, name))

    async def list(self, request: web.Request) -> web.StreamResponse:
        """The folders and files in the folder with this path, for the page's window. Or
        the pictures, to save another one beside them."""
        _only_from_page(request)
        is_for_pictures = request.query.get("for") == "pictures"
        is_listed = pictures.is_plain if is_for_pictures else is_allowed
        try:
            path = await _path_in(request)
            try:
                found = await aside(lambda: list_folder(path, is_listed))
            except (FileNotFoundError, NotADirectoryError):
                raise NotThere(f"The folder {path} can't be found.") from None
            except OSError as error:
                raise NotThere(_unreadable(path, error)) from None
        except NotThere as problem:
            return web.json_response(_refused(problem))
        up = None if path.parent == path else _shown(path.parent)
        return web.json_response(
            {
                "kind": "lists",
                "path": _shown(path),
                "up": up,
                "folders": found.folders,
                "files": found.files,
                "isCut": found.is_cut,
            }
        )

    async def places(self, request: web.Request) -> web.StreamResponse:
        """Quick ways to go in that window: the usual places and the recent folders."""
        _only_from_page(request)
        try:
            usual = await aside(usual_places)
        except OSError:
            usual = list[tuple[str, Path]]()
        known = await asyncio.to_thread(self._known.all)
        places = [path for _, path in usual]
        recent = [path for path in known if path not in places][:RECENT]
        return web.json_response(
            {
                "usual": [_quick(name, path) for name, path in usual],
                "recent": [_quick(path.name or str(path), path) for path in recent],
            }
        )

    async def open(self, request: web.Request) -> web.StreamResponse:
        """Let pages work in the folder with this path, or in the one of this file."""
        _only_from_page(request)
        try:
            path = await _path_in(request)
            is_file = path.name.lower().endswith(SUFFIX) and not await self._is_folder(
                path
            )
            if is_file:
                chosen = await self._choose(path.parent, path.name)
            else:
                chosen = await self._choose(path, None)
        except NotThere as problem:
            chosen = _refused(problem)
        return web.json_response(chosen)

    async def save_picture(self, request: web.Request) -> web.StreamResponse:
        """Save the picture of a snapshot, in any folder that the person picked."""
        _only_from_page(request)
        try:
            # What is sent has the path too, as addresses end up in more places.
            sent = await request.clone(client_max_size=snapshots.BIGGEST).post()
        except web.HTTPRequestEntityTooLarge:
            return web.json_response(_refused(NotThere("The picture is too big.")))
        except ValueError:
            raise web.HTTPBadRequest(text="That isn't a picture to save.") from None
        path, name, picture = (sent.get(key) for key in ("path", "name", "picture"))
        if not (
            isinstance(path, str)
            and isinstance(name, str)
            and isinstance(picture, web.FileField)
        ):
            raise web.HTTPBadRequest(text="That isn't a picture to save.")
        try:
            folder = _path_of(path)
            try:
                await aside(
                    lambda: snapshots.save(folder, name, picture.file.read()),
                    SAVE_PATIENCE,
                )
            except snapshots.NotSaved as error:
                is_taken = isinstance(error, snapshots.NameTaken)
                refused = _refused(NotThere(str(error)))
                return web.json_response({**refused, "isTaken": is_taken})
            except (FileNotFoundError, NotADirectoryError):
                raise NotThere(f"The folder {folder} can't be found.") from None
            except OSError as error:
                why = error.strerror or error
                raise NotThere(f"It can't be saved in {folder}: {why}.") from None
        except NotThere as problem:
            return web.json_response(_refused(problem))
        return web.json_response({"kind": "saved", "path": _shown(folder)})

    async def _is_folder(self, path: Path) -> bool:
        try:
            return await aside(path.is_dir)
        except OSError as error:
            raise NotThere(_unreadable(path, error)) from None

    async def _choose(self, path: Path, name: str | None) -> dict[str, object]:
        folder = await self._folder(path)
        name = await self._try(folder, name)
        await self._pick(path)
        return _opens(folder, name)

    async def _pick(self, path: Path) -> Server:
        """The person at the app chose this one, so from now on pages may ask for it."""
        folder = await self._folder(path)
        server = await self._server(folder)
        await asyncio.to_thread(self._known.add, folder.path)
        return server

    async def _try(self, folder: Folder, name: str | None) -> str | None:
        """Raises `NotThere` if this file can't be opened."""
        if not name:
            return None
        try:
            return await aside(lambda: folder.find(name))
        except NoSuchFile:
            problem = f"There is no file {name} in {folder.path} that can be opened."
            raise NotThere(problem, is_gone=True) from None
        except FormatError as error:
            why = " ".join(str(each) for each in error.problems)
            raise NotThere(f"{name} can't be opened. {why}") from None
        except OSError as error:
            raise NotThere(_unreadable(folder.path / name, error)) from None


async def _path_in(request: web.Request) -> Path:
    return _path_of(await request.text())


def _path_of(text: str) -> Path:
    path = path_from(text)
    if path is None:
        example = "C:\\my\\parts" if sys.platform == "win32" else "/home/me/parts"
        raise NotThere(f"Type the whole path, such as {example}.")
    return path


def _quick(name: str, path: Path) -> dict[str, str]:
    return {"name": _shown(name), "path": _shown(path)}


def _unreadable(path: Path, error: OSError) -> str:
    return f"{path} can't be read: {error.strerror or error}."


def _opens(folder: Folder, file: str | None) -> dict[str, object]:
    return {"kind": "opens", "folder": asdict(place_of(folder)), "file": file}


def _refused(problem: NotThere) -> dict[str, object]:
    return {"kind": "refused", "problem": str(problem), "isGone": problem.is_gone}


def _refuse_others(request: web.Request) -> None:
    """Another website can show a picture from here without saying who it is in Origin.
    Browsers say in this header that it is another one."""
    if request.headers.get("Sec-Fetch-Site", "none") not in {"none", "same-origin"}:
        raise web.HTTPForbidden(text="Only the EverydayCAD page can see this.")


def _only_from_page(request: web.Request) -> None:
    """For all that changes something. Browsers always send Origin with that."""
    _refuse_others(request)
    if "Origin" not in request.headers:
        raise web.HTTPForbidden(text="Only the EverydayCAD page can do this.")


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
    folder: Path,
    page: Path,
    load_engine: Callable[[], None] | None,
    keep_in: Path | None = None,
) -> web.Application:
    """`load_engine` runs in the process that builds the solids. Without it, nothing is
    built, for tests that don't need it. `keep_in` is where the list of folders is kept
    that people chose."""
    folders = Folders(folder, KnownFolders(keep_in), load_engine)
    app = web.Application(middlewares=[only_our_page], client_max_size=pictures.BIGGEST)
    app.on_startup.append(folders.start)
    app.on_shutdown.append(folders.stop)
    app.router.add_get("/ws", folders.connect)
    app.router.add_post("/folders/list", folders.list)
    app.router.add_post("/folders/places", folders.places)
    app.router.add_post("/folders/open", folders.open)
    app.router.add_post("/folders/picture", folders.save_picture)
    app.router.add_get("/folders/{id}", folders.look)
    inside = folders.inside
    app.router.add_get("/pictures/{name}", inside(Server.get_picture))
    app.router.add_post("/pictures", inside(Server.add_picture))
    app.router.add_get("/imports/{name}", inside(Server.get_import))
    app.router.add_post("/imports", inside(Server.add_import))
    app.router.add_post("/imports/compare", inside(Server.compare_imports))
    app.router.add_post("/drawings", inside(Server.read_drawing))

    async def index(_request: web.Request) -> web.StreamResponse:
        if not (page / "index.html").is_file():
            text = "The page isn't built yet. Run `npm run dev`, or build it first."
            return web.Response(status=404, text=text)
        headers = {
            # Its name never changes, so the browser has to ask each time.
            "Cache-Control": "no-cache",
            # Another website could show the page inside its own, and trick people into
            # clicking in it.
            "Content-Security-Policy": "frame-ancestors 'none'",
        }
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
    parser.add_argument(
        "--keep-in",
        type=Path,
        metavar="FOLDER",
        help="where to keep the list of folders that were opened from the page",
    )
    options = parser.parse_args()
    # One that is known was there before. The server is then started again after a
    # crash, and goes on for the pages in other folders.
    known = KnownFolders(options.keep_in).find(id_of(options.folder.resolve()))
    if not known and not options.folder.is_dir():
        parser.error(f"There is no folder called {options.folder}.")
    logging.basicConfig(format="%(message)s")
    app = make_app(options.folder, options.page, load_cad_libraries, options.keep_in)
    with suppress(KeyboardInterrupt):
        asyncio.run(serve(app, options.port, options.stop_with))


if __name__ == "__main__":
    main()
