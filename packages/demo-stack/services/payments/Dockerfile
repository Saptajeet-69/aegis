FROM node:22-alpine
WORKDIR /app
COPY src/index.js ./src/index.js
ENV NODE_ENV=production
ENV PORT=9102
ENV PAYMENTS_API_KEY=demo-key
ENV IMAGE_TAG=good
EXPOSE 9102
CMD ["node", "src/index.js"]
