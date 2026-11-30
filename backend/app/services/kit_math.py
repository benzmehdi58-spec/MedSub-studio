"""Analytical animation math & physics curves ported from Pipeline B (`kit.js` & `edit.js`).

Every function is a pure function of timestamp `t` (seconds) or normalized progress `u in [0, 1]`,
guaranteeing deterministic, order-independent rendering at any frame rate (30fps or 60fps).
"""

from __future__ import annotations

import math
from typing import Callable, List, Mapping, Sequence, Tuple


def clamp(x: float, a: float, b: float) -> float:
    """Clamp `x` into `[a, b]`."""
    return a if x < a else (b if x > b else x)


def lerp(a: float, b: float, t: float) -> float:
    """Linearly interpolate between `a` and `b`."""
    return a + (b - a) * t


def prog(t: float, t0: float, t1: float) -> float:
    """Normalized progress `u in [0.0, 1.0]` of `t` inside `[t0, t1]`."""
    if t1 <= t0:
        return 1.0 if t >= t0 else 0.0
    return clamp((t - t0) / (t1 - t0), 0.0, 1.0)


def smoothstep(u: float) -> float:
    """Cubic Hermite smoothstep `3u^2 - 2u^3` for `u in [0, 1]`."""
    u = clamp(u, 0.0, 1.0)
    return u * u * (3.0 - 2.0 * u)


def ease_out_cubic(x: float) -> float:
    """Smooth deceleration curve `1 - (1 - x)^3`."""
    x = clamp(x, 0.0, 1.0)
    return 1.0 - (1.0 - x) ** 3


def ease_in_cubic(x: float) -> float:
    """Smooth acceleration curve `x^3`."""
    x = clamp(x, 0.0, 1.0)
    return x * x * x


def ease_in_out_cubic(x: float) -> float:
    """Symmetric cubic ease-in-out."""
    x = clamp(x, 0.0, 1.0)
    if x < 0.5:
        return 4.0 * x * x * x
    return 1.0 - ((-2.0 * x + 2.0) ** 3) / 2.0


def ease_out_back(x: float, overshoot: float = 1.70158) -> float:
    """Overshoot pop curve used for studio card & word entrances."""
    x = clamp(x, 0.0, 1.0)
    c3 = overshoot + 1.0
    xm1 = x - 1.0
    return 1.0 + c3 * (xm1 ** 3) + overshoot * (xm1 ** 2)


def spring(t: float, freq: float = 9.0, damp: float = 6.0) -> float:
    """Analytical damped harmonic oscillator settling to `1.0` for `t >= 0`."""
    if t <= 0.0:
        return 0.0
    return 1.0 - math.exp(-damp * t) * (
        math.cos(freq * t) + (damp / max(freq, 1e-6)) * math.sin(freq * t)
    )


def kick(t: float, t0: float, dur: float = 0.35, amp: float = 1.0) -> float:
    """Decaying impulse kick `[t0, t0 + dur]` that peaks early and settles to 0."""
    dt = t - t0
    if dt < 0.0 or dt > dur or dur <= 0.0:
        return 0.0
    u = dt / dur
    return amp * math.sin(u * math.pi) * ((1.0 - u) ** 1.6)


def mulberry32(seed: int) -> Callable[[], float]:
    """Deterministic 32-bit PRNG matching Pipeline B's `mulberry32(seed)`."""
    state = seed & 0xFFFFFFFF

    def _next() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & 0xFFFFFFFF
        z = state
        z = ((z ^ (z >> 15)) * (z | 1)) & 0xFFFFFFFF
        z ^= (z + (((z ^ (z >> 7)) * (z | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        res = (z ^ (z >> 14)) & 0xFFFFFFFF
        return res / 4294967296.0

    return _next


def get_face_offset(
    face_track: Sequence[Mapping[str, float]],
    t: float,
    target_cx: float = 540.0,
    target_cy: float = 526.0,
    strength_x: float = 0.70,
    strength_y: float = 0.50,
    max_dx: float = 120.0,
    max_dy: float = 90.0,
) -> Tuple[float, float]:
    """Hermite-interpolated counter-pan offset `(dx, dy)` from 10Hz face trajectory points.

    Ported from Pipeline B (`edits/pixel/comp/assets/edit.js` `getFaceOffset(t)`).
    When the speaker's head drifts right (`x > target_cx`), returns a negative `dx`
    to counter-pan the frame so the speaker stays locked in the upper-center safe zone.
    """
    if not face_track:
        return 0.0, 0.0

    if t <= float(face_track[0]["t"]):
        fx = float(face_track[0]["x"])
        fy = float(face_track[0]["y"])
    elif t >= float(face_track[-1]["t"]):
        fx = float(face_track[-1]["x"])
        fy = float(face_track[-1]["y"])
    else:
        # Binary search or direct 10Hz index lookup
        dt_step = float(face_track[1]["t"]) - float(face_track[0]["t"]) if len(face_track) > 1 else 0.1
        if dt_step > 0:
            idx = int(clamp(math.floor((t - float(face_track[0]["t"])) / dt_step), 0, len(face_track) - 2))
        else:
            idx = 0
        # Refine if non-uniform
        while idx < len(face_track) - 2 and float(face_track[idx + 1]["t"]) < t:
            idx += 1
        while idx > 0 and float(face_track[idx]["t"]) > t:
            idx -= 1

        p0 = face_track[idx]
        p1 = face_track[min(idx + 1, len(face_track) - 1)]
        u = prog(t, float(p0["t"]), float(p1["t"]))
        su = smoothstep(u)
        fx = lerp(float(p0["x"]), float(p1["x"]), su)
        fy = lerp(float(p0["y"]), float(p1["y"]), su)

    dx = clamp((target_cx - fx) * strength_x, -max_dx, max_dx)
    dy = clamp((target_cy - fy) * strength_y, -max_dy, max_dy)
    return dx, dy


def card_envelope(
    t: float,
    t_in: float,
    t_out: float,
    enter_dur: float = 0.34,
    exit_dur: float = 0.24,
) -> Tuple[float, float, float]:
    """Compute `(opacity, scale, translate_y_px)` for a studio card active in `[t_in, t_out]`.

    Uses `ease_out_back` on entrance and `ease_in_cubic` on exit for 60fps broadcast smoothness.
    """
    if t < t_in or t > t_out or t_out <= t_in:
        return 0.0, 0.85, 28.0

    # Entrance phase
    if t < t_in + enter_dur:
        u = prog(t, t_in, t_in + enter_dur)
        opacity = ease_out_cubic(min(1.0, u * 1.35))
        scale = lerp(0.84, 1.0, ease_out_back(u, overshoot=1.55))
        ty = lerp(32.0, 0.0, ease_out_cubic(u))
        return clamp(opacity, 0.0, 1.0), scale, ty

    # Exit phase
    if t > t_out - exit_dur:
        u = prog(t, t_out - exit_dur, t_out)
        inv = 1.0 - ease_in_cubic(u)
        opacity = clamp(inv, 0.0, 1.0)
        scale = lerp(0.92, 1.0, inv)
        ty = lerp(-18.0, 0.0, inv)
        return opacity, scale, ty

    # Subtle breathing float while held
    hold_t = t - (t_in + enter_dur)
    ty = math.sin(hold_t * 2.6) * 2.5
    return 1.0, 1.0, ty
