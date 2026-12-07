-- Morsewell database roles.
--
-- Run as the bootstrap PostgreSQL administrator connected to the application
-- database. `scripts/migrate.sh roles` supplies the psql variables. The file is
-- idempotent and is safe to run more than once.
--
--   app_user       runtime role for the Go backend; the migration runner grants
--                  it data-only access to the schema after every migration
--   migrator_user  optional schema-owning role for migrations. When supplied,
--                  existing tables and the public schema are transferred to it
--                  so migrations never need database-admin privileges.

\set ON_ERROR_STOP on

SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'app_user', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
SELECT format('ALTER ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION',
  :'app_user', :'app_password') \gexec

\if :{?migrator_user}
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'migrator_user', :'migrator_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'migrator_user') \gexec
SELECT format('ALTER ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION',
  :'migrator_user', :'migrator_password') \gexec

ALTER SCHEMA public OWNER TO :"migrator_user";
SELECT set_config('morsewell.migrator', :'migrator_user', false);

-- Ownership transfer for an installation adopted from the old AutoMigrate
-- startup path. Fresh installations have no tables at this point.
DO $roles$
DECLARE relation record;
BEGIN
  FOR relation IN
    SELECT c.relname, c.relkind
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'S')
  LOOP
    EXECUTE format('ALTER %s public.%I OWNER TO %I',
      CASE relation.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
      relation.relname, current_setting('morsewell.migrator'));
  END LOOP;
END
$roles$;
\endif
