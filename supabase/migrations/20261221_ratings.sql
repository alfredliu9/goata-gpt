-- GOATA ratings saved to an account: one row per full run of all the movements.
create table if not exists ratings (
  id uuid primary key default gen_random_uuid(),
  player uuid not null references players(id) on delete cascade,
  run uuid not null,                      -- made on the player's device: redoing one movement updates the same run
  total real not null,
  moves jsonb not null,                   -- movement → { final, tier }
  created timestamptz not null default now(),
  updated timestamptz not null default now(),
  unique (player, run)
);
create index if not exists ratings_total on ratings (total desc);
alter table ratings enable row level security; -- no policies: only the api function (service role) reads or writes

-- Each account's best rating, highest first. Ties go to whoever got there first.
create or replace function goata_ratings() returns table (id uuid, handle text, total real, at timestamptz)
language sql stable security definer set search_path = public as $$
  select b.player, p.handle, b.total, b.updated from (
    select distinct on (player) player, total, updated from ratings order by player, total desc, updated
  ) b join players p on p.id = b.player and not p.is_guest
  order by b.total desc, b.updated limit 100;
$$;
revoke all on function goata_ratings() from public, anon, authenticated;
