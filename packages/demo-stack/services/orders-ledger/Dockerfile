FROM node:22-alpine
WORKDIR /app
RUN apk add --no-cache python3 make g++ sqlite-dev sqlite-libs
RUN npm install --omit=dev better-sqlite3@11.5.0
COPY src/index.js ./src/index.js
ENV NODE_ENV=production
ENV PORT=9205
ENV ORDERS_DB_PATH=/data/orders.sqlite3
VOLUME ["/data"]
EXPOSE 9205
CMD ["node", "src/index.js"]
