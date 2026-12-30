# Build the web app from the monorepo root:
#   docker build -f apps/web/Dockerfile .
FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile=false
# The trailing ... builds the package together with its workspace dependencies,
# in order.
ARG REGENCY_BUILD_SHA
RUN pnpm --filter "@regency/web..." build

FROM node:24-alpine AS run
WORKDIR /app
ENV NODE_ENV=production
# Next's standalone output is the app and the files it actually imports, with the monorepo root
# traced so the workspace package comes along. Copying the repository instead shipped every app,
# the tests and the dev dependencies into an image that serves one site.
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static
# Standalone output does not include public/, so every file in it 404s in production: the brand
# logos, the icons, the manifest and the web fonts the pages name in their CSS.
COPY --from=build /repo/apps/web/public ./apps/web/public
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
