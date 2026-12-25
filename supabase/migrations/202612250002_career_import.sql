-- Private lifetime baseline, entered by the signed-in player from their
-- official Rocket League profile. Never used to rank competitive results.
create table public.rlfaster_career_imports (
  epic_account_id text primary key references public.profiles(epic_account_id) on delete cascade,
  captured_at timestamptz not null default now(),
  career_since_year integer check (career_since_year between 2015 and 2100),
  xp_level integer check (xp_level between 0 and 1000000000),
  career_highest_rank text check (length(career_highest_rank) <= 40),
  career_wins bigint not null check (career_wins between 0 and 1000000000),
  career_goals bigint not null check (career_goals between 0 and 1000000000),
  career_shots bigint not null check (career_shots between 0 and 1000000000),
  career_saves bigint not null check (career_saves between 0 and 1000000000),
  career_assists bigint not null check (career_assists between 0 and 1000000000),
  career_mvp bigint check (career_mvp between 0 and 1000000000)
);

alter table public.rlfaster_career_imports enable row level security;
revoke all on public.rlfaster_career_imports from public, anon, authenticated;
grant select, insert, update, delete on public.rlfaster_career_imports to service_role;

-- The two timestamps are intentional: a previously recorded match being
-- uploaded again or a match imported late from before the baseline must not
-- increment the baseline. Unidentified/private/offline playlists are omitted.
create function public.rlfaster_career_progress(p_account text)
returns table (
  captured_at timestamptz, career_since_year integer, xp_level integer,
  career_highest_rank text, career_wins bigint, career_goals bigint,
  career_shots bigint, career_saves bigint, career_assists bigint,
  career_mvp bigint, added_matches bigint, baseline jsonb
)
language sql stable security invoker set search_path = ''
as $$
  select b.captured_at, b.career_since_year, b.xp_level, b.career_highest_rank,
    b.career_wins + a.wins,
    b.career_goals + a.goals,
    b.career_shots + a.shots,
    b.career_saves + a.saves,
    b.career_assists + a.assists,
    b.career_mvp,
    a.matches,
    jsonb_build_object(
      'career_wins', b.career_wins, 'career_goals', b.career_goals,
      'career_shots', b.career_shots, 'career_saves', b.career_saves,
      'career_assists', b.career_assists, 'career_mvp', b.career_mvp,
      'career_since_year', b.career_since_year, 'xp_level', b.xp_level,
      'career_highest_rank', b.career_highest_rank)
  from public.rlfaster_career_imports b
  cross join lateral (
    select count(*) as matches, count(*) filter (where m.won is true) as wins,
      coalesce(sum(m.goals),0)::bigint as goals,
      coalesce(sum(m.shots),0)::bigint as shots,
      coalesce(sum(m.saves),0)::bigint as saves,
      coalesce(sum(m.assists),0)::bigint as assists
    from public.rocket_league_matches m
    where m.epic_account_id = b.epic_account_id
      and m.ended_at > b.captured_at
      and m.created_at > b.captured_at
      and m.ended_at <= now()
      -- Include known online playlists; unknown modes are safer to omit.
      and m.playlist_id in (1,2,3,4,10,11,13,15,16,17,18,23,26,27,28,29,30,31,32,33,34,35,37,38,41,43,44,46,47,48,49,50,52,54,61)
  ) a
  where b.epic_account_id = p_account;
$$;
revoke all on function public.rlfaster_career_progress(text) from public, anon, authenticated;
grant execute on function public.rlfaster_career_progress(text) to service_role;
notify pgrst, 'reload schema';
