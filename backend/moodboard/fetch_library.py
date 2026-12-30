"""Boot step for hosts that start empty: pull the shot library (db + keyframes) from the private backup dataset."""
import os
import shutil
import sys
import tempfile

from . import config

REPO, TOKEN = os.getenv("BACKUP_REPO", ""), os.getenv("HF_TOKEN", "")
if (config.DATA_DIR / "moodboard.db").exists() or not (REPO and TOKEN):
    sys.exit(0)
from huggingface_hub import snapshot_download

with tempfile.TemporaryDirectory() as tmp:
    snapshot_download(REPO, repo_type="dataset", token=TOKEN, allow_patterns=["library/**"],
                      ignore_patterns=["library/patterns/*"], local_dir=tmp)  # the app fetches those once it is up
    src = os.path.join(tmp, "library")
    for name in os.listdir(src):
        dst = config.DATA_DIR / name
        if dst.exists():
            shutil.rmtree(dst) if dst.is_dir() else dst.unlink()
        shutil.move(os.path.join(src, name), dst)
print("library fetched", flush=True)
