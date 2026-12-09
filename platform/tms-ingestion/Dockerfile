FROM golang:1.26-alpine AS build
ENV GOINSECURE=* GOSUMDB=off GOPROXY=direct GOFLAGS= GIT_SSL_NO_VERIFY=true
RUN apk add --no-cache git ca-certificates
WORKDIR /src
COPY tms-platform/go-kernel ./tms-platform/go-kernel
COPY tms-ingestion/go.mod tms-ingestion/go.sum ./tms-ingestion/
RUN cd tms-ingestion && go mod download
COPY tms-ingestion ./tms-ingestion
RUN cd tms-ingestion && CGO_ENABLED=0 go build -o /out/ingestion ./cmd

FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=build /out/ingestion /usr/local/bin/ingestion
EXPOSE 8081
ENTRYPOINT ["ingestion"]
