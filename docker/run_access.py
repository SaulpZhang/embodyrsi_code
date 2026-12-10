"""Mirror read access to one Docker run for its host UID, including atomic replacements."""
import ctypes as c
import errno
import os
import stat
import struct
import sys

libc = c.CDLL(None, use_errno=True)
acl = c.CDLL("libacl.so.1", use_errno=True)
acl.acl_from_text.restype = c.c_void_p
acl.acl_get_fd.restype = c.c_void_p
header = struct.Struct("iIII")
CREATE, MOVED_TO, ATTRIB = 0x100, 0x80, 0x04
IGNORED, OVERFLOW = 0x8000, 0x4000
flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK


def checked(result):
    if result == -1:
        raise OSError(c.get_errno(), os.strerror(c.get_errno()))
    return result


def grant(fd, mode, uid):
    access = 'r-x' if stat.S_ISDIR(mode) else 'r--'
    owner = stat.filemode(mode)[1:4]
    spec = f'u::{owner},u:{uid}:{access},g::---,m::{access},o::---'
    desired = c.c_void_p(acl.acl_from_text(spec.encode()))
    current = c.c_void_p(acl.acl_get_fd(fd))
    try:
        if not desired or not current:
            raise OSError(c.get_errno(), 'Cannot read run ACL')
        # Setting an ACL emits ATTRIB too. Avoid a self-triggering update loop.
        if acl.acl_cmp(current, desired) != 0:
            checked(acl.acl_set_fd(fd, desired))
    finally:
        if current: acl.acl_free(current)
        if desired: acl.acl_free(desired)


def watch(root, uid):
    notify = checked(libc.inotify_init1(os.O_CLOEXEC))
    folders = {}

    def visit(parent, name, parts=(), rescan=False):
        try:
            mode = os.stat(name, dir_fd=parent, follow_symlinks=False).st_mode
            if not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
                return
            fd = os.open(name, flags, dir_fd=parent)
        except (FileNotFoundError, NotADirectoryError):
            return
        except OSError as exc:
            if exc.errno == errno.ELOOP:  # never follow a link outside this run
                return
            raise
        try:
            info = os.fstat(fd)
            directory = stat.S_ISDIR(info.st_mode)
            if not directory and not (stat.S_ISREG(info.st_mode) and info.st_nlink == 1):
                return
            if info.st_uid == 0 and uid:
                grant(fd, info.st_mode, uid)
            if directory:
                wd = checked(libc.inotify_add_watch(notify, f'/proc/self/fd/{fd}'.encode(),
                                                    CREATE | MOVED_TO | ATTRIB))
                if folders.get(wd) == parts and not rescan:
                    return
                folders[wd] = parts
                for child in os.listdir(fd):
                    visit(fd, child, parts+(child,), rescan)
        finally:
            os.close(fd)

    # Keep only the root open. A full evaluation creates thousands of folders.
    base = os.open(root, flags | os.O_DIRECTORY)
    visit(base, ".")
    while True:
        data = os.read(notify, 65536)
        offset = 0
        while offset < len(data):
            wd, mask, _, length = header.unpack_from(data, offset)
            offset += header.size
            name = data[offset:offset+length].rstrip(b'\0')
            offset += length
            if mask & OVERFLOW:
                visit(base, ".", rescan=True)
            elif mask & IGNORED and wd in folders:
                del folders[wd]
            elif name and wd in folders:
                parent = os.dup(base)
                try:
                    parts = folders[wd]
                    for part in parts:
                        child = os.open(part, flags | os.O_DIRECTORY, dir_fd=parent)
                        os.close(parent)
                        parent = child
                    visit(parent, os.fsdecode(name), parts+(os.fsdecode(name),))
                except (FileNotFoundError, NotADirectoryError):
                    pass  # snapshot removed or renamed while events were queued
                finally:
                    os.close(parent)


if __name__ == '__main__':
    watch(sys.argv[1], int(sys.argv[2]))
