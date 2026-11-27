FROM mcr.microsoft.com/playwright:v1.65.1-noble
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY *.mjs ./
USER pwuser
EXPOSE 8787
CMD ["node","index.mjs"]
