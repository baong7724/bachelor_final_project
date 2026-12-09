FROM golang:1.26-alpine AS build
ENV GOINSECURE=* GOSUMDB=off GOPROXY=direct GOFLAGS= GIT_SSL_NO_VERIFY=true
RUN apk add --no-cache git ca-certificates
WORKDIR /src
COPY tms-platform/go-kernel ./tms-platform/go-kernel
COPY tms-forecast/go.mod tms-forecast/go.sum ./tms-forecast/
RUN cd tms-forecast && go mod download
COPY tms-forecast ./tms-forecast
RUN cd tms-forecast && CGO_ENABLED=0 go build -o /out/forecast ./cmd

FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=build /out/forecast /usr/local/bin/forecast
EXPOSE 8082
ENTRYPOINT ["forecast"]
