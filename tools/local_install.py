"""Serialize local install scripts and publish complete files by atomic replacement."""
import fcntl
import os
import pathlib
import stat
import tempfile


def lock_installation(root):
    # Directory inode is stable while files beneath it are replaced. Process exit
    # releases the advisory lock, including after an interrupted configuration.
    fd = os.open(root, os.O_RDONLY)
    fcntl.flock(fd, fcntl.LOCK_EX)
    return fd


def write_atomic(path, data):
    if path.exists() and path.read_bytes() == data.encode():
        return
    mode = stat.S_IMODE(path.stat().st_mode) if path.exists() else 0o600
    # The temp file starts owner-only and is on the same filesystem as its target.
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.env.tg2dot-', delete=False) as tmp:
        temp_path = pathlib.Path(tmp.name)
        try:
            tmp.write(data.encode())
            tmp.flush()
            os.fsync(tmp.fileno())
            os.fchmod(tmp.fileno(), mode)
            os.replace(temp_path, path)
        finally:
            temp_path.unlink(missing_ok=True)
