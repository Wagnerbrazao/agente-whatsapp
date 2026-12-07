# Painel + API + workers (fila de envio e follow-up) em um container.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci
COPY . .
RUN npm run build
ENV NODE_ENV=production
EXPOSE 3100
# aplica as migrações pendentes e sobe o servidor
CMD ["sh", "-c", "npx prisma migrate deploy && npm start"]
