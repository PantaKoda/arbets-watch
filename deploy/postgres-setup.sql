-- ArbetsWatch: one-time setup of the pipeline's role and schema in Postgres (for example the owner's self-hosted
-- Supabase). Run it once, as the "postgres" role, e.g. in Supabase Studio's SQL editor, after replacing the password
-- below with a long random one (it goes into ARBETSWATCH_PG on the server, nowhere else). See docs/pipeline.md,
-- "Setting up Postgres".
--
-- What it does:
--   * a login role that owns one schema and can do nothing else: not a superuser, can't create roles or databases;
--   * that schema, which Supabase's APIs don't expose (PostgREST only serves the schemas in PGRST_DB_SCHEMAS) and which
--     the API roles anon, authenticated and service_role can't even look into;
--   * the server creates its own tables in that schema at start-up (numbered migrations).
-- Works on Postgres 15 and 17 (the two versions self-hosted Supabase ships).

BEGIN;

CREATE ROLE arbetswatch_app
    LOGIN PASSWORD 'replace-with-a-long-random-password'
    NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS
    CONNECTION LIMIT 20;

-- Making a role a schema's owner needs membership in it: taken for this script only and given back at the end.
GRANT arbetswatch_app TO CURRENT_USER;
CREATE SCHEMA arbetswatch AUTHORIZATION arbetswatch_app;

REVOKE ALL ON SCHEMA arbetswatch FROM PUBLIC;
DO $$
DECLARE
    api_role text;
BEGIN
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
            EXECUTE format('REVOKE ALL ON SCHEMA arbetswatch FROM %I', api_role);
        END IF;
    END LOOP;
END
$$;

-- The role only ever works in its schema.
ALTER ROLE arbetswatch_app SET search_path = arbetswatch;

REVOKE arbetswatch_app FROM CURRENT_USER;

COMMIT;
