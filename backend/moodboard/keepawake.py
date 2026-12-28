"""Render's free plan stops a service after 15 minutes without inbound traffic.
Request our own public URL more often than that. The Dockerfile sets KEEP_AWAKE_URL,
so a plain local run does nothing. Set KEEP_AWAKE=0 to switch it off."""
import os
import threading
import time
import urllib.request

EVERY = 10 * 60


def _loop(url):
    while True:
        time.sleep(EVERY)
        try:
            urllib.request.urlopen(url, timeout=60).close()
        except Exception as e:  # a failed ping must never stop the loop
            print(f"keep-awake ping failed: {e}", flush=True)


def start():
    base = os.getenv("KEEP_AWAKE_URL") or os.getenv("RENDER_EXTERNAL_URL")
    if base and os.getenv("KEEP_AWAKE", "1") != "0":
        threading.Thread(target=_loop, args=(base.rstrip("/") + "/api/auth/status",), daemon=True).start()
        print("keep-awake on", flush=True)
