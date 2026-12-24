import argparse
import json

from . import config, sources
from .pipeline import Ingest


def publish(repo: str):
    """Uses your `hf auth login` sign-in. The hosted app picks the videos up on its next restart."""
    from huggingface_hub import get_token

    from . import library, patterns, persist
    persist.TOKEN, persist.REPO = get_token() or "", repo
    if not persist.TOKEN:
        raise SystemExit("Sign in first:  backend/.venv/bin/hf auth login")
    files = sorted(library.ADDED.glob("*.json"))
    stills = sorted(patterns.DIR.glob("*"))
    if not files and not stills:
        raise SystemExit("Nothing to publish: no videos or patterns have been added from the app on this computer.")
    if stills and (warning := patterns._sync(add=stills, message="publish patterns")):
        raise SystemExit("Could not upload the patterns: " + warning)
    if stills:
        print("published", len(stills) // 2, "pattern(s)")
    for f in files:
        vid = json.loads(f.read_text())["video"]["id"]
        library.publish(vid)
        print("published", vid)


def main():
    p = argparse.ArgumentParser(prog="moodboard")
    sub = p.add_subparsers(dest="cmd", required=True)
    i = sub.add_parser("ingest", help="run the pipeline over urls.txt (resumable)")
    i.add_argument("--urls", default=str(config.URLS_FILE))
    i.add_argument("--limit-videos", type=int)
    i.add_argument("--limit-seconds", type=float, help="dev aid: only analyse the first N seconds of each video")
    i.add_argument("-v", action="store_true")
    pub = sub.add_parser("publish", help="send videos and patterns added on this computer to the hosted app's private dataset")
    pub.add_argument("--repo", required=True, help="the BACKUP_REPO dataset, user/name")
    a = p.parse_args()
    if a.cmd == "publish":
        return publish(a.repo)
    urls = sources.read_urls(a.urls)[: a.limit_videos]
    Ingest(limit_seconds=a.limit_seconds).run(urls)


if __name__ == "__main__":
    main()
