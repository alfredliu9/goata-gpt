-- Clips people offered as ghosts after a GOATA rating (they ticked a consent box). Private until an admin watches and adds one.
create table if not exists donated (
  id uuid primary key default gen_random_uuid(),
  created timestamptz not null default now(),
  batch text not null,                    -- hash of the sender's random key: lets them delete their clips without an account
  move text not null,
  path text not null unique,
  final real not null,
  label text not null default 'Anonymous',
  result jsonb not null,
  state text not null default 'sent' check (state in ('sent', 'waiting', 'ghost', 'removing')), -- sent = upload link given; waiting = video arrived; ghost = in use; removing = being deleted
  ghost uuid references ghosts(id) on delete set null
);
create index if not exists donated_batch on donated (batch);
create index if not exists donated_state on donated (state, created);
alter table donated enable row level security; -- no policies: only the api function (service role) reads or writes
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('donated', 'donated', false, 6291456, array['video/mp4', 'video/webm'])
on conflict (id) do nothing;
