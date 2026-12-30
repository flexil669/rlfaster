create table public.rlfaster_console_season (
 epic_account_id text primary key references public.profiles(epic_account_id) on delete cascade,
 platform text not null check (platform in ('playstation','xbox','switch')),
 season integer not null check (season between 1 and 999),
 matches integer not null check (matches between 0 and 10000000),
 wins integer not null check (wins between 0 and matches),
 goals integer not null check (goals between 0 and 100000000),
 shots integer not null check (shots between 0 and 100000000),
 assists integer not null check (assists between 0 and 100000000),
 saves integer not null check (saves between 0 and 100000000),
 mvp integer check (mvp between 0 and matches),
 demos integer check (demos between 0 and 100000000),
 rank_1v1 text check (rank_1v1 in ('Non classé','Bronze I','Bronze II','Bronze III','Silver I','Silver II','Silver III','Gold I','Gold II','Gold III','Platinum I','Platinum II','Platinum III','Diamond I','Diamond II','Diamond III','Champion I','Champion II','Champion III','Grand Champion I','Grand Champion II','Grand Champion III','Supersonic Legend')),
 rank_2v2 text check (rank_2v2 in ('Non classé','Bronze I','Bronze II','Bronze III','Silver I','Silver II','Silver III','Gold I','Gold II','Gold III','Platinum I','Platinum II','Platinum III','Diamond I','Diamond II','Diamond III','Champion I','Champion II','Champion III','Grand Champion I','Grand Champion II','Grand Champion III','Supersonic Legend')),
 rank_3v3 text check (rank_3v3 in ('Non classé','Bronze I','Bronze II','Bronze III','Silver I','Silver II','Silver III','Gold I','Gold II','Gold III','Platinum I','Platinum II','Platinum III','Diamond I','Diamond II','Diamond III','Champion I','Champion II','Champion III','Grand Champion I','Grand Champion II','Grand Champion III','Supersonic Legend')),
 mmr_1v1 integer check (mmr_1v1 between 0 and 10000),
 mmr_2v2 integer check (mmr_2v2 between 0 and 10000),
 mmr_3v3 integer check (mmr_3v3 between 0 and 10000),
 captured_at timestamptz not null default now()
);
alter table public.rlfaster_console_season enable row level security;
revoke all on table public.rlfaster_console_season from public, anon, authenticated;
grant select,insert,update,delete on table public.rlfaster_console_season to service_role;
comment on table public.rlfaster_console_season is 'Private self-reported console season snapshot, not verified or eligible for the public leaderboard.';