#!/usr/bin/env python3
"""Free a TCP port held by one of *our own* processes.

Matches by listening-socket inode ownership instead of process name, so this
script can never match the shell wrapper that invoked it.

Usage: python3 .freecode/portclear.py 3000 [3001 ...]
"""
import glob
import os
import signal
import sys
import time


def listening_inodes(ports):
    found = {}
    for table in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            lines = open(table).read().splitlines()[1:]
        except FileNotFoundError:
            continue
        for line in lines:
            parts = line.split()
            if len(parts) < 10 or parts[3] != "0A":
                continue
            try:
                port = int(parts[1].split(":")[1], 16)
            except (IndexError, ValueError):
                continue
            if port in ports:
                found[parts[9]] = port
    return found


def ancestors(pid):
    seen = set()
    while pid and pid not in seen:
        seen.add(pid)
        try:
            stat = open(f"/proc/{pid}/stat").read()
            pid = int(stat.rsplit(")", 1)[1].split()[1])
        except (OSError, IndexError, ValueError):
            break
    return seen


def owners(inodes):
    found = {}
    for fd in glob.glob("/proc/[0-9]*/fd/*"):
        try:
            target = os.readlink(fd)
        except OSError:
            continue
        if not target.startswith("socket:["):
            continue
        inode = target[8:-1]
        if inode in inodes:
            found.setdefault(int(fd.split("/")[2]), set()).add(inodes[inode])
    return found


def main(argv):
    ports = {int(p) for p in argv[1:]}
    if not ports:
        print("no ports given")
        return 2
    inodes = listening_inodes(ports)
    if not inodes:
        print("no listeners found on", sorted(ports))
        return 0
    skip = ancestors(os.getpid())
    killed = 0
    for pid, held in owners(inodes).items():
        if pid in skip:
            continue
        try:
            cmd = open(f"/proc/{pid}/cmdline", "rb").read().replace(b"\0", b" ").decode("utf8", "replace")
        except OSError:
            cmd = "?"
        if "freecode-sandbox" in cmd:
            print("skip sandbox bridge", pid)
            continue
        try:
            os.kill(pid, signal.SIGKILL)
            killed += 1
            print(f"killed pid {pid} holding {sorted(held)} :: {cmd[:70]}")
        except OSError as exc:
            print(f"could not kill {pid}: {exc}")
    time.sleep(0.5)
    remaining = listening_inodes(ports)
    print("killed", killed, "| still listening:", sorted(set(remaining.values())))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
