# One image for both backend processes. The platform picks which one runs:
#   API:          node apps/api/src/cluster.ts       (the default CMD below)
#   Worker:       node apps/worker/src/main.ts
#   Both at once: node apps/worker/src/all-in-one.ts (free hosting, render.yaml)
# Same code, same dependencies, two start commands: they can never be out of
# sync, and there is only one image to build and scan.

FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

# 1) Copy only the package manifests and install. Docker caches this layer,
#    so changing a .ts file does not reinstall every dependency.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY packages/shared/package.json packages/shared/
RUN npm ci --omit=dev \
      --workspace=@medislot/api \
      --workspace=@medislot/worker \
      --workspace=@medislot/shared \
  && npm cache clean --force

# 2) Copy the source. No build step: Node 22 runs the .ts files directly
#    (type stripping), and CI has already type-checked them.
COPY apps/api/src apps/api/src
COPY apps/worker/src apps/worker/src
COPY packages/shared/src packages/shared/src
# SQL migrations, applied as a deploy step with:
#   node apps/api/src/scripts/migrate.ts
COPY db/migrations db/migrations

# Run as the unprivileged "node" user that the base image provides, not root.
USER node

EXPOSE 4000
# cluster.ts runs WEB_CONCURRENCY copies of server.ts (default 1).
CMD ["node", "apps/api/src/cluster.ts"]
