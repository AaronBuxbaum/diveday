-- DRAFT. Makes "a write already in flight" repeatable. ORIGINAL branch only.
-- INTERACTIVE: open psql as the admin role (direct host), then \i this file and leave it open.
-- The next scheduled waiver-seals run waits on these rows. That route has 60 seconds, so in a
-- second terminal, within that time: check the waiting query below, then run 03.
\set ON_ERROR_STOP on
begin;
set local idle_in_transaction_session_timeout = '15min';
do $$ begin
  if (select branch from drill.marker) is distinct from 'A' then
    raise exception 'Not branch A.';
  end if;
end $$;
select count(*) as held from (
  select 1 from waiver_records
  where integrity_hash is not null and integrity_version is not null
  for update
) held;
\echo 'Holding. In the second terminal, one row here means a write is in flight:'
\echo '  select pid, usename from pg_stat_activity where usename = ''drill_writer_a'' and cardinality(pg_blocking_pids(pid)) > 0;'
\echo 'After 03 passes, type ROLLBACK; here, then run 02: newest_check must not have moved.'
