FROM node:22-alpine
WORKDIR /app
COPY src/index.js ./src/index.js
ENV NODE_ENV=production
ENV PORT=9104
EXPOSE 9104
CMD ["node", "src/index.js"]
