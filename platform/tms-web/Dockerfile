FROM node:22-alpine AS build
WORKDIR /app
# TLS-intercept (unknown CA) on this network breaks the registry TLS handshake.
ENV npm_config_strict_ssl=false NODE_TLS_REJECT_UNAUTHORIZED=0
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/next.config.ts ./next.config.ts
EXPOSE 3000
CMD ["npm","start"]
