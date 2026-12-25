FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --chown=node:node --from=build /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/dist ./dist
COPY --chown=node:node --from=build /app/apps/import-service/migrations ./apps/import-service/migrations
COPY --chown=node:node --from=build /app/apps/transaction-service/migrations ./apps/transaction-service/migrations
USER node
# The service to run is chosen by `command` in docker-compose.yml.
