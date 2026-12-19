-- Applied to the goata-gpt Supabase project on 2026-12-19 (kept here for the record).
-- Every GOATA-off is one movement (walk, jumping jacks, squats, ...). Both players do the same one.
alter table matches add column if not exists move text not null default 'walk';
alter table ghosts add column if not exists move text not null default 'walk';

-- Log book: each account's best score for every movement (guests don't get one).
create table if not exists logbook (
  player uuid not null references players(id) on delete cascade,
  move text not null,
  best real not null,
  match uuid,
  at timestamptz not null default now(),
  primary key (player, move)
);
create index if not exists logbook_move_best on logbook (move, best desc);
alter table logbook enable row level security; -- locked: only the api function (service role) reads or writes it

-- Keep the higher of the old and new score, atomically.
create or replace function goata_log(p uuid, mv text, score real, m uuid) returns void
language sql security definer set search_path = public as $$
  insert into logbook (player, move, best, match) values (p, mv, score, m)
  on conflict (player, move) do update set best = excluded.best, match = excluded.match, at = now()
  where logbook.best < excluded.best;
$$;

-- Ranked queue now carries the movement the new match will use.
drop function if exists goata_join_queue(uuid);
create or replace function goata_join_queue(p uuid, mv text default 'walk') returns uuid
language plpgsql security definer set search_path = public as $function$
declare o uuid; m uuid;
begin
  perform pg_advisory_xact_lock(hashtext('goata_queue'));
  delete from queue where last_seen < now() - interval '12 seconds';
  if not exists (select 1 from queue where player = p) then
    if exists (select 1 from matches where (a = p or b = p) and state in ('connecting','live','judging') and created > now() - interval '10 minutes') then return null; end if;
  end if;
  select player into o from queue where player <> p order by since limit 1;
  if o is null then
    insert into queue (player) values (p) on conflict (player) do update set last_seen = now();
    return null;
  end if;
  delete from queue where player in (o, p);
  insert into matches (kind, a, b, move) values ('ranked', o, p, coalesce(mv, 'walk')) returning id into m;
  return m;
end $function$;

-- Ladder boards beyond ELO: log book totals, and the top scores for each movement.
create or replace function goata_boards() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'logbook', coalesce((select jsonb_agg(x order by (x->>'total')::numeric desc, x->>'handle') from (
      select jsonb_build_object('id', p.id, 'handle', p.handle, 'elo', p.elo, 'total', round(sum(l.best)::numeric, 1), 'moves', count(*)) x
      from logbook l join players p on p.id = l.player where not p.is_guest
      group by p.id order by sum(l.best) desc, p.handle limit 100) t), '[]'),
    'moves', coalesce((select jsonb_object_agg(move, rows) from (
      select move, jsonb_agg(jsonb_build_object('id', id, 'handle', handle, 'elo', elo, 'best', best, 'at', at) order by best desc, at) rows from (
        select l.move, p.id, p.handle, p.elo, round(l.best::numeric, 1) best, l.at, row_number() over (partition by l.move order by l.best desc, l.at) n
        from logbook l join players p on p.id = l.player where not p.is_guest) r
      where n <= 50 group by move) m), '{}'));
$$;
revoke all on function goata_log(uuid, text, real, uuid) from public, anon, authenticated;
revoke all on function goata_join_queue(uuid, text) from public, anon, authenticated;
revoke all on function goata_boards() from public, anon, authenticated;
