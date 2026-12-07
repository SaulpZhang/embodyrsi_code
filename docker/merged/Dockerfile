FROM embodyrsi:oracle AS oracle
FROM vllm/vllm-openai:latest
WORKDIR /app
COPY --from=oracle /app/ /app/
COPY --from=oracle /opt/ /opt/
COPY --from=oracle /usr/local/lib/ /usr/local/lib/
COPY --from=oracle /usr/local/bin/python3.11 /usr/local/bin/node /usr/local/bin/
COPY --from=oracle /usr/bin/Xvfb /usr/bin/xauth /usr/bin/xkbcomp /usr/bin/xdpyinfo /usr/bin/xvfb-run /usr/bin/
COPY --from=oracle /usr/share/alsa/ /usr/share/alsa/
COPY --from=oracle /usr/share/fonts/ /usr/share/fonts/
RUN --mount=type=bind,from=oracle,source=/usr/lib/x86_64-linux-gnu,target=/oracle-libs \
    set -eu; dest=/usr/lib/x86_64-linux-gnu; \
    for f in /oracle-libs/*.so*; do b=${f##*/}; if [ -f "$f" ] && [ ! -e "$dest/$b" ] && [ ! -L "$dest/$b" ]; then cp -a "$f" "$dest/"; fi; done; \
    cp -an /oracle-libs/pulseaudio "$dest/"; \
    ln -s python3.11 /usr/local/bin/python; ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm; \
    ldconfig; node -v; python -c 'from alfworld.agents.controller import OracleAgent; from alfworld.env.thor_env import ThorEnv'; \
    /usr/bin/python3 -c 'from importlib.metadata import version; assert version("vllm")=="0.29.0"'; \
    xvfb-run -a xdpyinfo >/dev/null
ENV ALFWORLD_DATA=/opt/alfworld THOR_BIN=/opt/unity/thor-201909061227-Linux64 PATH="/app/node_modules/.bin:${PATH}"
COPY --chmod=755 embody embody-stack /usr/local/bin/
ENTRYPOINT []
CMD ["/bin/bash"]
