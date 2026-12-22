"""Cooperative, single-event-loop ownership for isolated reversible panels.

All unrelated writers must go through this object. It cannot freeze a regular
web page, a shared desktop or an independently updating application.
"""
import asyncio
from reflexloop_switch import PanelReservation


class PanelOwner:
    """Bind one owner to one SwitchSession and one private rendering surface.

    settled() must await rendering and return exactly True. The application
    must actually exclude other event sources through input and verification.
    Do not share this object across processes, threads or event loops.
    """

    def __init__(self, *, settled, exclusive_writers=False, locked_returns=False):
        if exclusive_writers is not True or not callable(settled) or type(locked_returns) is not bool:
            raise ValueError("exclusive writers and a render barrier are required")
        self._settled = settled
        self._shortcut = locked_returns
        self._visit = 0
        self._loop = self._hold = None
        self._active = self._closed = self._fresh = self._writing = False

    def invalidate(self):
        """Permanently retire before surrendering control or on unexpected changes."""
        self._closed = True
        self._release()

    def _release(self):
        if self._hold is not None:
            self._hold.revoke()
            self._hold = None
        self._fresh = False

    def _check(self):
        if self._closed or self._loop is not asyncio.get_running_loop():
            raise RuntimeError("panel owner unavailable")

    def _enter(self):
        if self._loop is None:
            self._loop = asyncio.get_running_loop()
        self._check()
        if self._active:
            # Never queue an update behind a decision about old pixels.
            self.invalidate()
            raise RuntimeError("concurrent panel operation")
        self._active = True

    def visit(self):
        self._check()
        if self._visit == 0 or self._writing:
            raise RuntimeError("no rendered visit")
        return self._visit

    def reservation(self):
        self._check()
        return self._hold

    async def update(self, write, *, navigation=False):
        """Run a trusted write, then await the application's render barrier.

        Mark actual page transitions only. A popup or refresh must not mint
        another visit, even if every pixel happens to be restored afterwards.
        """
        if not callable(write) or type(navigation) is not bool or not (navigation or self._visit):
            raise ValueError("expected a navigation or an update to a rendered visit")
        self._enter()
        self._release()
        self._writing = True
        try:
            await write()
            self._check()
            if await self._settled() is not True:
                raise RuntimeError("unsettled panel")
            self._check()
            if navigation:
                self._visit += 1
                self._fresh = True
        except BaseException:
            self.invalidate()
            raise
        finally:
            self._active = self._writing = False

    async def execute(self, request, /, *args, **kwargs):
        """Run one session request with the owner held through verification."""
        if not callable(request) or not self._visit:
            raise ValueError("expected a request on a rendered visit")
        self._enter()
        try:
            if self._fresh and self._shortcut:
                self._hold = PanelReservation(self._visit)
            result = await request(*args, **kwargs)
            if type(result) is not dict or result.get("status") not in (
                    "already", "changed", "prepared", "handoff", "inspect"):
                raise RuntimeError("unconfirmed panel request")
            if self._closed and result["status"] in ("already", "changed", "prepared"):
                result = {**result, "status": "inspect", "reason": "ownership-lost"}
            if result.get("closed") or result.get("pendingHost") or result["status"] == "inspect":
                self.invalidate()
            return result
        except BaseException:
            self.invalidate()
            raise
        finally:
            self._release()
            self._active = False
