"""AuthMiddleware — resolves the session cookie before routers run.

Lifecycle per request:

  1. Check request path against allow-lists (static / public / auth
     endpoints themselves) — these short-circuit before any lookup.
  2. Read the ``clipai_session`` cookie.
  3. Look up the session; verify the IP+UA fingerprint hasn't changed.
     A changed fingerprint means the user is coming from a new IP or
     browser — force re-login by responding 401. The frontend catches
     this and redirects to ``/login``.
  4. Look up the user; skip the request when the user is deactivated.
  5. Attach ``request.state.user`` + ``request.state.session`` and
     continue the ASGI chain.
  6. Periodically ``touch_session`` so long-running use doesn't expire.

Endpoints that should be reachable without auth (e.g. ``/api/auth/login``
or the SPA's index page) bypass the middleware via
``_is_public_path``.
"""

from __future__ import annotations

import logging
import re
import time
from typing import Iterable

from fastapi import Response
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse

from backend.app.auth.security import compute_fingerprint
from backend.app.auth.store import get_session, get_user, touch_session

logger = logging.getLogger(__name__)


SESSION_COOKIE = "clipai_session"


# Paths that never require auth. SPA routes fall through to index.html
# which is public; the frontend then mounts AuthProvider and fetches
# /api/auth/me — a 401 there triggers the redirect to /login.
#
# Note: /api/auth/me is NOT in this list. It MUST flow through this
# middleware so the router handler can read ``request.state.user``.
# Unauthenticated callers still receive a 401 from the middleware —
# same signal the frontend needs to redirect to /login.
_PUBLIC_EXACT = {
    "/",
    "/login",
    "/api/site-config",
    "/api/auth/login",
    "/api/auth/bootstrap",
    "/health",
    "/healthz",
}

_PUBLIC_PREFIXES = (
    "/static/",
    "/assets/",
    "/favicon",
    "/api/site-uploads/",
    "/api/auth/login",   # handle query params
    "/api/auth/logout",
    # Signed share-link API: the token IS the credential. No session
    # cookie required so recipients can view the linked content
    # without needing an account. Issuance / revocation lives at
    # /api/share/links/* and DOES require auth (handled per-route).
    "/api/share/public/",
    # OG unfurl / preview pages live under /share/...
    "/share/",
    # SPA is a single index.html; any UI route is public — frontend
    # enforces the redirect.
)


_SPA_ROUTE_RE = re.compile(
    r"^/(login|signin|signup|upload|clips|media|logs|settings|analysis|seo|share)(/|$)"
)


def _is_public_path(path: str) -> bool:
    if path in _PUBLIC_EXACT:
        return True
    for p in _PUBLIC_PREFIXES:
        if path.startswith(p):
            return True
    if _SPA_ROUTE_RE.match(path):
        return True
    # Anything not under /api/ is a SPA route (index.html).
    if not path.startswith("/api/"):
        return True
    return False


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    real = request.headers.get("x-real-ip")
    if real:
        return real.strip()
    return request.client.host if request.client else ""


class AuthMiddleware(BaseHTTPMiddleware):
    """Attach the authenticated user to ``request.state`` or respond 401."""

    # In-memory throttle: we only hit touch_session once per session
    # per ``_TOUCH_INTERVAL`` seconds of real time so we don't re-write
    # the sessions file on every single API call.
    _TOUCH_INTERVAL = 60.0

    def __init__(self, app, touch_cache: dict | None = None):
        super().__init__(app)
        self._touch_cache: dict = touch_cache or {}

    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        if _is_public_path(path):
            return await call_next(request)

        token = request.cookies.get(SESSION_COOKIE)
        if not token:
            return JSONResponse(
                {"detail": "not authenticated"}, status_code=401,
            )

        session = await get_session(token)
        if session is None:
            return self._clear_and_reject("session not found")

        # Fingerprint check: new IP or browser → force re-login.
        ip = _client_ip(request)
        ua = request.headers.get("user-agent", "")
        if compute_fingerprint(ip, ua) != session.fingerprint:
            # Kill the session so re-use of the old cookie can't succeed.
            from backend.app.auth.store import delete_session
            await delete_session(token)
            return self._clear_and_reject("session bound to a different browser/IP")

        user = await get_user(session.user_id)
        if user is None or not user.active:
            return self._clear_and_reject("user not found or deactivated")

        # Attach to request.state for downstream deps.
        request.state.user = user
        request.state.session = session

        # Throttled touch_session.
        now = time.monotonic()
        last = self._touch_cache.get(token, 0.0)
        if now - last > self._TOUCH_INTERVAL:
            try:
                await touch_session(token)
                self._touch_cache[token] = now
            except Exception:
                pass

        return await call_next(request)

    def _clear_and_reject(self, detail: str) -> Response:
        resp = JSONResponse({"detail": detail}, status_code=401)
        resp.delete_cookie(SESSION_COOKIE, path="/")
        return resp


def set_session_cookie(response: Response, token: str, *,
                       max_age_seconds: int = 30 * 24 * 3600) -> None:
    """Attach the session cookie with safe defaults."""
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=max_age_seconds,
        httponly=True,
        secure=False,  # localhost defaults; reverse proxy can override
        samesite="lax",
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE, path="/")
