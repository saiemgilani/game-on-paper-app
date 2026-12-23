"""File-backed worker coordination for expensive game requests."""

import logging
import os
import sys
import time

if sys.platform != "win32":
    try:
        import fcntl
    except ImportError:
        fcntl = None
else:
    fcntl = None

HAS_FLOCK = fcntl is not None
_LIVE_WEIGHT = {"cfb": 6, "nfl": 6}


def lock_exclusive(fd: int, *, blocking: bool) -> None:
    """Callers own the descriptor and release the lock by closing it."""
    if sys.platform == "win32" or fcntl is None:
        raise OSError("flock unavailable")
    fcntl.flock(fd, fcntl.LOCK_EX if blocking else fcntl.LOCK_EX | fcntl.LOCK_NB)


def admit_live(league: str, game_id: int, *, directory: str, budget: int, window: int) -> bool:
    """Whether this host computes one more live game: one it already holds, or room in budget. One file per game,
    its mtime the last time it was admitted; flock'd across workers where there is a flock. A broken backend admits."""
    now = time.time()
    try:
        os.makedirs(directory, exist_ok=True)
        lock = os.open(os.path.join(directory, ".lock"), os.O_CREAT | os.O_RDWR, 0o600)
    except OSError as e:  # never fail a game on an unusable GOP_SLOT_DIR
        logging.getLogger("root").warning(f"live cap off, {directory} unusable: {e}")
        return True
    try:
        if HAS_FLOCK:
            lock_exclusive(lock, blocking=True)
        mine = f"{league}-{game_id}"
        used, held = 0, False
        for name in os.listdir(directory):
            if name.startswith("."):
                continue
            path = os.path.join(directory, name)
            try:
                if now - os.path.getmtime(path) > window:
                    os.remove(path)
                    continue
            except OSError:  # another worker removed it first
                continue
            if name == mine:
                held = True
            else:
                used += _LIVE_WEIGHT.get(name.split("-")[0], 1)
        if not held and used + _LIVE_WEIGHT.get(league, 1) > budget:
            return False
        path = os.path.join(directory, mine)
        with open(path, "a"):
            pass
        os.utime(path, (now, now))
        return True
    except OSError as e:
        logging.getLogger("root").warning(f"live cap off: {e}")
        return True
    finally:
        os.close(lock)  # closing the descriptor releases its lock
