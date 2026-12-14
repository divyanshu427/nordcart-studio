#!/bin/bash
# Runs ONCE inside the mysql container, the first time its data volume is empty
# (the official image runs everything in /docker-entrypoint-initdb.d).
# Not executable on purpose: the entrypoint then SOURCES it, which gives us its
# docker_process_sql helper (already connected as root, during initialisation).
#
# Creates the same two users as a local setup (README "MySQL setup"), but for
# host '%' (any container on the compose network) instead of 'localhost':
#   nordcart_migrator  DDL + DML : runs migrations, nothing else uses it
#   nordcart_app       DML only  : the running API cannot CREATE/ALTER/DROP
#
# No `set -u` (or any `set`) here: a sourced script changes the ENTRYPOINT's
# shell. `set -u` made the entrypoint crash on its own "$1" mid-initialisation
# (first CI run); it already runs with `set -eo pipefail`, which is enough.

# The passwords go inside SQL string literals. Allow only characters that need
# no escaping; docker/init-env.sh generates hex passwords, which always qualify.
for name in APP_DB_PASSWORD MIGRATOR_DB_PASSWORD; do
  if [[ ! "${!name:-}" =~ ^[A-Za-z0-9_-]{16,}$ ]]; then
    echo "01-users.sh: $name must be at least 16 characters of [A-Za-z0-9_-]" >&2
    exit 1
  fi
done

docker_process_sql --database=mysql <<-SQL
	CREATE USER 'nordcart_migrator'@'%' IDENTIFIED BY '${MIGRATOR_DB_PASSWORD}';
	GRANT CREATE, ALTER, DROP, INDEX, REFERENCES, SELECT, INSERT, UPDATE, DELETE
	   ON \`${MYSQL_DATABASE}\`.* TO 'nordcart_migrator'@'%';

	CREATE USER 'nordcart_app'@'%' IDENTIFIED BY '${APP_DB_PASSWORD}';
	GRANT SELECT, INSERT, UPDATE, DELETE ON \`${MYSQL_DATABASE}\`.* TO 'nordcart_app'@'%';
SQL

echo "01-users.sh: created nordcart_migrator and nordcart_app on ${MYSQL_DATABASE}"
