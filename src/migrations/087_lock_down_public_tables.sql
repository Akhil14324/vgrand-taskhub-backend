-- Migration: 087_lock_down_public_tables.sql
-- Supabase serves every table in the public schema over its own REST API to anyone who has the project address
-- (roles anon and authenticated). TaskHub never uses that API: the server connects straight to Postgres as the
-- owner of the tables, and the apps only talk to the server. Supabase's Security Advisor flags this as
-- "rls_disabled_in_public" and "sensitive_columns_exposed" (users.password_hash, agent_codes, agent_grants,
-- push_tokens, automation tokens, ...).
--
-- This turns row security on, with no policies, for every public table the server's own role owns (the same
-- pattern migration 083 used for the Google Meet tables). The owner is not subject to row security, so the server
-- keeps full access; the REST roles see nothing. It also takes the REST roles' grants away, now and for tables that
-- later migrations create.
--
-- Nothing here changes a row. Each part reports a problem as a warning and carries on, so this can never stop the
-- server from starting. Warnings in the deploy log start with "[lockdown]".

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT tablename, tableowner
    FROM pg_tables
    WHERE schemaname = 'public' AND rowsecurity = false
  LOOP
    IF t.tableowner <> current_user THEN
      -- Row security on a table the server does not own would lock the server out too, so leave it for a person.
      RAISE WARNING '[lockdown] skipped public.% (owned by %, server runs as %)', t.tablename, t.tableowner, current_user;
      CONTINUE;
    END IF;
    BEGIN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
    EXCEPTION WHEN others THEN
      RAISE WARNING '[lockdown] could not enable row security on public.%: %', t.tablename, SQLERRM;
    END;
  END LOOP;
END $$;

-- The REST roles only exist on Supabase; on plain Postgres (local, Railway) there is nothing to revoke.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    BEGIN
      REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
      REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
    EXCEPTION WHEN others THEN
      RAISE WARNING '[lockdown] could not revoke REST role grants: %', SQLERRM;
    END;
  END IF;
END $$;
