# Build context is the repository root; see README.md for the explicit Fly command.
FROM node:26-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/realtime/package.json ./apps/realtime/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/engine/package.json ./packages/engine/package.json
RUN npm ci --workspace=@drawtogether/realtime --omit=dev --ignore-scripts --no-audit --no-fund
COPY apps/realtime/src ./apps/realtime/src
WORKDIR /app/apps/realtime
USER node
EXPOSE 8080
CMD ["node", "src/server.ts"]
