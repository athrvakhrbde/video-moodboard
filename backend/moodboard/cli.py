import argparse

from . import config, sources
from .pipeline import Ingest


def main():
    p = argparse.ArgumentParser(prog="moodboard")
    sub = p.add_subparsers(dest="cmd", required=True)
    i = sub.add_parser("ingest", help="run the pipeline over urls.txt (resumable)")
    i.add_argument("--urls", default=str(config.URLS_FILE))
    i.add_argument("--limit-videos", type=int)
    i.add_argument("--limit-seconds", type=float, help="dev aid: only analyse the first N seconds of each video")
    i.add_argument("-v", action="store_true")
    a = p.parse_args()
    urls = sources.read_urls(a.urls)[: a.limit_videos]
    Ingest(limit_seconds=a.limit_seconds).run(urls)


if __name__ == "__main__":
    main()
