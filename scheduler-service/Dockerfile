FROM node:22-alpine
WORKDIR /app
COPY package.json index.mjs ./
ENV NODE_ENV=production
VOLUME ["/app/state"]
EXPOSE 8787
CMD ["node","index.mjs"]
