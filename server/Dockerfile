FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN CGO_ENABLED=0 go test ./... && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /netlog . \
    && mkdir /data && chown 65532:65532 /data

FROM scratch
COPY --from=build /netlog /netlog
COPY --from=build --chown=65532:65532 /data /data
USER 65532:65532
ENTRYPOINT ["/netlog"]
