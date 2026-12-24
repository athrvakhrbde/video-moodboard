"""Owner password. Set APP_PASSWORD and everyone can look, but only a signed-in owner can change anything;
unset = fully open (local dev).

A signed, expiring, HttpOnly cookie is issued on login. Reading /api/* and the images is public; every other
method, and every other file under /media (the database, exports), needs the cookie. Changing the password (or
SESSION_SECRET) signs everyone out.
"""
import hashlib
import hmac
import os
import posixpath
import time

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel

PASSWORD = os.getenv("APP_PASSWORD", "")
SECRET = (os.getenv("SESSION_SECRET") or hashlib.sha256(("moodboard:" + PASSWORD).encode()).hexdigest()).encode()
COOKIE = "mb_session"
TTL = 30 * 86400
router = APIRouter(prefix="/api/auth")
_fails: dict[str, list[float]] = {}


def enabled() -> bool:
    return bool(PASSWORD)


def _sig(exp: str) -> str:
    return hmac.new(SECRET, exp.encode(), hashlib.sha256).hexdigest()


def make_token() -> str:
    exp = str(int(time.time()) + TTL)
    return f"{exp}.{_sig(exp)}"


def valid(token: str | None) -> bool:
    if not token or "." not in token:
        return False
    exp, sig = token.split(".", 1)
    return exp.isdigit() and int(exp) > time.time() and hmac.compare_digest(sig, _sig(exp))


def _ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    return fwd.split(",")[0].strip() if fwd else (request.client.host if request.client else "?")


PUBLIC_MEDIA = ("/media/keyframes/", "/media/patterns/")


def public(method: str, path: str) -> bool:
    """What a visitor who isn't signed in may do: read the API and see images. Nothing else."""
    if method not in ("GET", "HEAD", "OPTIONS"):
        return False
    path = posixpath.normpath(path)  # /media/patterns/../moodboard.db must not count as an image
    return path.startswith("/api/") or (path.startswith(PUBLIC_MEDIA) and path.endswith((".jpg", ".png")))


async def gate(request: Request, call_next):
    p = request.url.path
    guarded = p.startswith("/api/") or p.startswith("/media")
    if enabled() and guarded and not p.startswith("/api/auth/") and not public(request.method, p):
        if not valid(request.cookies.get(COOKIE)):
            return JSONResponse({"detail": "Authentication required"}, status_code=401)
    return await call_next(request)


class Login(BaseModel):
    password: str


@router.get("/status")
def status(request: Request):
    return {"required": enabled(), "authed": (not enabled()) or valid(request.cookies.get(COOKIE))}


@router.post("/login")
def login(body: Login, request: Request, response: Response):
    if not enabled():
        return {"ok": True}
    ip, now = _ip(request), time.time()
    recent = [t for t in _fails.get(ip, []) if now - t < 60]
    if len(recent) >= 8:
        raise HTTPException(429, "Too many attempts. Try again in a minute.")
    if not hmac.compare_digest(body.password.encode(), PASSWORD.encode()):
        _fails[ip] = recent + [now]
        time.sleep(0.6)
        raise HTTPException(401, "Wrong password")
    _fails.pop(ip, None)
    secure = request.headers.get("x-forwarded-proto", request.url.scheme) == "https"
    response.set_cookie(COOKIE, make_token(), max_age=TTL, httponly=True, samesite="lax", secure=secure, path="/")
    return {"ok": True}


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}
