# ── Build Stage ────────────────────────────────────────────────────────────
FROM node:20-slim AS base

# Install Playwright system dependencies + Chromium
RUN apt-get update && apt-get install -y \
    chromium \
    fonts-noto-color-emoji \
    fonts-liberation \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libc6 \
    libcairo2 \
    libcups2 \
    libdbus-1-3 \
    libexpat1 \
    libfontconfig1 \
    libgbm1 \
    libgcc1 \
    libglib2.0-0 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libstdc++6 \
    libx11-6 \
    libx11-xcb1 \
    libxcb1 \
    libxcomposite1 \
    libxcursor1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxi6 \
    libxrandr2 \
    libxrender1 \
    libxss1 \
    libxtst6 \
    xdg-utils \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

# Tell Playwright to use system Chromium (not its own downloaded binary)
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
ENV PLAYWRIGHT_BROWSERS_PATH=0
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium

# Verify chromium is available at the expected path
RUN which chromium || which chromium-browser && echo "Chromium found OK"

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

# Create data/log directories
RUN mkdir -p data/cookies data/sessions data/screenshots uploads logs

EXPOSE 3000

# ── API Image ──────────────────────────────────────────────────────────────
FROM base AS api
CMD ["node", "api/server.js"]

# ── Worker Image ───────────────────────────────────────────────────────────
FROM base AS worker
CMD ["node", "worker/index.js"]
