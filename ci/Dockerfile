ARG BUN_IMAGE=oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645
ARG ORIGIN_IMAGE=debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ARG PHP_IMAGE=php:8.6.0-fpm-alpine@sha256:04449e23e7c3dd2efab51369fae9c52a219567808b4134e434479f8b22b147ae
ARG COMPOSER_IMAGE=composer/composer:2.11.4-bin@sha256:d3e0428ae2845c9a97ffc106720a3eacd8316729f976b760b29c226a84fce6af

FROM --platform=$BUILDPLATFORM ${COMPOSER_IMAGE} AS composer

FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS bun

ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
WORKDIR /workspace

FROM bun AS site

COPY --link version.txt ./
COPY --link core/bun/src core/bun/src
COPY --link core/public_html core/public_html

ARG SOURCE_DATE_EPOCH
ARG PROJECT_GIT_OID
ARG RECAPTCHA_SITE_KEY
RUN --network=none bun --no-install core/bun/src/build.ts

FROM bun AS bun-deps

RUN --mount=type=bind,source=package.json,target=package.json \
  --mount=type=bind,source=bun.lock,target=bun.lock \
  --mount=type=cache,id=portfolio-bun-install,target=/root/.bun/install/cache,sharing=locked \
  bun ci --ignore-scripts

FROM ${PHP_IMAGE} AS php-mbstring-build

RUN apk add --no-cache $PHPIZE_DEPS
RUN --network=none docker-php-ext-configure mbstring --disable-mbregex \
  && docker-php-ext-install -j"$(nproc)" mbstring

FROM ${PHP_IMAGE} AS php-runtime

COPY --link --from=php-mbstring-build /usr/local/lib/php/extensions/ /usr/local/lib/php/extensions/
COPY --link --from=php-mbstring-build /usr/local/etc/php/conf.d/docker-php-ext-mbstring.ini /usr/local/etc/php/conf.d/

FROM --platform=$BUILDPLATFORM ${PHP_IMAGE} AS composer-deps

ENV COMPOSER_ALLOW_SUPERUSER=1 COMPOSER_CACHE_DIR=/var/cache/composer
COPY --link --from=composer /composer /usr/local/bin/composer

FROM composer-deps AS prod-deps

RUN --mount=type=bind,source=core/php/composer.json,target=/workspace/core/php/composer.json \
  --mount=type=bind,source=core/php/composer.lock,target=/workspace/core/php/composer.lock \
  --mount=type=cache,id=portfolio-composer,target=/var/cache/composer,sharing=locked \
  composer --working-dir /workspace/core/php install \
  --ignore-platform-req=ext-mbstring \
  --no-ansi --no-dev --no-autoloader --no-interaction --no-progress --prefer-dist

FROM prod-deps AS prod-autoload

RUN --network=none \
  --mount=type=bind,source=core/php/composer.json,target=/workspace/core/php/composer.json \
  --mount=type=bind,source=core/php/composer.lock,target=/workspace/core/php/composer.lock \
  --mount=type=bind,source=core/php/src,target=/workspace/core/php/src \
  composer --working-dir /workspace/core/php dump-autoload --no-dev --classmap-authoritative

FROM composer-deps AS dev-deps

RUN --mount=type=bind,source=core/php/composer.json,target=/workspace/core/php/composer.json \
  --mount=type=bind,source=core/php/composer.lock,target=/workspace/core/php/composer.lock \
  --mount=type=cache,id=portfolio-composer,target=/var/cache/composer,sharing=locked \
  composer --working-dir /workspace/core/php install \
  --ignore-platform-req=ext-mbstring \
  --no-ansi --no-interaction --no-progress --prefer-dist

FROM bun AS vnu-runtime

RUN --mount=type=cache,id=portfolio-apk-vnu,target=/var/cache/apk,sharing=locked \
  apk add --cache-dir /var/cache/apk --cache-packages openjdk21-jre-headless

FROM bun AS bun-tools

RUN --mount=type=cache,id=portfolio-apk-git,target=/var/cache/apk,sharing=locked \
  apk add --cache-dir /var/cache/apk --cache-packages git

FROM vnu-runtime AS check-html

RUN --network=none \
  --mount=type=bind,from=bun-deps,source=/workspace/node_modules/vnu-jar,target=/workspace/node_modules/vnu-jar \
  --mount=type=bind,from=site,source=/workspace/build/public_html,target=/workspace/build/public_html \
  --mount=type=bind,source=package.json,target=/workspace/package.json \
  bun run lint:html-validator && touch /ok

FROM bun AS lint-ts

RUN --network=none \
  --mount=type=bind,from=bun-deps,source=/workspace/node_modules,target=/workspace/node_modules \
  --mount=type=bind,source=bunfig.toml,target=/workspace/bunfig.toml \
  --mount=type=bind,source=tsconfig.json,target=/workspace/tsconfig.json \
  --mount=type=bind,source=tsconfig.base.json,target=/workspace/tsconfig.base.json \
  --mount=type=bind,source=tsconfig.bun.json,target=/workspace/tsconfig.bun.json \
  --mount=type=bind,source=tsconfig.browser.json,target=/workspace/tsconfig.browser.json \
  --mount=type=bind,source=package.json,target=/workspace/package.json \
  --mount=type=bind,source=core/bun,target=/workspace/core/bun \
  --mount=type=bind,source=core/public_html/assets/scripts,target=/workspace/core/public_html/assets/scripts \
  bun run --parallel --no-exit-on-error lint:bun lint:typecheck && touch /ok

FROM bun AS lint-style

RUN --network=none \
  --mount=type=bind,from=bun-deps,source=/workspace/node_modules,target=/workspace/node_modules \
  --mount=type=bind,source=.gitignore,target=/workspace/.gitignore \
  --mount=type=bind,source=package.json,target=/workspace/package.json \
  --mount=type=bind,source=core/bun/.stylelintrc.yaml,target=/workspace/core/bun/.stylelintrc.yaml \
  --mount=type=bind,source=core/public_html/assets/styles,target=/workspace/core/public_html/assets/styles \
  bun run lint:stylelint && touch /ok

FROM bun AS lint-fmt

RUN --network=none \
  --mount=type=bind,from=bun-deps,source=/workspace/node_modules,target=/workspace/node_modules \
  --mount=type=bind,source=.editorconfig,target=/workspace/.editorconfig \
  --mount=type=bind,source=bunfig.toml,target=/workspace/bunfig.toml \
  --mount=type=bind,source=tsconfig.json,target=/workspace/tsconfig.json \
  --mount=type=bind,source=tsconfig.base.json,target=/workspace/tsconfig.base.json \
  --mount=type=bind,source=tsconfig.bun.json,target=/workspace/tsconfig.bun.json \
  --mount=type=bind,source=tsconfig.browser.json,target=/workspace/tsconfig.browser.json \
  --mount=type=bind,source=package.json,target=/workspace/package.json \
  --mount=type=bind,source=core/bun,target=/workspace/core/bun \
  --mount=type=bind,source=core/php,target=/workspace/core/php \
  --mount=type=bind,source=core/public_html,target=/workspace/core/public_html \
  bun run lint:prettier && touch /ok

FROM bun-tools AS test-bun

RUN --network=none \
  --mount=type=bind,from=bun-deps,source=/workspace/node_modules,target=/workspace/node_modules \
  --mount=type=bind,source=bunfig.toml,target=/workspace/bunfig.toml \
  --mount=type=bind,source=tsconfig.base.json,target=/workspace/tsconfig.base.json \
  --mount=type=bind,source=package.json,target=/workspace/package.json \
  --mount=type=bind,source=version.txt,target=/workspace/version.txt \
  --mount=type=bind,source=ci/lighttpd,target=/workspace/ci/lighttpd \
  --mount=type=bind,source=core/bun,target=/workspace/core/bun \
  --mount=type=bind,source=core/public_html,target=/workspace/core/public_html \
  --mount=type=tmpfs,target=/workspace/.cache \
  --mount=type=tmpfs,target=/tmp \
  bun run test:bun && touch /ok

FROM php-runtime AS check-php

WORKDIR /workspace
RUN --network=none \
  --mount=type=bind,from=dev-deps,source=/workspace/core/php/vendor,target=/workspace/core/php/vendor,rw \
  --mount=type=bind,source=core/php/composer.json,target=/workspace/core/php/composer.json \
  --mount=type=bind,source=core/php/phpcs.xml,target=/workspace/core/php/phpcs.xml \
  --mount=type=bind,source=core/php/phpunit.xml,target=/workspace/core/php/phpunit.xml \
  --mount=type=bind,source=core/php/language,target=/workspace/core/php/language \
  --mount=type=bind,source=core/php/src,target=/workspace/core/php/src \
  --mount=type=bind,source=core/php/test,target=/workspace/core/php/test \
  --mount=type=bind,source=core/public_html/contact-form-submit.php,target=/workspace/core/public_html/contact-form-submit.php \
  php core/php/vendor/bin/phpcs --standard=core/php/phpcs.xml \
  && php core/php/vendor/bin/pest --configuration=core/php/phpunit.xml --colors=always --test-directory=test \
  && touch /ok

FROM scratch AS ci

COPY --from=check-html /ok /check-html
COPY --from=lint-ts /ok /lint-ts
COPY --from=lint-style /ok /lint-style
COPY --from=lint-fmt /ok /lint-fmt
COPY --from=test-bun /ok /test-bun
COPY --from=check-php /ok /check-php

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

FROM scratch AS runtime-frontend

COPY --link --from=origin-files /runtime /
COPY --link ci/lighttpd/lighttpd.conf /etc/portfolio/
COPY --link --from=site /workspace/build/public_html /var/www/public_html
COPY --link --from=site /workspace/build/compressed /var/www/compressed
COPY --link --from=site /workspace/build/runtime/contact.json /etc/portfolio/runtime/contact.json

USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/usr/sbin/lighttpd", "-D", "-f"]
CMD ["/etc/portfolio/lighttpd.conf"]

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

FROM scratch AS runtime-backend

COPY --link --from=php-files /runtime /
WORKDIR /var/www
COPY --link core/php/language core/php/language
COPY --link core/php/src core/php/src
COPY --link --from=prod-autoload /workspace/core/php/vendor core/php/vendor
COPY --link --from=site /workspace/build/public_html/contact-form-submit.php public_html/
COPY --link ci/php/pool.conf /usr/local/etc/php-fpm.d/zzz-portfolio.conf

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
