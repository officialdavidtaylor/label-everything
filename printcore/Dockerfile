FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json frontend/package.json
RUN npm ci --workspaces=false --omit=dev --ignore-scripts --no-audit --no-fund
COPY contracts/print.ts contracts/print.ts
COPY printcore/src printcore/src
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["node", "--experimental-strip-types", "printcore/src/main.ts"]
