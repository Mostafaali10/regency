# Build the server from the monorepo root:
#   docker build -f apps/server/Dockerfile .
FROM node:24-alpine AS build
ENV NODE_OPTIONS="--max-old-space-size=1536"
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile=false
# The trailing ... builds the package together with its workspace dependencies,
# in order. Naming the packages one by one broke as soon as server imported mcp-tools.
RUN pnpm --filter "@regency/server..." build
# The runtime image gets what `deploy` produces: this package, its workspace dependencies and
# production node_modules only. Copying the repository instead shipped apps/web, the agent, the
# tests and every dev dependency into an image that runs one entry point.
# --legacy because the workspace does not inject packages into the store, which pnpm 12 otherwise
# requires before it will deploy.
RUN pnpm --filter @regency/server deploy --prod --legacy /out

FROM node:24-alpine AS run
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /out ./
COPY apps/server/src/db/migrations ./dist/db/migrations
ARG REGENCY_BUILD_SHA
RUN printf '%s' "$REGENCY_BUILD_SHA" > dist/build-revision
EXPOSE 3001
CMD ["node", "dist/index.js"]
