FROM golang:1.26-alpine AS build
WORKDIR /src
COPY tms-simulator/go.mod tms-simulator/main.go tms-simulator/synth.go tms-simulator/plant.go ./
RUN go build -o /simulator .
FROM alpine:3.21
COPY --from=build /simulator /simulator
EXPOSE 8090
CMD ["/simulator"]
