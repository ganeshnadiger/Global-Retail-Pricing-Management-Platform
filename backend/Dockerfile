# syntax=docker/dockerfile:1.7

# ==============================================================================
# Stage 1: Builder — Install pinned Python 3.12 dependencies into an isolated venv
# ==============================================================================
FROM python:3.12-slim AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /build

RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential \
        libpq-dev \
    && rm -rf /var/lib/apt/lists/*

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt ./
RUN pip install --upgrade pip \
    && pip install -r requirements.txt

# ==============================================================================
# Stage 2: Runtime — Minimal non-root Python 3.12 image with healthcheck
# ==============================================================================
FROM python:3.12-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/venv/bin:$PATH" \
    UPLOAD_TEMP_DIR="/tmp/pricing_uploads"

WORKDIR /app

# Install minimal runtime shared libraries required by PostgreSQL drivers
RUN apt-get update && apt-get install -y --no-install-recommends \
        libpq5 \
    && rm -rf /var/lib/apt/lists/*

# Create a dedicated non-root system user and upload spool directory
RUN groupadd --gid 10001 appgroup \
    && useradd --uid 10001 --gid appgroup --shell /usr/sbin/nologin --create-home appuser \
    && mkdir -p /tmp/pricing_uploads \
    && chown -R appuser:appgroup /app /tmp/pricing_uploads

# Copy pre-built virtual environment from builder
COPY --from=builder --chown=appuser:appgroup /opt/venv /opt/venv

# Copy application source, test suite, and config
COPY --chown=appuser:appgroup requirements.txt pytest.ini ./
COPY --chown=appuser:appgroup app ./app
COPY --chown=appuser:appgroup tests ./tests

USER appuser

EXPOSE 8000

HEALTHCHECK --interval=20s --timeout=5s --start-period=15s --retries=3 \
    CMD python -c "import sys, urllib.request; resp = urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4); sys.exit(0 if resp.status == 200 else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
