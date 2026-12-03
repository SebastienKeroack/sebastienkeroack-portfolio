# Local Development on Windows

Use Git Bash for every command in this guide. With Docker Desktop running, copy `.env.example` to `.env` if absent and run `docker compose --env-file .env -f ci/docker-compose.yaml up --build` to start the full site at [localhost:8080](http://localhost:8080). The steps below install the tools for running checks directly on Windows.

## 1. Create the local environment file

```bash
[ -f '.env' ] || cp .env.example .env
```

## 2. Update Scoop

```bash
scoop update -a
```

## 3. Install Bun and JavaScript dependencies

```bash
scoop install bun
bun install
```

If you want to update JavaScript dependencies instead:

```bash
bun outdated
bun update --latest
```

## 4. Install PHP and enable required extensions

The installed PHP must satisfy the [Composer runtime requirement](../../core/php/composer.json).

```bash
scoop install php
php --version
pushd "$USERPROFILE/scoop/apps/php/current"
cp php.ini-production php.ini
sed -i 's/^;extension=openssl/extension=openssl/' php.ini
sed -i 's/^;extension=curl/extension=curl/' php.ini
sed -i 's/^;extension=mbstring/extension=mbstring/' php.ini
php --ini
php -m | rg "openssl|curl|mbstring"
popd
```

The last command should show `openssl`, `curl`, and `mbstring`.

## 5. Install Composer and PHP dependencies

```bash
scoop install composer
composer install --working-dir "core/php"
```

If you want to refresh PHP dependencies instead:

```bash
composer update --working-dir "core/php" --no-ansi --prefer-dist
```

## 6. Initialize Infra and install Git hooks

```bash
git submodule update --init --recursive
bash setup.sh development
```

## 7. Validate the setup

```bash
bun run lint:all
bun run test:all
bun run build
```

If all three commands pass, your local environment is ready.
