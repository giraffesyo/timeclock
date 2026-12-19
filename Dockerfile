# Build the web app with the package manager pinned in package.json.
FROM node:26.15.0-alpine@sha256:df75aada7d777a1df91caffb68473c444bd6c9704280d878e6d66b4f638a58d3 AS web
WORKDIR /app/web
COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml ./
COPY web/packages/timeclock/package.json ./packages/timeclock/
RUN npm install --global --ignore-scripts "$(node -p 'require("./package.json").packageManager')" \
    && pnpm install --frozen-lockfile --ignore-scripts --no-trust-lockfile
COPY web/ ./
RUN --network=none pnpm run build

# Build the server, embedding the web build (package web, //go:embed all:dist).
FROM golang:1.27.5-alpine@sha256:116c17d8c68fa18fe4d06e6701246279c4640780f2b45d91282fa33b3bc8e3b1 AS server
ENV GOTOOLCHAIN=local
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download && go mod verify
# Keep frontend sources and local build output out of the Go source layer.
# Changes to the app enter only through its compiled assets below.
COPY *.go ./
COPY cmd/ ./cmd/
COPY host/ ./host/
COPY internal/ ./internal/
COPY migrations/ ./migrations/
COPY web/*.go ./web/
COPY --from=web /app/web/dist ./web/dist
RUN CGO_ENABLED=0 go build -o timeclock-server ./cmd/timeclock-server

FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
COPY --from=server /app/timeclock-server /timeclock-server
ENV PORT=8080
EXPOSE 8080
CMD ["/timeclock-server"]
