import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from threading import BoundedSemaphore, Lock

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

_hasher = PasswordHasher()
_argon2_slots = BoundedSemaphore(2)
SESSION_DURATION = timedelta(days=7)


def hash_password(password: str) -> str:
    with _argon2_slots:
        return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        with _argon2_slots:
            return _hasher.verify(password_hash, password)
    except (InvalidHashError, VerificationError):
        return False


def create_token(user_id: int, secret: str, now: datetime | None = None) -> str:
    now = now or datetime.now(timezone.utc)
    return jwt.encode(
        {"sub": str(user_id), "iat": now, "exp": now + SESSION_DURATION},
        secret,
        algorithm="HS256",
    )


def decode_token(token: str, secret: str) -> int | None:
    try:
        claims = jwt.decode(
            token,
            secret,
            algorithms=["HS256"],
            options={"require": ["sub", "iat", "exp"]},
        )
        return int(claims["sub"])
    except (jwt.InvalidTokenError, ValueError):
        return None


class LoginRateLimiter:
    def __init__(
        self,
        max_failures: int = 5,
        window_seconds: float = 900,
        clock: Callable[[], float] = time.monotonic,
    ):
        self._max_failures = max_failures
        self._window = window_seconds
        self._clock = clock
        self._attempts: dict[str, list[float]] = {}
        self._next_prune = 0.0
        self._lock = Lock()

    def reserve_attempt(self, email: str) -> bool:
        # Reserve before verifying so simultaneous requests share the same limit.
        with self._lock:
            now = self._clock()
            cutoff = now - self._window
            if now >= self._next_prune:
                self._attempts = {
                    key: attempts
                    for key, attempts in self._attempts.items()
                    if attempts[-1] > cutoff
                }
                self._next_prune = now + self._window

            recent = [t for t in self._attempts.get(email, ()) if t > cutoff]
            if len(recent) >= self._max_failures:
                return False
            self._attempts[email] = [*recent, now]
            return True

    def reset(self, email: str) -> None:
        with self._lock:
            self._attempts.pop(email, None)
