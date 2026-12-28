FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app/hub
COPY pyproject.toml ./
COPY --chown=10001:10001 src ./src
RUN pip install --no-cache-dir -e . \
    && mkdir -p /app/data \
    && chown 10001:10001 /app/data

USER 10001:10001
EXPOSE 8000
CMD ["python", "-m", "uvicorn", "beocontrol.main:app", "--host", "0.0.0.0", "--port", "8000"]
