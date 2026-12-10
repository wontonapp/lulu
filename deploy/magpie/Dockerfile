# Smokescreen egress proxy, built from a pinned upstream commit with the
# source tarball hash checked first. MIT (see README); vendored deps are only
# in the builder. No local binary is committed.
FROM golang@sha256:d4c4845f5d60c6a974c6000ce58ae079328d03ab7f721a0734277e69905473e5 AS build
ARG COMMIT
ARG SHA256
ARG http_proxy
ARG https_proxy
RUN apk add --no-cache curl \
 && curl -fsSL --max-time 120 --retry 3 -o /tmp/src.tgz "https://github.com/stripe/smokescreen/archive/${COMMIT}.tar.gz" \
 && echo "${SHA256}  /tmp/src.tgz" | sha256sum -c - \
 && mkdir /src \
 && tar xzf /tmp/src.tgz --strip-components=1 -C /src
WORKDIR /src
RUN CGO_ENABLED=0 go build -trimpath -mod=vendor -o /out/smokescreen .

FROM alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
ARG http_proxy
ARG https_proxy
RUN apk add --no-cache ca-certificates
COPY --from=build /out/smokescreen /usr/local/bin/smokescreen
ENTRYPOINT ["/usr/local/bin/smokescreen"]
