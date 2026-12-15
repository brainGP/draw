# The realtime service on Fly.io. Build context: apps/realtime (fly deploy from this folder).
FROM node:26-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
# Only ws and @redis/client (no dependencies of their own); no install scripts run.
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund
COPY src ./src
USER node
EXPOSE 8080
CMD ["node", "src/server.ts"]
