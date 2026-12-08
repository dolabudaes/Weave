FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 APP_ENV=production WEAVE_DATA_DIR=/data
WORKDIR /app
COPY apps/api/requirements.txt apps/api/requirements.txt
RUN pip install --no-cache-dir -r apps/api/requirements.txt \
    && groupadd --gid 10001 weave \
    && useradd --uid 10001 --gid weave --no-create-home weave \
    && install -d -o weave -g weave /data /deletions

COPY apps/api/app apps/api/app
COPY docs/privacy.md docs/terms.md docs/
USER weave
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["python", "-c", "from urllib.request import urlopen; urlopen('http://127.0.0.1:8000/healthz', timeout=3).close()"]
CMD ["uvicorn", "app.main:app", "--app-dir", "apps/api", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-access-log"]
