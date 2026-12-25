using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RLFaster;

sealed record RankObservation(int playlist_id, int rank_tier, int mmr, string observed_at, string account_fingerprint)
{
    public string kind => "rank_observation";
}

// The same conservative evidence rules as downloads/rank-sync.mjs.
// Never infer a rank from wins, or from a multiplayer/multiplaylist search.
sealed class RankParser(string primaryId, Action<RankObservation> emit, Func<DateTimeOffset>? clock = null)
{
    internal static string Fingerprint(string id) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(id.ToLowerInvariant()))).ToLowerInvariant();
    internal static string? PlayerFingerprint(string id)
    {
        var match = Regex.Match(id, @"\A(Epic|Steam)\|([A-Za-z0-9_-]{1,128})\|0\z", RegexOptions.IgnoreCase, TimeSpan.FromMilliseconds(100));
        if (!match.Success) return null;
        if (match.Groups[1].Value.Equals("Steam", StringComparison.OrdinalIgnoreCase))
            return Regex.IsMatch(match.Groups[2].Value, @"\A[0-9]{17}\z") ? Fingerprint("steam:" + match.Groups[2].Value) : null;
        return Fingerprint(match.Groups[2].Value);
    }
    private readonly string? expected = PlayerFingerprint(primaryId);
    private string? account;
    private Block? block;
    private sealed class Block(double mu)
    {
        internal readonly double Mu = mu;
        internal int? Tier, Mode;
        internal DateTimeOffset? At;
        internal int Lines;
    }
    private static Match Find(string line, string expression, RegexOptions options = RegexOptions.None) => Regex.Match(line, expression, options, TimeSpan.FromMilliseconds(100));

    internal void Feed(string line)
    {
        if (line.Length > 8192) { block = null; return; }
        if (line.Contains("Log file open,", StringComparison.OrdinalIgnoreCase)) { account = null; block = null; }
        if (line.Contains("HandleLocalPlayerLoginStatusChanged", StringComparison.Ordinal))
        {
            var login = Find(line, @"(?:^|\s)PlayerID=([^\s]+)\s+LoginStatus=(\S+)\s+IsPrimary=(True|False)", RegexOptions.IgnoreCase);
            if (!login.Success) { account = null; block = null; }
            else if (login.Groups[3].Value.Equals("true", StringComparison.OrdinalIgnoreCase))
            {
                block = null;
                account = expected != null && login.Groups[2].Value.Equals("LS_LoggedIn", StringComparison.OrdinalIgnoreCase) &&
                    string.Equals(login.Groups[1].Value, primaryId, StringComparison.OrdinalIgnoreCase) ? expected : null;
            }
            return;
        }
        if (block != null && ++block.Lines > 60) block = null;
        if (!line.Contains("Matchmaking:", StringComparison.Ordinal)) return;
        if (Find(line, @"Matchmaking:\s*OnlineGameMatchmaking_X::RecordStart\b").Success) { block = null; return; }
        var mm = Find(line, @"Matchmaking:\s*Pre-divide PartyLeaderMMR:\s*(-?\d+(?:\.\d+)?)\s*$");
        if (mm.Success)
        {
            block = account != null && double.TryParse(mm.Groups[1].Value, NumberStyles.Float, CultureInfo.InvariantCulture, out var mu) && double.IsFinite(mu) ? new Block(mu) : null;
            return;
        }
        if (block == null) return;
        var tier = Find(line, @"Matchmaking:\s*PartyLeaderTier=\((\d+)\)");
        if (tier.Success) { block.Tier = int.TryParse(tier.Groups[1].Value, out var i) ? i : null; return; }
        var search = Find(line, @"Matchmaking:\s*StartMatchmaking at (\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})\s+.*?\bfor playlists\s+([\d,\s]+?)\s+on\b");
        if (search.Success)
        {
            var list = Regex.Split(search.Groups[2].Value.Trim(), @"[,\s]+");
            block.Mode = list.Length == 1 && int.TryParse(list[0], out var mode) && mode is 10 or 11 or 13 ? mode : null;
            var rawDate = search.Groups[1].Value.Replace('T', ' ');
            if (DateTime.TryParseExact(rawDate, "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture, DateTimeStyles.None, out var local) &&
                !TimeZoneInfo.Local.IsInvalidTime(local) && !TimeZoneInfo.Local.IsAmbiguousTime(local))
                block.At = new DateTimeOffset(local, TimeZoneInfo.Local.GetUtcOffset(local)).ToUniversalTime();
            else block.At = null;
            return;
        }
        var count = Find(line, @"PreferredPlaylists\.Length=\((\d+)\)\s+Party\.GetOrderedPartyMemberIDs\(\)\.Length=\((\d+)\)");
        if (!count.Success) return;
        var old = block; block = null;
        var now = (clock ?? (() => DateTimeOffset.UtcNow))();
        var calculated = Math.Floor(old.Mu * 20 + 100 + 0.5);
        if (count.Groups[1].Value != "1" || count.Groups[2].Value != "1" || account != expected || old.Mode is not (10 or 11 or 13) ||
            old.Tier is null or < 0 or > 22 || old.At == null || !double.IsFinite(calculated) || calculated < 0 || calculated > 5000 ||
            old.At.Value < now.AddDays(-30) || old.At.Value > now.AddMinutes(5)) return;
        emit(new RankObservation(old.Mode.Value, old.Tier.Value, (int)calculated, old.At.Value.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture), expected!));
    }
}

// Read only the Rocket League Launch.log on this PC. Transmit an observation,
// never the log, and do not read other accounts' ranks or replay history.
static class RankSync
{
    internal static string? LocateLog()
    {
        var roots = new[] { Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Documents"),
            Environment.GetEnvironmentVariable("OneDrive"), Environment.GetEnvironmentVariable("OneDriveConsumer"), Environment.GetEnvironmentVariable("OneDriveCommercial") };
        foreach (var root in roots.Where(r => !string.IsNullOrWhiteSpace(r)).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            foreach (var candidate in new[] { root!, Path.Combine(root!, "Documents") })
            {
                var file = Path.Combine(candidate, "My Games", "Rocket League", "TAGame", "Logs", "Launch.log");
                if (File.Exists(file)) return file;
            }
        }
        return null;
    }

    internal static async Task Run(string primaryId, string token)
    {
        var pending = new Dictionary<int, RankObservation>();
        var sent = new Dictionary<int, string>();
        void Accept(RankObservation value)
        {
            if ((!pending.TryGetValue(value.playlist_id, out var p) || string.CompareOrdinal(value.observed_at, p.observed_at) > 0) &&
                (!sent.TryGetValue(value.playlist_id, out var s) || string.CompareOrdinal(value.observed_at, s) > 0))
                pending[value.playlist_id] = value;
        }
        RankParser parser = new(primaryId, Accept);
        string? lastFile = null;
        long offset = 0, creation = 0;
        var decoder = Encoding.UTF8.GetDecoder();
        var rest = new StringBuilder();
        bool overflow = false, waiting = false;
        void Reset()
        {
            parser = new RankParser(primaryId, Accept);
            decoder.Reset(); rest.Clear(); overflow = false;
        }
        var bytes = new byte[65536];
        var chars = new char[Encoding.UTF8.GetMaxCharCount(bytes.Length)];
        Program.Log("Suivi des rangs actif (recherches individuelles Epic ou Steam).");
        while (true)
        {
            var delay = 5000;
            try
            {
                var file = LocateLog();
                if (file != null)
                {
                    waiting = false;
                    using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 65536, true);
                    long length = stream.Length, key = File.GetCreationTimeUtc(file).Ticks;
                    if (lastFile != file || creation != key || offset > length)
                    { lastFile = file; creation = key; offset = 0; Reset(); }
                    if (length - offset > 32L * 1024 * 1024)
                    { offset = length; Reset(); Program.Log("Journal trop volumineux ; attente du prochain lancement."); }
                    stream.Position = offset;
                    while (offset < length)
                    {
                        var n = await stream.ReadAsync(bytes.AsMemory(0, (int)Math.Min(bytes.Length, length - offset)));
                        if (n == 0) break;
                        offset += n;
                        var count = decoder.GetChars(bytes, 0, n, chars, 0, false);
                        for (var i = 0; i < count; i++)
                        {
                            var ch = chars[i];
                            if (ch == '\n')
                            {
                                if (!overflow) parser.Feed(rest.ToString().TrimEnd('\r'));
                                rest.Clear(); overflow = false;
                            }
                            else if (!overflow)
                            {
                                if (rest.Length >= 8192) { overflow = true; parser = new RankParser(primaryId, Accept); rest.Clear(); }
                                else rest.Append(ch);
                            }
                        }
                    }
                }
                else if (!waiting) { waiting = true; Program.Log("En attente du journal Rocket League."); }
                foreach (var (id, value) in pending.ToArray())
                {
                    using var request = new HttpRequestMessage(HttpMethod.Post, Program.Site + "/api/stats/ingest");
                    request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                    request.Content = new StringContent(JsonSerializer.Serialize(value), Encoding.UTF8, "application/json");
                    using var response = await Program.Http.SendAsync(request);
                    if (response.StatusCode == HttpStatusCode.Unauthorized) { Program.Log("Suivi des rangs arrêté : jeton expiré ou révoqué."); return; }
                    if (response.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.Forbidden) { pending.Remove(id); continue; }
                    if (!response.IsSuccessStatusCode) { delay = 30000; break; }
                    using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                    if (!json.RootElement.TryGetProperty("success", out var success) || success.ValueKind != JsonValueKind.True) { delay = 30000; break; }
                    sent[id] = value.observed_at; pending.Remove(id);
                    if (json.RootElement.TryGetProperty("updated", out var updated) && updated.ValueKind == JsonValueKind.True)
                        Program.Log($"Rang synchronisé : mode {id}, {value.mmr} MMR.");
                }
            }
            catch (Exception ex) { Program.Log("Suivi des rangs différé (" + ex.GetType().Name + ")."); delay = 15000; }
            await Task.Delay(delay);
        }
    }

    internal static bool SelfTest()
    {
        var local = new DateTime(2026, 12, 15, 12, 0, 0);
        var now = new DateTimeOffset(local, TimeZoneInfo.Local.GetUtcOffset(local)).AddMinutes(30);
        var rows = new List<RankObservation>();
        var p = new RankParser("Epic|test_epic|0", rows.Add, () => now);
        const string login = "[10] Party: HandleLocalPlayerLoginStatusChanged PlayerID=Epic|test_epic|0 LoginStatus=LS_LoggedIn IsPrimary=True";
        void Search(string mode = "11", int party = 1, int count = 1, int tier = 15, string date = "2026-12-15 12:00:00")
        {
            p.Feed("Matchmaking: OnlineGameMatchmaking_X::RecordStart");
            p.Feed("Matchmaking: Pre-divide PartyLeaderMMR: 43.25");
            p.Feed($"Matchmaking: PartyLeaderTier=({tier})");
            p.Feed($"Matchmaking: StartMatchmaking at {date} in EU1 for playlists {mode} on server");
            p.Feed($"Matchmaking: PreferredPlaylists.Length=({count}) Party.GetOrderedPartyMemberIDs().Length=({party})");
        }
        Search(); if (rows.Count != 0) return false;
        p.Feed(login); Search();
        if (rows.Count != 1 || rows[0].mmr != 965 || rows[0].rank_tier != 15 || rows[0].playlist_id != 11) return false;
        Search(party: 2); Search("10,11", count: 2); Search("2"); Search(tier: 99); Search(date:"2026-10-01 12:00:00");
        p.Feed(login.Replace("test_epic", "other")); Search();
        if (rows.Count != 1) return false;
        p.Feed(login); Search("10", tier:0); Search("13");
        if (rows.Count != 3 || rows[1].rank_tier != 0 || rows[2].playlist_id != 13) return false;
        p.Feed(login.Replace("LS_LoggedIn", "LS_NotLoggedIn")); Search();
        if (rows.Count != 3 || !JsonSerializer.Serialize(rows[0]).Contains("\"kind\":\"rank_observation\"")) return false;
        rows.Clear();
        const string steamId = "76561198000000001";
        p = new RankParser("Steam|" + steamId + "|0", rows.Add, () => now);
        p.Feed(login); Search();
        p.Feed(login.Replace("Epic|test_epic|0","Steam|76561198000000002|0")); Search();
        if (rows.Count != 0) return false;
        p.Feed(login.Replace("Epic|test_epic|0","Steam|"+steamId+"|0")); Search("11");
        if (rows.Count != 1 || rows[0].account_fingerprint != RankParser.Fingerprint("steam:"+steamId)) return false;
        p.Feed(login.Replace("Epic|test_epic|0","Steam|"+steamId+"|1")); Search();
        p.Feed(login.Replace("Epic|test_epic|0","Steam|"+steamId+"|0").Replace("LS_LoggedIn","LS_NotLoggedIn")); Search();
        return rows.Count == 1;
    }
}
