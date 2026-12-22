# Stage 1 builds the dashboard bundle with the development dependencies (React, esbuild).
FROM node:22-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY scripts/build-web.mjs ./scripts/build-web.mjs
# The dashboard imports a few shared modules from src (the dotenv reader, the handoff envelope, the vault limits).
COPY src ./src
COPY web ./web
RUN node scripts/build-web.mjs

# Stage 2 is the runtime: production dependencies, the server, and only the built bundle.
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src ./src
COPY --from=web /app/src/server/web/dist ./src/server/web/dist
USER node
ENV HOST=0.0.0.0 PORT=8080
EXPOSE 8080
ENTRYPOINT ["node", "src/server/main.mjs"]
