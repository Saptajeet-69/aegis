FROM node:22-alpine
WORKDIR /app
COPY src/index.js ./src/index.js
ENV NODE_ENV=production
ENV PORT=9103
ENV DOWNSTREAM_DELAY_PERCENT=0
ENV DOWNSTREAM_SLOW_MS=1200
ENV IMAGE_TAG=good
EXPOSE 9103
CMD ["node", "src/index.js"]
