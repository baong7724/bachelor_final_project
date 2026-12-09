FROM golang:1.26-alpine AS build
ENV GOINSECURE=* GOSUMDB=off GOPROXY=direct GOFLAGS= GIT_SSL_NO_VERIFY=true
RUN apk add --no-cache git ca-certificates
WORKDIR /src
COPY tms-platform/go-kernel ./tms-platform/go-kernel
COPY tms-gateway/go.mod tms-gateway/go.sum ./tms-gateway/
RUN cd tms-gateway && go mod download
COPY tms-gateway ./tms-gateway
RUN cd tms-gateway && CGO_ENABLED=0 go build -o /out/gateway ./cmd

FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=build /out/gateway /usr/local/bin/gateway
EXPOSE 8080
ENTRYPOINT ["gateway"]
