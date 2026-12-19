-- Site metrics for the admin page. `events` is a private log the site writes through the api function:
-- no cookies, no third parties. `anon` is a random id the browser keeps in localStorage (not tied to a person).
create table if not exists events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null,
  anon text,
  data jsonb not null default '{}'
);
create index if not exists events_kind_at on events (kind, at);
create index if not exists events_at on events (at);
alter table events enable row level security; -- no policies: only the api function (service role) reads or writes

-- Everything the admin metrics panels show, for the last `days` days.
create or replace function goata_metrics(days int default 7)
returns jsonb language sql stable security definer set search_path = public as $$
  with w as (select now() - make_interval(days => greatest(1, least(days, 90))) as since),
  ev as (select e.* from events e, w where e.at >= w.since),
  sides as ( -- one row per player-side of every finished match in the window (ghost matches have one)
    select m.move, m.kind, s.sub, s.lft, s.score
    from matches m, w,
      lateral (values (m.a_sub, m.a_left, m.a_score), (m.b_sub, m.b_left, m.b_score)) s(sub, lft, score)
    where m.state = 'done' and m.finished >= w.since and s.sub is not null and not coalesce(s.lft, false)
  ),
  anon_span as (select anon, min(at) first_at, max(at) last_at from events where kind = 'visit' and anon is not null group by anon)
  select jsonb_build_object(
    'days', greatest(1, least(days, 90)),
    'funnel', jsonb_build_object(
      'visitors', (select count(distinct anon) from ev where kind = 'visit'),
      'cameraOk', (select count(distinct anon) from ev where kind = 'camera' and data->>'ok' = '1'),
      'pressedPlay', (select count(distinct anon) from ev where kind = 'play'),
      'matched', (select count(distinct anon) from ev where kind = 'matched'),
      'finished', (select count(distinct anon) from ev where kind = 'finished'),
      'signups', (select count(*) from ev where kind = 'signup')),
    'returning', (select count(*) from anon_span, w where last_at >= w.since and last_at - first_at > interval '20 hours'),
    'signupsFromGuests', (select count(*) from ev where kind = 'signup' and data->>'fromGuest' = '1'),
    'devices', (select coalesce(jsonb_object_agg(d, n), '{}') from (select coalesce(data->>'device', '?') d, count(distinct anon) n from ev where kind = 'visit' group by 1) x),
    'sources', (select coalesce(jsonb_agg(jsonb_build_object('source', s, 'visitors', n) order by n desc), '[]') from (
      select coalesce(nullif(data->>'src', ''), nullif(data->>'ref', ''), 'direct') s, count(distinct anon) n from ev where kind = 'visit' group by 1 order by 2 desc limit 12) x),
    'cameraFails', (select coalesce(jsonb_object_agg(e, n), '{}') from (select coalesce(data->>'err', '?') e, count(distinct anon) n from ev where kind = 'camera' and data->>'ok' = '0' group by 1) x),
    'video', jsonb_build_object(
      'ok', (select count(*) from ev where kind = 'video' and data->>'ok' = '1'),
      'failed', (select count(*) from ev where kind = 'video' and data->>'ok' = '0')),
    'waits', (select coalesce(jsonb_object_agg(k, jsonb_build_object('n', n, 'medianS', med)), '{}') from (
      select data->>'kind' k, count(*) n, round((percentile_cont(0.5) within group (order by (data->>'waitMs')::numeric) / 1000)::numeric, 1) med
      from ev where kind = 'matched' and data->>'waitMs' ~ '^[0-9]+$' group by 1) x),
    'moves', (select coalesce(jsonb_object_agg(move, jsonb_build_object('turns', n, 'read', ok, 'avg', avg, 'fails', fails)), '{}') from (
      select move, count(*) n, count(*) filter (where (sub->>'ok')::boolean) ok,
        round(avg(score) filter (where (sub->>'ok')::boolean)::numeric, 1) avg,
        (select coalesce(jsonb_object_agg(c, k), '{}') from (select coalesce(s2.sub->>'code', 'none') c, count(*) k from sides s2
          where s2.move = s1.move and not coalesce((s2.sub->>'ok')::boolean, false) group by 1) f) fails
      from sides s1 group by move) x),
    'cancels', (select coalesce(jsonb_object_agg(r, n), '{}') from (
      select coalesce(cancel_reason, '?') r, count(*) n from matches, w where state = 'cancelled' and created >= w.since group by 1) x)
  );
$$;
revoke all on function goata_metrics(int) from public, anon, authenticated;
