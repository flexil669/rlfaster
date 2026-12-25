-- Opted-in accounts are visible immediately, but only eligible results receive a rank.
-- No preference or match data is changed. The RPC remains server-only.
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
      pref.epic_account_id,
      coalesce(nullif(btrim(p.display_name), ''), 'Joueur Epic') as display_name,
      count(m.id) as matches,
      count(m.id) filter (where m.won is true) as wins,
      coalesce(sum(m.goals), 0)::bigint as goals,
      coalesce(sum(m.shots), 0)::bigint as shots,
      coalesce(sum(m.assists), 0)::bigint as assists,
      coalesce(sum(m.saves), 0)::bigint as saves,
      round((100.0 * count(m.id) filter (where m.won is true)) / nullif(count(m.id), 0), 1) as win_rate
    from public.rlfaster_leaderboard_preferences pref
    join public.profiles p on p.epic_account_id = pref.epic_account_id
    left join public.rocket_league_matches m
      on m.epic_account_id = pref.epic_account_id
      and (p_period = 'all'
          or (p_period = '30d' and m.ended_at >= now() - interval '30 days')
          or (p_period = '7d' and m.ended_at >= now() - interval '7 days'))
    where pref.visible is true
      and p_period in ('all','30d','7d')
      and p_metric in ('wins','goals','shots','assists','saves','matches','win_rate')
    group by pref.epic_account_id, p.display_name
  ), eligible as (
    select a.*, (a.matches > 0 and (p_metric <> 'win_rate' or a.matches >= 5)) as has_rank
    from aggregates a
  ), ranked as (
    select
      row_number() over (
        order by
          a.has_rank desc,
          case p_metric
            when 'wins' then a.wins::numeric
            when 'goals' then a.goals::numeric
            when 'shots' then a.shots::numeric
            when 'assists' then a.assists::numeric
            when 'saves' then a.saves::numeric
            when 'matches' then a.matches::numeric
            when 'win_rate' then a.win_rate
          end desc nulls last,
          a.wins desc, a.matches desc, a.display_name asc, a.epic_account_id asc
      ) as ordinal,
      a.has_rank,
      a.display_name, a.matches, a.wins, a.goals, a.shots,
      a.assists, a.saves, a.win_rate, count(*) over () as total_players
    from eligible a
  )
  select case when r.has_rank then r.ordinal else null end as "position",
    r.display_name, r.matches, r.wins, r.goals,
    r.shots, r.assists, r.saves, r.win_rate, r.total_players
  from ranked r
  order by r.ordinal
  limit greatest(1, least(coalesce(p_limit, 25), 100))
  offset greatest(0, least(coalesce(p_offset, 0), 100000));
$$;

revoke all on function public.rlfaster_community_leaderboard(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.rlfaster_community_leaderboard(text, text, integer, integer) to service_role;
notify pgrst, 'reload schema';
