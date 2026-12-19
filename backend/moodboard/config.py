import os
from pathlib import Path
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env")

DATA_DIR = Path(os.getenv("MOODBOARD_DATA", ROOT / "data"))
KEYFRAME_DIR = DATA_DIR / "keyframes"
DB_PATH = DATA_DIR / "moodboard.db"
URLS_FILE = ROOT / "urls.txt"

# Shot detection (PySceneDetect ContentDetector). Changing these invalidates
# the detect stage for every video, which re-runs it and everything after it.
DETECT_THRESHOLD = float(os.getenv("DETECT_THRESHOLD", "27"))
DETECT_MIN_SCENE_SEC = float(os.getenv("DETECT_MIN_SCENE_SEC", "1.0"))
DETECT_MAX_HEIGHT = 360      # low-res stream is plenty for cut detection
KEYFRAME_MAX_HEIGHT = 720    # keyframes feed the tagger, so want more pixels
CLIP_SECONDS = 3.0           # playback window per shot (played via the embed)


for d in (DATA_DIR, KEYFRAME_DIR):
    d.mkdir(parents=True, exist_ok=True)
