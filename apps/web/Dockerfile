# Build the web app from the monorepo root:
#   docker build -f apps/web/Dockerfile .
# TODO(regency): the image copies the whole repo and keeps the workspace install; trim it with
# `pnpm deploy` once the deploy layout is settled. Not built in CI yet.
FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile=false
# The trailing ... builds the package together with its workspace dependencies,
# in order.
RUN pnpm --filter "@regency/web..." build

FROM node:24-alpine AS run
RUN corepack enable
WORKDIR /repo
ENV NODE_ENV=production
COPY --from=build /repo ./
EXPOSE 3000
CMD ["pnpm", "--filter", "@regency/web", "start"]
