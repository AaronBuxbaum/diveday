-- DRAFT. Run ONLY on the restored branch, after 03 has passed on BOTH branches.
-- Connect as the admin role, DIRECT host, database diveday_drill.
--   psql "$DRILL_ADMIN_URL_B" -v confirm=both-branches-fenced -f 04-admit-writer-b.sql
\set ON_ERROR_STOP on
\if :{?confirm}
\else
  \set confirm no
\endif
select :'confirm' = 'both-branches-fenced' as confirmed \gset
\if :confirmed
\else
  \warn 'Pass -v confirm=both-branches-fenced once 03 has passed on both branches.'
  do $$ begin raise exception 'Stopped. Nothing changed.'; end $$;
\endif

begin;
do $$
declare found text;
begin
  select branch into strict found from drill.marker;
  if found <> 'B' then raise exception 'This is branch %, not B. Nothing changed.', found; end if;
  if (select rolcanlogin from pg_roles where rolname = 'drill_writer_a')
     or exists (select 1 from pg_stat_activity where usename = 'drill_writer_a') then
    raise exception 'Writer A is not fenced on this branch. Nothing changed.';
  end if;
end $$;
create role drill_writer_b nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
-- B's build migrates too, so B needs A's ownership. NOLOGIN on A does not affect this.
grant drill_writer_a to drill_writer_b with inherit true, set true;
grant drill_writer_b to current_user with inherit true, set true;
grant connect on database diveday_drill to drill_writer_b;
grant usage on schema drill to drill_writer_b;
grant select on drill.marker to drill_writer_b;
commit;

\echo 'Next, in an interactive psql session on this branch only:'
\echo '  \\password drill_writer_b      (different from A)'
\echo '  alter role drill_writer_b login;'
