#!/bin/bash
set -euo pipefail

apt-get update -qq
apt-get install -y --no-install-recommends python3 udev xvfb xauth dbus dbus-x11 gnome-keyring libsecret-1-0 libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 libxtst6 \
  libatk1.0-0 libatk-bridge2.0-0 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxrandr2 libcups2 \
  libpango-1.0-0 libcairo2 libatspi2.0-0 libx11-xcb1 libxcb-dri3-0 libxcb-randr0 libxcb-shm0 libxcb-xfixes0 fonts-liberation fonts-noto-cjk libnotify4 xdg-utils ca-certificates
getent group postern-ci >/dev/null || groupadd postern-ci
id postern-ci >/dev/null 2>&1 || useradd -m -g postern-ci -s /bin/bash postern-ci
chown -R postern-ci:postern-ci "$CI_PROJECT_DIR"
