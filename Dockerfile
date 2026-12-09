FROM node:22-slim AS base
WORKDIR /app

# Install production and build dependencies
COPY package.json bun.lock* ./
RUN npm install --no-audit --no-fund

# Copy application source and migrations
COPY . .

# Build frontend Vite bundle
RUN npm run build

ENV NODE_ENV=production
ENV PORT=8080
ENV KHATAPOS_MODE=auto
ENV KHATAPOS_STRICT_CLOUD=false

EXPOSE 8080

CMD ["npx", "tsx", "server.ts"]
