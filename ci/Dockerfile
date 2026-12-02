ARG BUN_IMAGE=oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b
ARG ENVOY_IMAGE=envoyproxy/envoy:v1.40.2@sha256:8de97e654644827d62afdbf7e1d3dc9fee01a8690d410dd1c63a30dc6b6cecbb
ARG ORIGIN_IMAGE=debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ARG PHP_IMAGE=php:8.6.0-fpm-alpine@sha256:31d659619113bbf45ca69dfb04c7220f095c2b814d58ea373204aaa237eeb2a1
ARG COMPOSER_IMAGE=composer:2.11.3@sha256:5b2137f112f939a92788ceb5e55f54859d9dbf467a44037cf7760bdda949f365

FROM ${ENVOY_IMAGE} AS envoy
FROM ${COMPOSER_IMAGE} AS composer

FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS site-source

COPY bunfig.toml jsconfig.json version.txt /workspace/
COPY core/bun/bootstrap/init.mjs core/bun/bootstrap/path-manager.mjs /workspace/core/bun/bootstrap/
COPY core/bun/src/build.mjs /workspace/core/bun/src/
COPY core/bun/src/internal/ /workspace/core/bun/src/internal/
COPY core/public_html /workspace/core/public_html

ARG SOURCE_DATE_EPOCH

FROM site-source AS site-static

RUN cd /workspace && bun core/bun/src/build.mjs static

FROM site-source AS site

ARG RECAPTCHA_SITE_KEY
RUN cd /workspace && bun core/bun/src/build.mjs full

FROM ${BUN_IMAGE} AS bun-deps

COPY package.json bun.lock /workspace/
RUN --mount=type=cache,target=/root/.bun/install/cache \
  cd /workspace && bun install --frozen-lockfile --ignore-scripts

FROM ${PHP_IMAGE} AS php-runtime

RUN apk add --no-cache --virtual .mbstring-build $PHPIZE_DEPS \
  && docker-php-ext-configure mbstring --disable-mbregex \
  && docker-php-ext-install -j2 mbstring \
  && apk del .mbstring-build

FROM php-runtime AS composer-deps

ENV COMPOSER_ALLOW_SUPERUSER=1 COMPOSER_CACHE_DIR=/var/cache/composer
COPY --from=composer /usr/bin/composer /usr/local/bin/composer
COPY core/php/composer.* /workspace/core/php/

FROM composer-deps AS prod-deps

RUN --mount=type=cache,target=/var/cache/composer,sharing=locked \
  composer --working-dir /workspace/core/php install \
  --no-ansi --no-dev --no-interaction --no-progress --prefer-dist

FROM prod-deps AS prod-autoload

COPY core/php/src /workspace/core/php/src
RUN composer --working-dir /workspace/core/php dump-autoload --no-dev --classmap-authoritative

FROM composer-deps AS dev-deps

RUN --mount=type=cache,target=/var/cache/composer,sharing=locked \
  composer --working-dir /workspace/core/php install \
  --no-ansi --no-interaction --no-progress --prefer-dist

FROM php-runtime AS build

ARG RUN_LINT=true
ARG RUN_TESTS=true

RUN apk add --no-cache libstdc++
COPY --from=bun-deps /usr/local/bin/bun /usr/local/bin/bun
COPY --from=bun-deps /workspace/node_modules /workspace/node_modules
COPY --from=dev-deps /workspace/core/php/vendor /workspace/core/php/vendor
WORKDIR /workspace
COPY .gitignore bunfig.toml jsconfig.json package.json version.txt ./
COPY core/bun core/bun
COPY core/php core/php
COPY core/public_html core/public_html

RUN if [ "${RUN_LINT}" = "true" ]; then bun --bun run lint:all; fi
RUN if [ "${RUN_TESTS}" = "true" ]; then bun --bun run test:all; fi

FROM ${ORIGIN_IMAGE} AS origin
FROM --platform=$BUILDPLATFORM ${ORIGIN_IMAGE} AS origin-debs

ARG TARGETARCH
RUN --mount=from=origin,source=/var/lib/dpkg/status,target=/target-status \
  sed -Ei 's@^URIs: http://deb.debian.org/(.*)@URIs: http://snapshot.debian.org/archive/\1/20261123T000000Z/@' /etc/apt/sources.list.d/debian.sources \
  && rm /etc/apt/apt.conf.d/docker-clean \
  && apt-get -o APT::Architecture="$TARGETARCH" -o Acquire::Check-Valid-Until=false update \
  && apt-get -o APT::Architecture="$TARGETARCH" -o Dir::State::status=/target-status \
    install -y --download-only --no-install-recommends lighttpd tini \
  && rm -rf /var/lib/apt/lists/* /var/cache/apt/*.bin /var/log/apt/*

FROM origin AS frontend

# Preserve the binary and directory timestamps across release epochs.
RUN --mount=from=envoy,source=/usr/local/bin/envoy,target=/envoy \
  install -p /envoy /usr/local/bin/envoy \
  && touch -r /envoy /usr/local/bin

ARG SOURCE_DATE_EPOCH
RUN --mount=from=origin-debs,source=/var/cache/apt/archives,target=/debs \
  dpkg --install /debs/*.deb \
  && rm -rf /var/log/apt/* /var/log/dpkg.log

COPY ci/envoy/envoy.yaml ci/envoy/lighttpd.conf /etc/portfolio/
COPY --chmod=0755 ci/envoy/start.sh /usr/local/bin/portfolio-start

USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/portfolio-start"]

FROM frontend AS runtime-static

COPY --from=site-static /workspace/build/public_html /var/www/public_html
CMD ["/etc/portfolio/lighttpd.conf"]

FROM build AS validated-site

COPY --from=site /workspace/build/public_html /var/www/public_html

FROM frontend AS runtime-envoy

COPY --from=validated-site /var/www/public_html /var/www/public_html
COPY ci/envoy/fastcgi.conf /etc/portfolio/
CMD ["/etc/portfolio/fastcgi.conf"]

FROM php-runtime AS runtime-php

WORKDIR /var/www
RUN cp "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini"
COPY core/php/bootstrap core/php/bootstrap
COPY core/php/language core/php/language
COPY core/php/src core/php/src
COPY --from=prod-autoload /workspace/core/php/vendor core/php/vendor
COPY --from=site /workspace/build/public_html/en/contact/contact-form-submit.php public_html/en/contact/
COPY --from=site /workspace/build/public_html/fr/contact/contact-form-submit.php public_html/fr/contact/
COPY ci/php/container-init.php core/php/bootstrap/
COPY ci/php/pool.conf /usr/local/etc/php-fpm.d/zzz-portfolio.conf

USER 65532:65532
EXPOSE 9000
CMD ["php-fpm", "-F", \
  "-d", "auto_prepend_file=/var/www/core/php/bootstrap/container-init.php", \
  "-d", "variables_order=EGPCS", \
  "-d", "zend.assertions=-1"]
