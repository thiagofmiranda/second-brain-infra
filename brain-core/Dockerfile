# brain-core: MCP server (Streamable HTTP) with bge-m3 on CPU.
# Build: docker build -t brain-core ./brain-core
FROM python:3.12-slim AS build
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --extra embeddings --no-install-project
COPY src ./src
RUN uv sync --frozen --no-dev --extra embeddings

FROM python:3.12-slim
# git commits captures and checkpoints; git-crypt and ssh let the vault-sync
# service pull and push an encrypted vault.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git git-crypt openssh-client ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && git config --system safe.directory '*'     && useradd --uid 1000 --create-home --home-dir /home/brain brain
# ssh refuses to run for a uid with no passwd entry; uid 1000 is the usual
# first user on the host. For another PUID, rebuild with a matching user.
COPY --from=build /app /app
COPY docker/vault-sync.sh /usr/local/bin/vault-sync
RUN chmod 755 /usr/local/bin/vault-sync
ENV PATH=/app/.venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    HOME=/tmp \
    HF_HOME=/models \
    SECOND_BRAIN_INDEX_DIR=/data \
    SECOND_BRAIN_DEVICE=cpu
# Mount the vault at /vault, a volume for the index at /data and one for the model at /models.
VOLUME ["/data", "/models"]
EXPOSE 8710
CMD ["brain-core", "--vault", "personal", "--vault-path", "/vault", "serve", "--host", "0.0.0.0", "--port", "8710"]
