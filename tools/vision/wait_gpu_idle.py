#!/usr/bin/env python3
"""Cooperative GPU-idle & memory watchdog for shared-host training.

Polls `nvidia-smi` and `/proc/meminfo` until no competing GPU compute process
is active, GPU utilization stays below `--gpu-util-max`, and `MemAvailable`
meets `--min-avail-mem-gb` for `--stable-checks` consecutive readings.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from datetime import datetime


def read_mem_available_gib() -> float:
    try:
        with open("/proc/meminfo", "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("MemAvailable:"):
                    kb = int(line.split()[1])
                    return kb / (1024.0 * 1024.0)
    except OSError:
        pass
    return 999.0


def _parse_mem_mb(mem_str: str) -> float | None:
    s = mem_str.strip().lower().replace("mib", "").replace("mb", "").strip()
    try:
        return float(s)
    except ValueError:
        return None


def query_gpu_state(ignore_pids: set[int], min_competing_mem_mb: float = 1024.0) -> tuple[float, list[str]]:
    util = 0.0
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=10,
        ).strip()
        vals = [float(ln.strip()) for ln in out.splitlines() if ln.strip()]
        util = max(vals) if vals else 0.0
    except Exception:
        return 0.0, []

    competing: list[str] = []
    try:
        apps = subprocess.check_output(
            ["nvidia-smi", "--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=10,
        ).strip()
        for ln in apps.splitlines():
            parts = [p.strip() for p in ln.split(",")]
            if not parts or not parts[0].isdigit():
                continue
            pid = int(parts[0])
            if pid in ignore_pids:
                continue
            name = parts[1] if len(parts) > 1 else "unknown"
            mem = parts[2] if len(parts) > 2 else "?"
            mem_mb = _parse_mem_mb(mem)
            # Ignore tiny desktop/RDP daemons (e.g. gnome-remote-desktop-daemon ~176 MiB)
            if mem_mb is not None and mem_mb < min_competing_mem_mb:
                continue
            if any(k in name.lower() for k in ("gnome-", "xorg", "xwayland", "wayland")):
                continue
            competing.append(f"pid={pid}({name},{mem})")
    except Exception:
        pass
    return util, competing


def main() -> int:
    parser = argparse.ArgumentParser(description="Wait until GPU and host RAM are safely idle")
    parser.add_argument("--gpu-util-max", type=float, default=20.0)
    parser.add_argument("--min-avail-mem-gb", type=float, default=24.0)
    parser.add_argument("--stable-checks", type=int, default=2)
    parser.add_argument("--poll-sec", type=int, default=60)
    parser.add_argument("--ignore-pid", type=int, action="append", default=[])
    parser.add_argument("--min-competing-mem-mb", type=float, default=1024.0)
    parser.add_argument("--once", action="store_true", help="Check once and exit 0 (idle) or 2 (busy)")
    args = parser.parse_args()

    ignore_pids = set(args.ignore_pid) | {os.getpid()}
    streak = 0
    while True:
        util, competing = query_gpu_state(ignore_pids, args.min_competing_mem_mb)
        avail_gib = read_mem_available_gib()
        ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        idle = (util <= args.gpu_util_max) and (not competing) and (avail_gib >= args.min_avail_mem_gb)
        if idle:
            streak += 1
            print(
                f"[gpu-guard {ts}] IDLE ({streak}/{args.stable_checks}) "
                f"util={util:.0f}% avail={avail_gib:.1f}GiB",
                flush=True,
            )
            if args.once or streak >= args.stable_checks:
                return 0
        else:
            streak = 0
            comp_str = " ".join(competing) if competing else "none"
            print(
                f"[gpu-guard {ts}] BUSY util={util:.0f}% avail={avail_gib:.1f}GiB "
                f"competing={comp_str}",
                flush=True,
            )
            if args.once:
                return 2
        time.sleep(max(5, args.poll_sec))


if __name__ == "__main__":
    raise SystemExit(main())
