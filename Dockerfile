# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS builder
COPY . .
RUN npm run build

# One-shot tooling image: migrations and maintenance scripts (has tsx + sources).
FROM deps AS tools
COPY package.json tsconfig.json ./
COPY scripts ./scripts
COPY drizzle ./drizzle
COPY src/server ./src/server
CMD ["npm", "run", "db:migrate:container"]

# Background worker: runs import jobs. Needs the full source (tsx) and the react-server
# condition so `import "server-only"` resolves to the empty module outside Next.
FROM deps AS worker
ENV NODE_OPTIONS=--conditions=react-server
COPY package.json tsconfig.json ./
COPY src ./src
CMD ["npx", "tsx", "src/worker/index.ts"]

FROM base AS runner
ENV NODE_ENV=production
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public
USER node
EXPOSE 3000
ENV PORT=3000 HOSTNAME=0.0.0.0
CMD ["node", "server.js"]
