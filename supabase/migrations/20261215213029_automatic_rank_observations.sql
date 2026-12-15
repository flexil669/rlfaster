begin;
create table if not exists public.rlfaster_live_ranks (
  epic_account_id text not null references public.profiles(epic_account_id) on delete cascade,
  playlist_code text not null check (playlist_code in ('1v1','2v2','3v3')),
  rank_tier integer not null check (rank_tier between 0 and 22),
  rank_name text not null,
  mmr integer not null check (mmr between 0 and 5000),
  observed_at timestamptz not null,
  primary key (epic_account_id, playlist_code)
);
alter table public.rlfaster_live_ranks enable row level security;
revoke all on public.rlfaster_live_ranks from public, anon, authenticated;
grant select,insert,update on public.rlfaster_live_ranks to service_role;
create or replace function public.rlfaster_store_rank_observation(
  p_account text, p_playlist text, p_tier integer, p_rank_name text, p_mmr integer, p_observed_at timestamptz
) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.rlfaster_live_ranks as current_rank(epic_account_id,playlist_code,rank_tier,rank_name,mmr,observed_at)
    values (p_account,p_playlist,p_tier,p_rank_name,p_mmr,p_observed_at)
  on conflict (epic_account_id,playlist_code) do update set
    rank_tier=excluded.rank_tier, rank_name=excluded.rank_name, mmr=excluded.mmr, observed_at=excluded.observed_at
    where excluded.observed_at > current_rank.observed_at;
  return found;
end;
$$;
revoke all on function public.rlfaster_store_rank_observation(text,text,integer,text,integer,timestamptz) from public, anon, authenticated;
grant execute on function public.rlfaster_store_rank_observation(text,text,integer,text,integer,timestamptz) to service_role;
commit;
notify pgrst, 'reload schema';
