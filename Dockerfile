FROM node:20-alpine
WORKDIR /app
COPY . .
ENV PORT=8080
ENV NO_OPEN=1
EXPOSE 8080
CMD ["node", "server.mjs"]