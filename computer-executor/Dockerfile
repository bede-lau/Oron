FROM node:24-bookworm-slim
WORKDIR /app
COPY computer-executor/package*.json ./computer-executor/
RUN npm ci --prefix computer-executor --omit=dev --ignore-scripts
COPY computer-executor/*.ts ./computer-executor/
COPY site/lib/oron/computer/ ./site/lib/oron/computer/
USER node
ENV HOST=0.0.0.0
EXPOSE 8787
CMD ["node", "computer-executor/server.ts"]
