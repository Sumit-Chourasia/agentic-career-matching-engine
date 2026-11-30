"""Shared retry policy for Gemini calls (text generation and embeddings).

Rules:
  * transient = HTTP 429, 500, 502, 503, 504, or a network timeout/connection error
  * permanent (fail at once, never retried): every other 4xx (bad key, bad model, bad
    request), and any unexpected exception
  * wait = the server's retry delay when it gives one (google.rpc.RetryInfo.retryDelay in the
    error body, or a Retry-After header), otherwise exponential backoff 1, 2, 4, 8 s + jitter
  * a server delay longer than GEMINI_MAX_RETRY_WAIT_S fails fast with retry_after set,
    instead of blocking a request for minutes
  * 504 DEADLINE_EXCEEDED is retried at most GEMINI_MAX_504_RETRIES times: the deadline is
    our own timeout (sent as X-Server-Timeout), so repeating the same call usually times out again
The SDK itself is configured with no retries (HttpOptions.retry_options=None), so this module
is the only retry layer -- requests are never multiplied by two stacked retry loops.
"""

from __future__ import annotations

import logging
import random
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from typing import TypeVar

import httpx
from google.genai import errors as genai_errors

log = logging.getLogger(__name__)
R = TypeVar("R")

TRANSIENT_CODES = frozenset({429, 500, 502, 503, 504})
_NETWORK_ERRORS = (httpx.TransportError, TimeoutError, ConnectionError)


class GeminiError(RuntimeError):
    """Base for LLMError / EmbeddingError. `transient` says whether waiting could help."""

    def __init__(self, message: str, *, code: int | None = None, transient: bool = False, retry_after: float | None = None):
        super().__init__(message)
        self.code = code
        self.transient = transient
        self.retry_after = retry_after


@dataclass(frozen=True)
class RetryPolicy:
    max_attempts: int = 3
    base_delay_s: float = 1.0
    max_backoff_s: float = 8.0
    max_wait_s: float = 60.0  # cap for a single server-requested wait
    max_504_retries: int = 1
    jitter: float = 0.25  # +0..25% of the delay


_DURATION = re.compile(r"^\s*(\d+(?:\.\d+)?)s\s*$")


def server_retry_delay(exc: genai_errors.APIError) -> float | None:
    """Seconds the server asked us to wait, if it said so."""
    body = exc.details if isinstance(exc.details, dict) else {}
    for d in (body.get("error") or {}).get("details") or []:
        if isinstance(d, dict) and str(d.get("@type", "")).endswith("google.rpc.RetryInfo"):
            m = _DURATION.match(str(d.get("retryDelay", "")))
            if m:
                return float(m.group(1))
    headers = getattr(exc.response, "headers", None)
    value = headers.get("retry-after") if headers is not None else None
    if value:
        value = value.strip()
        if value.replace(".", "", 1).isdigit():
            return float(value)
        try:
            when = parsedate_to_datetime(value)
            return max(0.0, when.timestamp() - time.time())
        except (TypeError, ValueError):
            return None
    return None


def backoff_delay(attempt: int, policy: RetryPolicy, rng: random.Random | None = None) -> float:
    base = min(policy.max_backoff_s, policy.base_delay_s * 2 ** (attempt - 1))
    return base * (1 + (rng or random).uniform(0, policy.jitter))


def call_with_retries(
    fn: Callable[[], R],
    *,
    policy: RetryPolicy,
    error_cls: type[GeminiError],
    op: str,
    sleep: Callable[[float], None] | None = None,
    before_attempt: Callable[[], None] | None = None,
) -> R:
    sleep = sleep or time.sleep
    seen_504 = 0
    for attempt in range(1, policy.max_attempts + 1):
        if before_attempt is not None:
            before_attempt()  # e.g. rate pacer: every attempt counts toward quota
        try:
            return fn()
        except genai_errors.APIError as exc:
            code = exc.code
            msg = f"Gemini {op} failed ({code}): {exc.message}"
            if code not in TRANSIENT_CODES:
                raise error_cls(msg, code=code, transient=False) from exc
            if code == 504:
                seen_504 += 1
                if seen_504 > policy.max_504_retries:
                    raise error_cls(msg, code=code, transient=True) from exc
            if attempt == policy.max_attempts:
                raise error_cls(msg, code=code, transient=True, retry_after=server_retry_delay(exc)) from exc
            server = server_retry_delay(exc)
            if server is not None and server > policy.max_wait_s:
                raise error_cls(f"{msg} (server asked to retry after {server:.0f}s; cap is {policy.max_wait_s:.0f}s)",
                                code=code, transient=True, retry_after=server) from exc
            delay = server if server is not None else backoff_delay(attempt, policy)
            log.warning("gemini retry", extra={"fields": {"op": op, "code": code, "attempt": attempt,
                                                         "sleep_s": round(delay, 2), "server_delay": server is not None}})
            sleep(delay)
        except _NETWORK_ERRORS as exc:
            msg = f"Gemini {op} failed: {type(exc).__name__}: {exc}"
            if attempt == policy.max_attempts:
                raise error_cls(msg, code=None, transient=True) from exc
            delay = backoff_delay(attempt, policy)
            log.warning("gemini retry", extra={"fields": {"op": op, "error": type(exc).__name__, "attempt": attempt,
                                                         "sleep_s": round(delay, 2)}})
            sleep(delay)
        except GeminiError:
            raise
        except Exception as exc:  # SDK/programming errors: retrying would only hide a bug
            raise error_cls(f"Gemini {op} failed unexpectedly: {type(exc).__name__}: {exc}", transient=False) from exc
    raise error_cls(f"Gemini {op} failed", transient=True)  # pragma: no cover


class TextRatePacer:
    """Client-side sliding-window limiter on texts per minute (thread-safe, per process).

    Gemini quotas are per project and may count each text in a batched embed call as one
    request; pacing BEFORE sending avoids burning attempts on 429s. 0 disables pacing."""

    def __init__(self, max_per_minute: int, *, clock: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] | None = None, window_s: float = 60.0):
        import threading

        self.max_per_minute = max_per_minute
        self.window_s = window_s
        self._clock = clock
        self._sleep = sleep or time.sleep
        self._events: list[tuple[float, int]] = []
        self._lock = threading.Lock()
        self.total_wait_s = 0.0

    def acquire(self, n: int) -> float:
        if self.max_per_minute <= 0 or n <= 0:
            return 0.0
        if n > self.max_per_minute:
            raise ValueError(f"batch of {n} texts exceeds the pacing budget of {self.max_per_minute}/min")
        waited = 0.0
        with self._lock:
            while True:
                now = self._clock()
                self._events = [(t, k) for t, k in self._events if now - t < self.window_s]
                used = sum(k for _, k in self._events)
                if used + n <= self.max_per_minute:
                    self._events.append((now, n))
                    break
                # wait until enough of the oldest texts leave the window
                need, freed, wake = used + n - self.max_per_minute, 0, now
                for t, k in self._events:
                    freed += k
                    wake = t + self.window_s
                    if freed >= need:
                        break
                pause = max(0.0, wake - now) + 0.01
                log.info("embedding pacing", extra={"fields": {"wait_s": round(pause, 2), "texts": n}})
                self._sleep(pause)
                waited += pause
        self.total_wait_s += waited
        return waited
