# syntax=docker/dockerfile:1
# Build: docker build -t iso8583-sim ./iso8583-sim
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/iso8583-sim ./cmd/iso8583-sim

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/iso8583-sim /iso8583-sim
USER nonroot:nonroot
ENV PORT=8080 ISO_TCP_ADDR=:8583
EXPOSE 8080 8583
ENTRYPOINT ["/iso8583-sim"]
