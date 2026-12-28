FROM node:22-slim AS web
WORKDIR /w
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/* \
 && useradd -m -u 1000 user
USER user
ENV HOME=/home/user MOODBOARD_DATA=/home/user/data PYTHONUNBUFFERED=1
# Pinged every 10 min so Render's free plan does not stop the service (moodboard/keepawake.py).
ENV KEEP_AWAKE_URL=https://video-moodboard.onrender.com
WORKDIR /home/user/app
COPY --chown=user backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt
COPY --chown=user backend backend
COPY --chown=user urls.txt .
COPY --chown=user --from=web /w/dist frontend/dist
WORKDIR /home/user/app/backend
EXPOSE 10000
# Library + projects live in the private dataset (BACKUP_REPO); fetched/restored on boot.
CMD python -m moodboard.fetch_library && exec python -m uvicorn moodboard.api:app --host 0.0.0.0 --port ${PORT:-10000}
