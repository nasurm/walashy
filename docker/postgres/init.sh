#!/bin/sh
# Runs once when the Postgres volume is first created.
# Creates the least-privilege runtime role and the test database.
# The migration owner is POSTGRES_USER; the API and worker connect as APP_DB_USER,
# which does not own tables and therefore is subject to row-level security.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_DB_USER}') THEN
    CREATE ROLE ${APP_DB_USER} LOGIN PASSWORD '${APP_DB_PASSWORD}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END \$\$;
CREATE DATABASE ${POSTGRES_DB}_test OWNER ${POSTGRES_USER};
GRANT CONNECT ON DATABASE ${POSTGRES_DB} TO ${APP_DB_USER};
GRANT CONNECT ON DATABASE ${POSTGRES_DB}_test TO ${APP_DB_USER};
SQL
