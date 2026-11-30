FROM node:22-bookworm-slim AS build

WORKDIR /app

COPY client/package.json client/package-lock.json ./client/
RUN npm ci --prefix client

COPY server/package.json server/package-lock.json ./server/
RUN npm ci --prefix server

COPY client ./client
COPY server ./server
RUN npm run build --prefix client && npm run build --prefix server

FROM node:22-bookworm-slim AS runtime

WORKDIR /app

COPY server/package.json server/package-lock.json ./server/
RUN npm ci --omit=dev --prefix server

COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/client/dist ./client/dist

ENV NODE_ENV=production
ENV PORT=8000
EXPOSE 8000

CMD ["npm", "start", "--prefix", "server"]
