FROM node:22-alpine
WORKDIR /app
COPY src/index.js ./src/index.js
ENV NODE_ENV=production
ENV PORT=9101
ENV REQUEST_TIMEOUT_MS=2000
ENV IMAGE_TAG=good
EXPOSE 9101
CMD ["node", "src/index.js"]
