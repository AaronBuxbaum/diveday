-- DRAFT. Read-only. Run on EACH branch before and after every step; keep the output.
--   psql "$DRILL_ADMIN_URL_FOR_BRANCH" -v trip_id=<uuid> -v event_id=<uuid> -f 02-evidence.sql
-- For event_id before a mark exists, pass 00000000-0000-0000-0000-000000000000.
-- Prints no names, notes, passwords or connection strings.
\set ON_ERROR_STOP on
begin transaction isolation level repeatable read read only;
select branch, current_database() as database, now() as read_at from drill.marker;

\echo '-- Old and new writer: may each log in, and how many sessions are open?'
select r.rolname, r.rolcanlogin, count(a.pid) as sessions
from pg_roles r left join pg_stat_activity a on a.usename = r.rolname
where r.rolname in ('drill_writer_a', 'drill_writer_b')
group by 1, 2 order by 1;

\echo '-- Any other role holding a session here is an unfenced writer until explained.'
select usename, count(*) from pg_stat_activity
where datname = current_database() and pid <> pg_backend_pid()
  and usename not in ('drill_writer_a', 'drill_writer_b')
group by 1 order by 1;

\echo '-- Scheduler fixture: must advance before fencing, must not move after.'
select count(*) as sealed, max(integrity_checked_at) as newest_check,
       min(integrity_checked_at) as oldest_check
from waiver_records where integrity_hash is not null and integrity_version is not null;

\echo '-- Divergence: G0, GA and GB must all differ.'
select id, ends_at, offline_meeting_generation from trips where id = :'trip_id';

\echo '-- Queued mark: zero rows while held for review; exactly one for the fresh B mark.'
select count(*) as stored_marks from roll_call_events where client_event_id = :'event_id';
commit;
