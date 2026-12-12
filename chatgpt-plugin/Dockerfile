FROM node:24-bookworm-slim
WORKDIR /srv/chatgpt-plugin
COPY chatgpt-plugin/package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY marketing/core.js /srv/marketing/core.js
COPY chatgpt-plugin/catalog.mjs chatgpt-plugin/server.mjs ./
ENV HOST=0.0.0.0
USER node
CMD ["node", "server.mjs"]
