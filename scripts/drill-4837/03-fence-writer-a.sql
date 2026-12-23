-- DRAFT. Stops revision A's role, ends its sessions, and FAILS unless they stay at zero.
-- Run on the ORIGINAL branch and again on the RESTORED branch: a Neon branch copies A's role.
-- Connect as the admin role, DIRECT host, database diveday_drill.
--   psql "$DRILL_ADMIN_URL_FOR_BRANCH" -v expect_branch=A -f 03-fence-writer-a.sql
\set ON_ERROR_STOP on
\if :{?expect_branch}
\else
  \warn 'Pass -v expect_branch=A or -v expect_branch=B.'
  do $$ begin raise exception 'Stopped. Nothing changed.'; end $$;
\endif
select set_config('drill.expect', :'expect_branch', false) \g /dev/null

do $$
declare found text;
begin
  select branch into strict found from drill.marker;
  if found <> current_setting('drill.expect') then
    raise exception 'This is branch %, not %. Nothing changed.', found, current_setting('drill.expect');
  end if;
  if session_user in ('drill_writer_a', 'drill_writer_b') then
    raise exception 'Run this as the admin role, not as a writer.';
  end if;
end $$;

-- Its own committed statement: no new login may start once sessions begin to end.
alter role drill_writer_a nologin;

do $$
declare
  open_sessions int;
  quiet_since timestamptz;
  deadline timestamptz := clock_timestamp() + interval '60 seconds';
begin
  loop
    perform pg_stat_clear_snapshot();
    select count(*) into open_sessions from pg_stat_activity where usename = 'drill_writer_a';
    if open_sessions = 0 then
      quiet_since := coalesce(quiet_since, clock_timestamp());
      -- Ten quiet seconds catch a login that had authenticated just before NOLOGIN.
      exit when clock_timestamp() - quiet_since >= interval '10 seconds';
    else
      quiet_since := null;
      perform pg_terminate_backend(pid) from pg_stat_activity where usename = 'drill_writer_a';
    end if;
    if clock_timestamp() > deadline then
      raise exception 'NOT FENCED: % session(s) still open. Do not admit B.', open_sessions;
    end if;
    perform pg_sleep(0.5);
  end loop;
  if exists (select 1 from pg_prepared_xacts where owner = 'drill_writer_a') then
    raise exception 'NOT FENCED: a prepared transaction could still commit.';
  end if;
end $$;

select branch, 'writer A refused, zero sessions for 10 s' as result, now() from drill.marker;
