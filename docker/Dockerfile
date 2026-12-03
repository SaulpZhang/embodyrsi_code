FROM node:22-bookworm-slim AS node
FROM python:3.11-slim-bookworm AS runtime
WORKDIR /app
ENV ALFWORLD_DATA=/opt/alfworld PYTHONUNBUFFERED=1 PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends \
    xvfb xauth x11-utils libgl1 libgl1-mesa-dri libglu1-mesa libgtk-3-0 libasound2 \
    libnss3 libxtst6 libxss1 libxcursor1 libxrandr2 libxinerama1 libpulse0 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && pip install --no-cache-dir --no-deps alfworld==0.4.2 && python -c "from alfworld.env.thor_env import ThorEnv"
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
COPY package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund && npm cache clean --force
ENV PATH="/app/node_modules/.bin:${PATH}" HOME=/tmp LIBGL_ALWAYS_SOFTWARE=1 THOR_BIN=/opt/unity/thor-201909061227-Linux64
RUN --mount=type=bind,source=assets/scenes.zip,target=/tmp/scenes.zip \
    python -m zipfile -e /tmp/scenes.zip "$ALFWORLD_DATA"
RUN --mount=type=bind,source=assets/unity.zip,target=/tmp/unity.zip \
    python -m zipfile -e /tmp/unity.zip /opt/unity && chmod +x "$THOR_BIN"
ENTRYPOINT ["xvfb-run","-a","-s","-screen 0 1024x768x24 +extension GLX"]
CMD ["node","--experimental-strip-types","src/main.ts"]
FROM python:3.11-slim-trixie AS toolbox
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends ripgrep fd-find bash && ln -s /usr/bin/fdfind /usr/bin/fd && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=runtime /app/node_modules /node_modules
RUN mkdir -p /work /dev && touch /dev/null && chmod 755 /tmp /var/tmp && chmod 700 /work
FROM runtime AS final
COPY --from=toolbox / /opt/boxes/TASK/
COPY --from=toolbox / /opt/boxes/CTA/
RUN chown 45001:45001 /opt/boxes/TASK/work && chown 45002:45002 /opt/boxes/CTA/work
RUN python -m venv /opt/swan && /opt/swan/bin/pip install --no-cache-dir 'swanlab[dashboard]==0.10.6' && /opt/swan/bin/swanlab watch --help
