-- Optional public community rankings. Existing accounts remain private by default.
begin;

create table if not exists public.rlfaster_leaderboard_preferences (
  epic_account_id text primary key,
  visible boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.rlfaster_leaderboard_preferences enable row level security;
revoke all on public.rlfaster_leaderboard_preferences from public, anon, authenticated;
grant select, insert, update, delete on public.rlfaster_leaderboard_preferences to service_role;

-- The only public-facing operation is mediated by the RLFaster API. The RPC
-- returns aggregates and display names of consenting accounts, not account IDs.
create or replace function public.rlfaster_community_leaderboard(
  p_period text default 'all',
  p_metric text default 'wins',
  p_offset integer default 0,
  p_limit integer default 25
)
returns table (
  "position" bigint, display_name text, matches bigint, wins bigint,
  goals bigint, shots bigint, assists bigint, saves bigint, win_rate numeric,
  total_players bigint
)
language sql stable security invoker set search_path = ''
as $$
  with aggregates as (
    select
      m.epic_account_id,
      coalesce(nullif(btrim(p.display_name), ''), 'Joueur Epic') as display_name,
      count(*) as matches,
      count(*) filter (where m.won is true) as wins,
      coalesce(sum(m.goals), 0)::bigint as goals,
      coalesce(sum(m.shots), 0)::bigint as shots,
      coalesce(sum(m.assists), 0)::bigint as assists,
      coalesce(sum(m.saves), 0)::bigint as saves,
      round((100.0 * count(*) filter (where m.won is true)) / count(*), 1) as win_rate
    from public.rocket_league_matches m
    join public.rlfaster_leaderboard_preferences pref on pref.epic_account_id = m.epic_account_id and pref.visible = true
    join public.profiles p on p.epic_account_id = m.epic_account_id
    where p_period in ('all','30d','7d')
      and p_metric in ('wins','goals','shots','assists','saves','matches','win_rate')
      and (p_period = 'all'
          or (p_period = '30d' and m.ended_at >= now() - interval '30 days')
          or (p_period = '7d' and m.ended_at >= now() - interval '7 days'))
    group by m.epic_account_id, p.display_name
    having p_metric <> 'win_rate' or count(*) >= 5
  ), ranked as (
    select
      row_number() over (
        order by
          case p_metric
            when 'wins' then a.wins::numeric
            when 'goals' then a.goals::numeric
            when 'shots' then a.shots::numeric
            when 'assists' then a.assists::numeric
            when 'saves' then a.saves::numeric
            when 'matches' then a.matches::numeric
            when 'win_rate' then a.win_rate
          end desc,
          a.wins desc, a.matches desc, a.display_name asc, a.epic_account_id asc
      ) as "position",
      a.display_name, a.matches, a.wins, a.goals, a.shots,
      a.assists, a.saves, a.win_rate, count(*) over () as total_players
    from aggregates a
  )
  select r."position", r.display_name, r.matches, r.wins, r.goals,
    r.shots, r.assists, r.saves, r.win_rate, r.total_players
  from ranked r
  order by r."position"
  limit greatest(1, least(coalesce(p_limit, 25), 100))
  offset greatest(0, least(coalesce(p_offset, 0), 100000));
$$;

revoke all on function public.rlfaster_community_leaderboard(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.rlfaster_community_leaderboard(text, text, integer, integer) to service_role;

commit;
notify pgrst, 'reload schema';
