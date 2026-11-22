ARG NODE_IMAGE=node:24-bookworm
FROM ${NODE_IMAGE}

ARG UID=1000
ARG GID=1000

RUN sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources \
 && apt-get update && apt-get install -y --no-install-recommends \
    xvfb xauth dbus dbus-x11 gnome-keyring libsecret-1-0 \
    libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 libxtst6 \
    libatk1.0-0 libatk-bridge2.0-0 libdrm2 libxkbcommon0 libxcomposite1 \
    libxdamage1 libxrandr2 libcups2 libpango-1.0-0 libcairo2 libatspi2.0-0 \
    libx11-xcb1 libxcb-dri3-0 libxcb-randr0 libxcb-shm0 libxcb-xfixes0 \
    fonts-liberation fonts-noto-cjk ca-certificates libnotify4 xdg-utils \
 && rm -rf /var/lib/apt/lists/* \
 && (groupadd -g "$GID" postern 2>/dev/null || true) \
 && (useradd -m -u "$UID" -g "$GID" -s /bin/bash postern 2>/dev/null || true)

ENV HOME=/home/postern
WORKDIR /work
USER postern
