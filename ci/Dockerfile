ARG BUN_IMAGE=oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645
ARG ORIGIN_IMAGE=debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ARG PHP_IMAGE=php:8.6.0-fpm-alpine@sha256:04449e23e7c3dd2efab51369fae9c52a219567808b4134e434479f8b22b147ae
ARG COMPOSER_IMAGE=composer/composer:2.11.4-bin@sha256:d3e0428ae2845c9a97ffc106720a3eacd8316729f976b760b29c226a84fce6af

FROM ${COMPOSER_IMAGE} AS composer

FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS site-source

WORKDIR /workspace
COPY version.txt ./
COPY core/bun/src core/bun/src
COPY core/public_html core/public_html

ARG SOURCE_DATE_EPOCH
ARG PROJECT_GIT_OID

FROM site-source AS site-static

RUN --network=none bun --no-install core/bun/src/build.mjs static

FROM site-source AS site

ARG RECAPTCHA_SITE_KEY
RUN --network=none bun --no-install core/bun/src/build.mjs full

FROM ${BUN_IMAGE} AS bun-deps

WORKDIR /workspace
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
  bun ci --ignore-scripts

FROM ${PHP_IMAGE} AS php-mbstring-build

RUN apk add --no-cache $PHPIZE_DEPS
RUN --network=none docker-php-ext-configure mbstring --disable-mbregex \
  && docker-php-ext-install -j"$(nproc)" mbstring

FROM ${PHP_IMAGE} AS php-runtime

COPY --from=php-mbstring-build /usr/local/lib/php/extensions/ /usr/local/lib/php/extensions/
COPY --from=php-mbstring-build /usr/local/etc/php/conf.d/docker-php-ext-mbstring.ini /usr/local/etc/php/conf.d/

FROM php-runtime AS composer-deps

ENV COMPOSER_ALLOW_SUPERUSER=1 COMPOSER_CACHE_DIR=/var/cache/composer
COPY --from=composer /composer /usr/local/bin/composer
COPY core/php/composer.* /workspace/core/php/

FROM composer-deps AS prod-deps

RUN --mount=type=cache,target=/var/cache/composer,sharing=locked \
  composer --working-dir /workspace/core/php install \
  --no-ansi --no-dev --no-autoloader --no-interaction --no-progress --prefer-dist

FROM prod-deps AS prod-autoload

COPY core/php/src /workspace/core/php/src
RUN --network=none composer --working-dir /workspace/core/php dump-autoload --no-dev --classmap-authoritative

FROM composer-deps AS dev-deps

RUN --mount=type=cache,target=/var/cache/composer,sharing=locked \
  composer --working-dir /workspace/core/php install \
  --no-ansi --no-interaction --no-progress --prefer-dist

FROM php-runtime AS tools

ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
RUN apk add --no-cache git libstdc++
COPY --from=bun-deps /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /workspace

FROM tools AS build

ARG RUN_LINT=true
ARG RUN_TESTS=true

COPY --from=bun-deps /workspace/node_modules /workspace/node_modules
COPY --from=dev-deps /workspace/core/php/vendor /workspace/core/php/vendor
COPY .gitignore bunfig.toml jsconfig.json package.json version.txt ./
COPY ci/lighttpd ci/lighttpd
COPY core/bun core/bun
COPY core/php core/php
COPY core/public_html core/public_html

RUN --network=none if [ "${RUN_LINT}" = "true" ]; then bun run lint:all; fi
RUN --network=none if [ "${RUN_TESTS}" = "true" ]; then bun run test:all; fi

FROM tools AS ci

RUN apk add --no-cache openjdk21-jre-headless
RUN --network=none --mount=from=build,source=/workspace,target=/workspace,rw \
  bun run build \
  && bun --no-install core/bun/src/build.mjs static build/static \
  && bun run lint:html-validator build/static/public_html

FROM ${ORIGIN_IMAGE} AS origin
FROM --platform=$BUILDPLATFORM ${ORIGIN_IMAGE} AS origin-debs

ARG TARGETARCH
RUN --mount=from=origin,source=/var/lib/dpkg/status,target=/target-status \
  sed -Ei 's@^URIs: http://deb.debian.org/(.*)@URIs: http://snapshot.debian.org/archive/\1/20261123T000000Z/@' /etc/apt/sources.list.d/debian.sources \
  && rm /etc/apt/apt.conf.d/docker-clean \
  && apt-get -o APT::Architecture="$TARGETARCH" -o Acquire::Check-Valid-Until=false update \
  && apt-get -o APT::Architecture="$TARGETARCH" -o Dir::State::status=/target-status \
    install -y --download-only --no-install-recommends lighttpd \
  && rm -rf /var/lib/apt/lists/* /var/cache/apt/*.bin /var/log/apt/*

FROM origin AS origin-files

# ldd includes the architecture's ELF interpreter. Fixed mtimes keep this layer
# reusable across site releases, including when its build cache predates the commit.
RUN --mount=from=origin-debs,source=/var/cache/apt/archives,target=/debs \
  dpkg --install /debs/*.deb \
  && install -d -m 1777 /runtime/tmp \
  && mkdir -p /runtime/var/lib/dpkg \
  && ldd /usr/sbin/lighttpd /usr/lib/lighttpd/mod_accesslog.so \
    /usr/lib/lighttpd/mod_h2.so > /tmp/ldd \
  && grep -oE '/[^ :()]+' /tmp/ldd | sort -u > /tmp/elf-files \
  && xargs -a /tmp/elf-files cp -L --parents -t /runtime \
  && cp -a --parents /etc/nsswitch.conf /etc/os-release /usr/lib/os-release \
    /etc/localtime /usr/share/zoneinfo/Etc/UTC /usr/share/common-licenses /runtime \
  && xargs -a /tmp/elf-files realpath /etc/os-release /etc/localtime \
    | xargs dpkg-query -S | cut -d: -f1 | sort -u > /tmp/packages \
  && xargs -a /tmp/packages dpkg-query -s > /runtime/var/lib/dpkg/status \
  && xargs -a /tmp/packages -I% cp -L --parents /usr/share/doc/%/copyright /runtime \
  && find /runtime -exec touch -h -d @0 {} +

FROM scratch AS frontend

COPY --from=origin-files /runtime /
COPY ci/lighttpd/lighttpd.conf /etc/portfolio/

USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/usr/sbin/lighttpd", "-D", "-f"]

FROM frontend AS runtime-static

COPY --from=site-static /workspace/build/public_html /var/www/public_html
COPY --from=site-static /workspace/build/compressed /var/www/compressed
CMD ["/etc/portfolio/lighttpd.conf"]

FROM frontend AS runtime-full

COPY --from=site /workspace/build/public_html /var/www/public_html
COPY --from=site /workspace/build/compressed /var/www/compressed
COPY --from=site /workspace/build/runtime/contact.json /etc/portfolio/runtime/contact.json
COPY ci/lighttpd/fastcgi.conf /etc/portfolio/
CMD ["/etc/portfolio/fastcgi.conf"]

FROM php-runtime AS php-files

RUN set -eu; \
  ext_dir="$(php -r 'echo ini_get("extension_dir");')"; \
  rm -f /usr/local/etc/php/conf.d/docker-php-ext-sodium.ini "$ext_dir/sodium.so"; \
  install -d -m 1777 /runtime/tmp; \
  ldd /usr/local/sbin/php-fpm "$ext_dir/mbstring.so" \
    | grep -oE '/[^ :()]+' | sort -u > /tmp/elf-files; \
  while IFS= read -r file; do \
    mkdir -p "/runtime$(dirname "$file")"; \
    cp -L "$file" "/runtime$file"; \
  done < /tmp/elf-files; \
  for file in /usr/local/sbin/php-fpm "$ext_dir/mbstring.so" \
    /usr/local/etc/php-fpm.conf /etc/passwd /etc/group \
    /etc/hosts /etc/protocols /etc/services /etc/nsswitch.conf; do \
    [ -e "$file" ] || continue; \
    mkdir -p "/runtime$(dirname "$file")"; \
    cp -a "$file" "/runtime$file"; \
  done; \
  for dir in /usr/local/etc/php-fpm.d /usr/local/etc/php/conf.d \
    /etc/ssl /usr/share/ca-certificates; do \
    [ -d "$dir" ] || continue; \
    mkdir -p "/runtime$(dirname "$dir")"; \
    cp -a "$dir" "/runtime$dir"; \
  done; \
  mkdir -p /runtime/usr/local/etc/php; \
  cp /usr/local/etc/php/php.ini-production /runtime/usr/local/etc/php/php.ini; \
  find /runtime -exec touch -h -d @0 {} +

FROM scratch AS runtime-php

COPY --from=php-files /runtime /
WORKDIR /var/www
COPY core/php/language core/php/language
COPY core/php/src core/php/src
COPY --from=prod-autoload /workspace/core/php/vendor core/php/vendor
COPY --from=site /workspace/build/public_html/contact-form-submit.php public_html/
COPY ci/php/pool.conf /usr/local/etc/php-fpm.d/zzz-portfolio.conf

USER 65532:65532
EXPOSE 9000
STOPSIGNAL SIGQUIT
CMD ["/usr/local/sbin/php-fpm", "-F", \
  "-d", "variables_order=EGPCS", \
  "-d", "expose_php=0", \
  "-d", "zend.assertions=-1", \
  "-d", "opcache.memory_consumption=8", \
  "-d", "opcache.max_accelerated_files=200", \
  "-d", "opcache.interned_strings_buffer=1", \
  "-d", "opcache.validate_timestamps=0"]
