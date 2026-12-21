# Build the server from the monorepo root:
#   docker build -f apps/server/Dockerfile .
# TODO(regency): same as the web image, trim the runtime layer with `pnpm deploy` later.
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile=false
RUN pnpm --filter @regency/protocol build && pnpm --filter @regency/server build

FROM node:22-alpine AS run
RUN corepack enable
WORKDIR /repo
ENV NODE_ENV=production
COPY --from=build /repo ./
EXPOSE 3001
CMD ["node", "apps/server/dist/index.js"]
