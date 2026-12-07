# Build the web app. Node 26 ships without corepack, so pnpm comes from npm,
# pinned to package.json's packageManager.
FROM node:26.14.0-alpine AS web
WORKDIR /app/web
RUN npm install -g pnpm@12.26.0
COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml ./
COPY web/packages/timeclock/package.json ./packages/timeclock/
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm run build

# Build the server, embedding the web build (package web, //go:embed all:dist).
FROM golang:1.27-alpine AS server
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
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

FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=server /app/timeclock-server /timeclock-server
ENV PORT=8080
EXPOSE 8080
CMD ["/timeclock-server"]
