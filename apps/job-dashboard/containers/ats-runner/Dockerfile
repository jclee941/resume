FROM mcr.microsoft.com/playwright:v1.64.1-noble

RUN apt-get update \
  && apt-get install -y --no-install-recommends fonts-noto-cjk \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY proxy-config.mjs anti-bot.mjs server.mjs ./
COPY adapters ./adapters
RUN chown -R pwuser:pwuser /app

USER pwuser
EXPOSE 8080
ENV NODE_ENV=production
CMD ["node", "server.mjs"]
