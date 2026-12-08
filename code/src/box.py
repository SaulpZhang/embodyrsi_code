"""Run a single Pi tool with a private root, uid and empty network access."""
import ctypes as C, os, resource, signal, sys
role = sys.argv[1]
uid = int(os.environ.get("EMBODY_UID_BASE",45001)) + {"TASK":0, "CTA":1}[role]
root = os.path.join(os.environ.get("EMBODY_BOX_ROOT","/opt/boxes"), role)
lib = C.CDLL("libseccomp.so.2")
lib.seccomp_init.restype = C.c_void_p
lib.seccomp_syscall_resolve_name.argtypes = [C.c_char_p]
ctx = C.c_void_p(lib.seccomp_init(0x7fff0000))
if not ctx: raise RuntimeError("seccomp unavailable")
for name in """socket connect bind listen accept accept4 ptrace process_vm_readv process_vm_writev
pidfd_getfd pidfd_send_signal io_uring_setup io_uring_enter io_uring_register mount unshare setns
keyctl add_key request_key bpf perf_event_open shmget shmat msgget semget open_by_handle_at""".split():
    n = lib.seccomp_syscall_resolve_name(name.encode())
    if n < 0 or lib.seccomp_rule_add(ctx, 0x50001, n, 0): raise RuntimeError(name)
def cleanup():
    for p in os.scandir("/proc"):
        try:
            if p.name.isdigit() and p.stat().st_uid == uid: os.kill(int(p.name),signal.SIGKILL)
        except ProcessLookupError: pass
        except FileNotFoundError: pass
pid=os.fork()
if pid:
    try:
        status=os.waitpid(pid,0)[1]
    finally:
        cleanup()
    sys.exit(os.waitstatus_to_exitcode(status))
os.chroot(root)
os.chdir("/work")
os.setgroups([])
os.setgid(uid)
os.setuid(uid)
os.umask(0o077)
resource.setrlimit(resource.RLIMIT_NPROC,(96,96))
resource.setrlimit(resource.RLIMIT_FSIZE,(16<<20,16<<20))
resource.setrlimit(resource.RLIMIT_CORE,(0,0))
if C.CDLL(None).prctl(38,1,0,0,0) or lib.seccomp_load(ctx): raise RuntimeError("sandbox failed")
os.execve("/usr/local/bin/node",["node","--input-type=module","-e",sys.argv[2]],
    dict(HOME="/work",PATH="/node_modules/.bin:/usr/local/bin:/usr/bin:/bin",TMPDIR="/work",LANG="C.UTF-8",PI_OFFLINE="1"))
