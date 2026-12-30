FROM golang:1.25-alpine AS build
WORKDIR /src
COPY api/ ./api/
RUN cd api && CGO_ENABLED=0 go build -o /out/server ./cmd/server \
    && CGO_ENABLED=0 go build -o /out/migrate ./cmd/migrate

FROM alpine:3.21
RUN adduser -D -H -u 10001 peo && apk add --no-cache ca-certificates
WORKDIR /app
COPY --from=build /out/server /usr/local/bin/server
COPY --from=build /out/migrate /usr/local/bin/migrate
COPY api/migrations/ ./migrations/
ENV MIGRATIONS_DIR=/app/migrations
USER peo
EXPOSE 8080
CMD ["sh", "-c", "/usr/local/bin/migrate up && exec /usr/local/bin/server"]
