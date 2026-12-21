# Build the server from the monorepo root:
#   docker build -f apps/server/Dockerfile .
# TODO(regency): same as the web image, trim the runtime layer with `pnpm deploy` later.
FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile=false
# The trailing ... builds the package together with its workspace dependencies,
# in order. Naming the packages one by one broke as soon as server imported mcp-tools.
RUN pnpm --filter "@regency/server..." build

FROM node:24-alpine AS run
RUN corepack enable
WORKDIR /repo
ENV NODE_ENV=production
COPY --from=build /repo ./
EXPOSE 3001
CMD ["node", "apps/server/dist/index.js"]
