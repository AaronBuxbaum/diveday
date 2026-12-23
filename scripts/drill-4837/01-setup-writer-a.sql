-- DRAFT. Run once, on the isolated Neon project's original branch, BEFORE deploying A.
-- Connect as the Neon admin role, DIRECT host (no -pooler), to the default database.
--   psql "$DRILL_ADMIN_URL" -f 01-setup-writer-a.sql
--
-- A owns its own database and nothing else, because the production build migrates with the same
-- role the app writes with (scripts/vercel-build.mjs), so a plain read/write role cannot build.
\set ON_ERROR_STOP on
\if :{?writer_a_password}
  \warn 'Do not pass a password on the command line. Set it with \\password after this script.'
  do $$ begin raise exception 'Stopped. Nothing changed.'; end $$;
\endif

select current_setting('server_version_num')::int >= 160000 as pg16 \gset
\if :pg16
\else
  \warn 'This draft uses PostgreSQL 16 grant options. Stop and review.'
  do $$ begin raise exception 'Stopped. Nothing changed.'; end $$;
\endif

create role drill_writer_a nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
-- Lets the admin own-check, read evidence and end A's sessions. A gains nothing from it.
grant drill_writer_a to current_user with inherit true, set true;
create database diveday_drill owner drill_writer_a;
revoke connect, temporary on database diveday_drill from public;
grant connect on database diveday_drill to current_user;

\connect diveday_drill
-- Which branch is this? Every later script checks it before changing anything.
create schema drill;
create table drill.marker (one boolean primary key default true check (one), branch text not null);
insert into drill.marker (branch) values ('A');
grant usage on schema drill to drill_writer_a;
grant select on drill.marker to drill_writer_a;

\echo 'Next, in an interactive psql session (never on a command line):'
\echo '  \\password drill_writer_a'
\echo '  alter role drill_writer_a login;'
