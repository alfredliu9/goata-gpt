-- How far people get in a GOATA rating, from the 'rate' events the rating page sends (public/rate.js).
-- Counts people (anon ids), not tries. Admin only: called by the server with the service key.
create or replace function goata_rate_metrics(days integer default 7)
returns jsonb language sql stable security definer set search_path = public as $$
  with ev as (select * from events where at >= now() - make_interval(days => greatest(1, least(days, 90)))),
  r as (select anon, data from ev where kind = 'rate')
  select jsonb_build_object(
    'started', (select count(distinct anon) from ev where kind = 'play' and data->>'kind' = 'rate'),
    'finished', (select count(distinct anon) from ev where kind = 'finished' and data->>'kind' = 'rate'),
    'steps', (select coalesce(jsonb_object_agg(s.step, jsonb_build_object('people', s.people, 'times', s.times, 'byMove', coalesce(b.by_move, '{}'))), '{}')
      from (select data->>'step' step, count(distinct anon) people, count(*) times from r group by 1) s
      left join (select step, jsonb_object_agg(mv, n) by_move from (
        select data->>'step' step, data->>'move' mv, count(distinct anon) n from r where data ? 'move' group by 1, 2) y group by step) b using (step)),
    'avg', (select coalesce(jsonb_object_agg(mv, a), '{}') from (
      select data->>'move' mv, round(avg((data->>'score')::numeric), 1) a from r
      where data->>'step' = 'scored' and data->>'score' ~ '^[0-9]+$' group by 1) x),
    'exitHow', (select coalesce(jsonb_object_agg(h, n), '{}') from (
      select coalesce(data->>'how', '?') h, count(*) n from r where data->>'step' = 'exit' group by 1) x)
  );
$$;
revoke all on function goata_rate_metrics(integer) from public, anon, authenticated;
