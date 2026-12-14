-- RLFaster: per-player Windows connector credentials
-- Run this migration in the Supabase SQL Editor before deploying the API changes.

create table if not exists public.rocket_league_connector_tokens (
  epic_account_id text primary key,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_used_at timestamptz
);

alter table public.rocket_league_connector_tokens enable row level security;

grant usage on schema public to service_role;
grant select, insert, update, delete
  on table public.rocket_league_connector_tokens to service_role;
