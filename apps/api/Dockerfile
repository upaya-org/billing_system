# API image: one image runs the HTTP API, the worker and the migration runner
# (the command picks which). Build from the repository root, because npm
# workspaces share the root package-lock.json:
#   docker build -f apps/api/Dockerfile -t billing-api .

# ---- build: compile TypeScript ------------------------------------------------
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
RUN npm ci -w apps/api
COPY apps/api apps/api
RUN npm run build -w apps/api

# ---- deps: production dependencies only ---------------------------------------
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
RUN npm ci -w apps/api --omit=dev && mkdir -p apps/api/node_modules

# ---- runtime ------------------------------------------------------------------
FROM node:24-alpine
ENV NODE_ENV=production
# Plain log lines for log collectors (no colour codes).
ENV NO_COLOR=1
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/apps/api/node_modules apps/api/node_modules
COPY apps/api/package.json apps/api/
COPY apps/api/db apps/api/db
COPY apps/api/templates apps/api/templates
COPY --from=build /app/apps/api/dist apps/api/dist
WORKDIR /app/apps/api
USER node
EXPOSE 3010
CMD ["node", "dist/src/main.js"]
