# Cellar sandbox image: Debian slim, non-root 10001, Node 22, Python 3 + venv,
# git/rg/curl/jq, pinned Playwright + Chromium shell, fonts, preview static server.
#
# Two stages keep build-only state (apt lists, npm cache, Chromium installer) out
# of the shipped layer. The runtime layer holds Node, Python, the browser and the
# shared libraries Chromium needs — nothing compiles at runtime.
#
# Previews: /workspace/public is served on 8080 by /opt/agentd; the API mints
# signed URLs for the gate in front of it. Chromium flags differ per runtime and
# live in /opt/sandbox/run-browser.sh.
ARG DEBIAN_RELEASE=bookworm
ARG NODE_VERSION=22.20.0
ARG PLAYWRIGHT_VERSION=1.65.1
ARG PNPM_VERSION=9.15.0
ARG UV_VERSION=0.13.12

FROM debian:${DEBIAN_RELEASE}-slim AS build
ARG http_proxy
ARG https_proxy

ARG TARGETARCH
ARG NODE_VERSION
ARG PLAYWRIGHT_VERSION
ARG PNPM_VERSION

ENV DEBIAN_FRONTEND=noninteractive \
    NPM_CONFIG_PREFIX=/opt/node \
    NPM_CONFIG_CACHE=/tmp/npm \
    PLAYWRIGHT_BROWSERS_PATH=/opt/pw \
    PATH=/opt/node/bin:$PATH

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl xz-utils; \
    case "${TARGETARCH}" in \
      amd64) node_arch=x64 ;; \
      arm64) node_arch=arm64 ;; \
      *) echo "unsupported TARGETARCH ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    base="https://nodejs.org/dist/v${NODE_VERSION}"; \
    tarball="node-v${NODE_VERSION}-linux-${node_arch}.tar.xz"; \
    curl -fsSLO "${base}/${tarball}"; \
    curl -fsSL "${base}/SHASUMS256.txt" | grep " ${tarball}\$" | sha256sum -c -; \
    install -d /opt/node; \
    tar -xJf "${tarball}" -C /opt/node --strip-components=1; \
    rm -f "${tarball}"; \
    node --version; npm --version; \
    npm install --global --no-fund --no-audit --omit=dev "playwright@${PLAYWRIGHT_VERSION}" "pnpm@${PNPM_VERSION}"; \
    playwright install --only-shell chromium; \
    rm -rf "${NPM_CONFIG_CACHE}"; \
    chmod -R a+rX /opt/pw /opt/node

FROM debian:${DEBIAN_RELEASE}-slim
ARG http_proxy
ARG https_proxy

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    NODE_ENV=production \
    NODE_PATH=/opt/node/lib/node_modules \
    PATH=/home/.local/bin:/opt/sandbox/bin:/opt/node/bin:$PATH \
    PLAYWRIGHT_BROWSERS_PATH=/opt/pw \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    AGENTD_PORT=8788 \
    AGENTD_PREVIEW_PORT=8080 \
    AGENTD_WORKSPACE=/workspace \
    AGENTD_PUBLIC_DIR=/workspace/public \
    HOME=/tmp \
    XDG_CACHE_HOME=/tmp/.cache \
    TMPDIR=/tmp \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# Runtime packages: tooling, Python, and exactly Chromium's shared-library set.
# The chromium list mirrors Playwright's native deps for debian12; regenerate with
#   npx playwright@<version> install-deps --dry-run chromium
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      ca-certificates curl git jq less ripgrep tini procps tzdata \
      python3 python3-venv python3-pip \
      fonts-dejavu-core fonts-liberation fonts-noto-color-emoji fonts-noto-cjk \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcairo2 \
      libcups2 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0 libnspr4 libnss3 \
      libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 \
      libxfixes3 libxkbcommon0 libxrandr2 \
      libreoffice-writer libreoffice-calc libreoffice-impress; \
    rm -rf /var/lib/apt/lists/*

COPY --from=build /opt/node /opt/node
# `npm install -g` writes here; keep the shipped CLI tree owned by the sandbox uid.
RUN chown -R 10001:10001 /opt/node
COPY --from=build /opt/pw /opt/pw

RUN set -eux; \
    node --version; python3 --version; \
    node -e "require('playwright').chromium.name()" ; \
    find /opt/pw -name chrome-headless-shell -type f | grep -q .

# PEP 668: a sandbox is disposable, let uid 10001 install without venv
# ceremony. The rootfs is read-only, so a plain `pip install` defaults to the
# user tree in $HOME (`user = true`), never the image tree.
RUN set -eux; \
    printf '[global]\nbreak-system-packages = true\nuser = true\n' > /etc/pip.conf; \
    chown -R 10001:10001 /usr/lib/python3 /usr/lib/python3.11 /usr/local/lib /usr/local/bin 2>/dev/null || true

# uv runs installs on the host through the broker; only its client lives here.
ARG UV_VERSION
RUN PIP_USER=0 python3 -m pip install --no-cache-dir uv==${UV_VERSION} && /usr/local/bin/uv --version

# Workhorse libraries ship in the image so every user does not install the same
# wheels into their own home. Python playwright stays out: browser work goes
# through the L2 CDP tools.
RUN set -eux; \
    python3 -m pip install --no-cache-dir \
      numpy==2.3.5 pandas==3.1.2 matplotlib==3.11.2 pillow==13.0.0 fonttools==4.69.1 \
      openpyxl==3.1.5 xlsxwriter==3.3.5 python-pptx==1.0.2 python-docx==1.2.0 \
      pypdf==7.2.0 reportlab==5.1.3 requests==2.34.2 beautifulsoup4==4.13.4 lxml==6.0.2; \
    python3 -c "import numpy, pandas, matplotlib, PIL, fontTools, openpyxl, xlsxwriter, pptx, docx, pypdf, reportlab, requests, bs4, lxml"; \
    python3 -c "import playwright" && exit 1 || true

RUN set -eux; \
    groupadd --gid 10001 agent; \
    useradd --uid 10001 --gid 10001 --create-home --shell /bin/bash agent; \
    # Connector MCP servers run as this second uid so the Agent's shell
    # (10001) cannot read their /proc environ; it holds the tokens. \
    groupadd --gid 10002 connector; \
    useradd --uid 10002 --gid 10002 --no-create-home --shell /usr/sbin/nologin connector; \
    mkdir -p /opt/agentd /opt/sandbox; \
    ln -s /opt/node/lib/node_modules /opt/node_modules

# The tree paths resolve through /slot: sandboxd mounts a per-container slot
# there and only re-points the slot's own links when a warm container is
# claimed. Plain `docker run` without the mount keeps the baked placeholder.
RUN set -eux; \
    mkdir -p /slot/placeholder/task /slot/placeholder/home /slot/placeholder/venv /slot/placeholder/project; \
    ln -s . /slot/placeholder/home/agent; \
    ln -s placeholder/task /slot/task; \
    ln -s placeholder/home /slot/home; \
    ln -s placeholder/venv /slot/venv; \
    ln -s placeholder/project /slot/project; \
    chmod -R 1777 /slot; \
    rm -rf /workspace /home /venv; \
    ln -s /slot/task /task; \
    ln -s /task /workspace; \
    ln -s /slot/home /home; \
    ln -s /slot/project /project; \
    ln -s /slot/venv /venv

COPY --chown=root:root sandbox/agentd/ /opt/agentd/
COPY --chown=root:root sandbox/screenshot.mjs sandbox/print.mjs sandbox/run-browser.sh sandbox/run-browser-container.sh sandbox/run-print.sh sandbox/check-pptx.py sandbox/install-client.mjs /opt/sandbox/
COPY --chown=root:root sandbox/bin/ /opt/sandbox/bin/
RUN chmod 0555 /opt/sandbox/run-browser.sh /opt/sandbox/run-browser-container.sh /opt/sandbox/run-print.sh /opt/sandbox/check-pptx.py /opt/sandbox/install-client.mjs /opt/sandbox/bin/uv /opt/sandbox/bin/pnpm

USER agent
WORKDIR /workspace

EXPOSE 8080 8788 9223
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.AGENTD_PORT||8788)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/opt/agentd/index.mjs"]
