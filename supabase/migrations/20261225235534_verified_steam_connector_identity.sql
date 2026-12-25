alter table public.rocket_league_connector_tokens
  add column if not exists verified_steam_id text;
alter table public.rocket_league_connector_tokens
  add constraint rocket_league_connector_tokens_steam_format check (verified_steam_id is null or verified_steam_id ~ '^[0-9]{17}$');
create unique index rocket_league_connector_tokens_steam_unique
  on public.rocket_league_connector_tokens(verified_steam_id)
  where verified_steam_id is not null;
