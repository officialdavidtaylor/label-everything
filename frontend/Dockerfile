FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json frontend/package.json
RUN npm ci --no-audit --no-fund
COPY contracts/print.ts contracts/print.ts
COPY frontend frontend
RUN npm run build

FROM nginx:1.28-alpine
COPY frontend/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/frontend/dist/ /srv/labels/app/
USER 101:101
EXPOSE 8081
ENTRYPOINT ["nginx", "-g", "daemon off;"]
