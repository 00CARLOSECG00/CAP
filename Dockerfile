FROM node:20-alpine AS base
WORKDIR /usr/src/app

ARG APP_DIR
ENV APP_DIR=${APP_DIR}

COPY ${APP_DIR}/package.json ./
RUN npm install --only=production

COPY ${APP_DIR}/ ./

EXPOSE 3000 4000

CMD ["sh", "-c", "node server.js"]


