-- Latest ~200 scored clips (MediaPipe body-point numbers only, never video), to tune the scoring rules on real phone cameras.
create table if not exists clips (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  move text not null, ok boolean not null, score int, code text, cam jsonb, frames jsonb not null
);
alter table clips enable row level security; -- no policies: only the api function (service role) reads or writes
