# Build context is the repository root (see docker-compose.yml).
FROM node:24-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm ci -w packages/shared -w apps/web --include-workspace-root
RUN npm run build -w packages/shared && npm run build -w apps/web

FROM nginx:1.27-alpine
# The official image runs envsubst on *.template files at start-up.
COPY apps/web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 80
