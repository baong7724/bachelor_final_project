FROM golang:1.26-alpine AS build
ENV GOINSECURE=* GOSUMDB=off GOPROXY=direct GOFLAGS= GIT_SSL_NO_VERIFY=true
RUN apk add --no-cache git ca-certificates
WORKDIR /src
COPY tms-platform/go-kernel ./tms-platform/go-kernel
COPY tms-reporting/go.mod tms-reporting/go.sum ./tms-reporting/
RUN cd tms-reporting && go mod download
COPY tms-reporting ./tms-reporting
RUN cd tms-reporting && CGO_ENABLED=0 go build -o /out/reporting ./cmd
FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=build /out/reporting /usr/local/bin/reporting
EXPOSE 8083
ENTRYPOINT ["reporting"]
