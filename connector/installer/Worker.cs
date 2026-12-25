using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RLFaster;

sealed class State
{
    public string? MatchGuid { get; set; }
    public Player[]? Players { get; set; }
    public Game? Game { get; set; }
}
sealed class Player
{
    public string? PrimaryId { get; set; }
    public int? TeamNum { get; set; }
    public int Score { get; set; }
    public int Goals { get; set; }
    public int Shots { get; set; }
    public int Assists { get; set; }
    public int Saves { get; set; }
    public int Touches { get; set; }
    public int Demos { get; set; }
}
sealed class Team
{
    public int? TeamNum { get; set; }
    public string? Name { get; set; }
    public int? Score { get; set; }
}
sealed class Game
{
    public Team[]? Teams { get; set; }
    public int? PlaylistId { get; set; }
    public string? Arena { get; set; }
    public bool bHasWinner { get; set; }
    public string? Winner { get; set; }
}
sealed class MatchRecord
{
    public string match_guid { get; set; } = "";
    public int? playlist_id { get; set; }
    public string? arena { get; set; }
    public int team_num { get; set; }
    public int team_score { get; set; }
    public int opponent_score { get; set; }
    public int winner_team_num { get; set; }
    public bool won { get; set; }
    public int player_score { get; set; }
    public int goals { get; set; }
    public int shots { get; set; }
    public int assists { get; set; }
    public int saves { get; set; }
    public int touches { get; set; }
    public int demos { get; set; }
    public string? started_at { get; set; }
    public string ended_at { get; set; } = "";
}

// Incremental JSON framing over TCP; support fragmented and concatenated messages.
sealed class Framer
{
    private readonly StringBuilder buffer = new();
    private int depth;
    private bool inString, escape;
    internal void Feed(ReadOnlySpan<char> chars, Action<string> onMessage)
    {
        foreach (var ch in chars)
        {
            if (depth == 0)
            {
                if (ch != '{') continue;
                buffer.Clear(); depth = 1; inString = escape = false; buffer.Append(ch); continue;
            }
            buffer.Append(ch);
            if (buffer.Length > 2_000_000) throw new InvalidDataException("Message trop volumineux");
            if (inString)
            {
                if (escape) escape = false;
                else if (ch == '\\') escape = true;
                else if (ch == '"') inString = false;
            }
            else
            {
                if (ch == '"') inString = true;
                else if (ch == '{' || ch == '[') depth++;
                else if (ch == '}' || ch == ']') depth--;
            }
            if (depth == 0) { onMessage(buffer.ToString()); buffer.Clear(); }
        }
    }
}

sealed class Tracker(string primaryId, Action<MatchRecord> persist)
{
    internal static bool ValidId(string? guid) => guid != null && Regex.IsMatch(guid, @"\A[A-Za-z0-9_-]{1,64}\z");
    private readonly Dictionary<string, (State state, string started)> matches = new();
    private readonly Dictionary<string, (int winner, DateTimeOffset when)> finished = new();
    private readonly HashSet<string> sent = new();
    private readonly Queue<string> order = new();
    internal void Message(string json)
    {
        using var root = JsonDocument.Parse(json);
        if (!root.RootElement.TryGetProperty("Event", out var evt) || !root.RootElement.TryGetProperty("Data", out var data) ||
            data.ValueKind != JsonValueKind.Object || !data.TryGetProperty("MatchGuid", out var id) || id.ValueKind != JsonValueKind.String) return;
        var guid = id.GetString();
        if (!ValidId(guid) || sent.Contains(guid!)) return;
        switch (evt.GetString())
        {
            case "MatchCreated":
                if (!matches.ContainsKey(guid!)) matches[guid!] = (new State(), DateTimeOffset.UtcNow.ToString("O"));
                break;
            case "UpdateState":
                var state = data.Deserialize<State>();
                if (state?.Game == null || state.Players == null) return;
                var start = matches.TryGetValue(guid!, out var previous) ? previous.started : DateTimeOffset.UtcNow.ToString("O");
                matches[guid!] = (state, start);
                if (state.Game.bHasWinner && state.Game.Teams != null && !string.IsNullOrWhiteSpace(state.Game.Winner))
                {
                    var winners = state.Game.Teams.Where(t => t.Name != null && string.Equals(t.Name, state.Game.Winner, StringComparison.OrdinalIgnoreCase)).ToArray();
                    if (winners.Length == 1 && winners[0].TeamNum is 0 or 1)
                        finished.TryAdd(guid!, (winners[0].TeamNum!.Value, DateTimeOffset.UtcNow));
                }
                break;
            case "MatchEnded":
                if (data.TryGetProperty("WinnerTeamNum", out var winner) && winner.TryGetInt32(out int w) && (w is 0 or 1))
                    finished[guid!] = (w, DateTimeOffset.UtcNow);
                break;
            case "MatchDestroyed":
                if (finished.TryGetValue(guid!, out var end)) FinalizeMatch(guid!, end.winner);
                finished.Remove(guid!); matches.Remove(guid!);
                break;
        }
        // Avoid unbounded state from missed destruction events.
        while (matches.Count > 20)
        {
            var key = matches.Keys.First();
            if (finished.TryGetValue(key, out var end)) FinalizeMatch(key, end.winner);
            matches.Remove(key); finished.Remove(key);
        }
        while (finished.Count > 20) finished.Remove(finished.Keys.First());
    }
    internal void Flush(bool force = false)
    {
        foreach (var (guid, end) in finished.ToArray())
        {
            if (!force && DateTimeOffset.UtcNow - end.when < TimeSpan.FromSeconds(2)) continue;
            FinalizeMatch(guid, end.winner);
            // Keep a pending final state when missing the last UpdateState, until next events.
            if (sent.Contains(guid) || force || DateTimeOffset.UtcNow - end.when > TimeSpan.FromSeconds(30))
            { finished.Remove(guid); matches.Remove(guid); }
        }
    }
    private void FinalizeMatch(string guid, int winner)
    {
        if (sent.Contains(guid) || !matches.TryGetValue(guid, out var entry)) return;
        var state = entry.state;
        if (state.Players == null || state.Game?.Teams == null) return;
        var local = state.Players.Where(p => string.Equals(p.PrimaryId, primaryId, StringComparison.OrdinalIgnoreCase)).ToArray();
        if (local.Length != 1 || local[0].TeamNum is not (0 or 1)) return;
        var player = local[0]; var n = player.TeamNum!.Value;
        var own = state.Game.Teams.Where(t => t.TeamNum == n).ToArray();
        var other = state.Game.Teams.Where(t => t.TeamNum == 1 - n).ToArray();
        if (own.Length != 1 || other.Length != 1 || own[0].Score is null || other[0].Score is null) return;
        // Team score must be consistent with the final winner.
        if (winner == n ? own[0].Score <= other[0].Score : other[0].Score <= own[0].Score) return;
        var record = new MatchRecord
        {
            match_guid = guid, playlist_id = state.Game.PlaylistId >= 0 ? state.Game.PlaylistId : null, arena = state.Game.Arena,
            team_num = n, team_score = Math.Max(0, own[0].Score!.Value), opponent_score = Math.Max(0, other[0].Score!.Value),
            winner_team_num = winner, won = winner == n, player_score = Math.Max(0, player.Score),
            goals = Math.Max(0, player.Goals), shots = Math.Max(0, player.Shots), assists = Math.Max(0, player.Assists),
            saves = Math.Max(0, player.Saves), touches = Math.Max(0, player.Touches), demos = Math.Max(0, player.Demos),
            started_at = entry.started, ended_at = DateTimeOffset.UtcNow.ToString("O")
        };
        persist(record);
        sent.Add(guid); order.Enqueue(guid);
        if (order.Count > 10000) sent.Remove(order.Dequeue());
    }
}

static class Worker
{
    internal static async Task Run()
    {
        // A named mutex handle is sufficient to detect another copy; no thread ownership needed.
        using var singleton = new Mutex(false, @"Local\RLFasterConnector-v1", out bool first);
        if (!first) return;
        var config = JsonSerializer.Deserialize<Program.Settings>(File.ReadAllText(Program.ConfigPath)) ?? throw new IOException("Configuration manquante.");
        if (!Regex.IsMatch(config.AccountId, @"\A[A-Za-z0-9_-]{1,128}\z")) throw new IOException("Compte invalide.");
        var token = config.ReadToken();
        var queue = Path.Combine(Program.Root, "matchs-en-attente", config.AccountId);
        Directory.CreateDirectory(queue);
        var tracker = new Tracker(config.PrimaryId, match =>
        {
            var file = Path.Combine(queue, match.match_guid + ".json");
            if (File.Exists(file)) return;
            Program.AtomicWrite(file, JsonSerializer.Serialize(match));
            Program.Log("Match terminé, en attente d'envoi : " + match.match_guid);
        });
        _ = Task.Run(() => SendQueue(queue, token));
        _ = Task.Run(() => RankSync.Run(config.PrimaryId, token));
        Program.Log("Connecteur démarré.");
        bool waiting = false;
        while (true)
        {
            try
            {
                using var client = new TcpClient();
                using (var timeout = new CancellationTokenSource(5000)) await client.ConnectAsync(IPAddress.Loopback, 49123, timeout.Token);
                waiting = false; Program.Log("Connexion à Rocket League réussie.");
                using var reader = new StreamReader(client.GetStream(), new UTF8Encoding(false, true));
                var buffer = new char[16384];
                var frame = new Framer();
                Task<int> read = reader.ReadAsync(buffer, 0, buffer.Length);
                while (true)
                {
                    await Task.WhenAny(read, Task.Delay(1000));
                    tracker.Flush();
                    if (!read.IsCompleted) continue;
                    int count = await read;
                    if (count == 0) break;
                    frame.Feed(buffer.AsSpan(0, count), json =>
                    {
                        try { tracker.Message(json); }
                        catch (JsonException) { Program.Log("Message Stats API ignoré : format invalide."); }
                    });
                    read = reader.ReadAsync(buffer, 0, buffer.Length);
                }
            }
            catch (Exception ex)
            {
                if (!waiting) Program.Log("En attente de Rocket League (" + ex.GetType().Name + ").");
                waiting = true;
            }
            finally { try { tracker.Flush(true); } catch { } }
            await Task.Delay(5000);
        }
    }

    private static async Task SendQueue(string path, string token)
    {
        while (true)
        {
            var delay = 5000;
            try
            {
                foreach (var file in Directory.EnumerateFiles(path, "*.json").Take(100))
                {
                    using var request = new HttpRequestMessage(HttpMethod.Post, Program.Site + "/api/stats/ingest");
                    request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                    request.Content = new StringContent(await File.ReadAllTextAsync(file), Encoding.UTF8, "application/json");
                    using var response = await Program.Http.SendAsync(request);
                    if (response.IsSuccessStatusCode)
                    {
                        using var data = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                        if (data.RootElement.TryGetProperty("success", out var success) && success.ValueKind == JsonValueKind.True)
                        {
                            File.Delete(file); Program.Log("Match enregistré avec succès."); continue;
                        }
                    }
                    if (response.StatusCode == HttpStatusCode.BadRequest)
                    {
                        File.Move(file, file + ".refuse", true);
                        Program.Log("Données de match refusées (HTTP 400), conservées pour diagnostic.");
                        continue;
                    }
                    if (response.StatusCode == HttpStatusCode.Unauthorized)
                    {
                        Program.Log("Jeton expiré ou révoqué. Réouvre l'installateur avec un nouveau jeton.");
                        delay = 60000; break;
                    }
                    Program.Log("Envoi différé (HTTP " + (int)response.StatusCode + ").");
                    delay = 15000; break;
                }
            }
            catch (Exception ex) { Program.Log("Envoi différé (" + ex.GetType().Name + ")."); delay = 15000; }
            await Task.Delay(delay);
        }
    }
}

static class SelfTest
{
    internal static int Run()
    {
        try
        {
            var ini = GameConfig.Apply("[Other]\r\nX=7\r\n" + GameConfig.Section + "\r\nPacketSendRate=0\r\nPort=123\r\nOther=Hi\r\n[After]\r\nY=1");
            if (!ini.Contains("X=7") || !ini.Contains("Y=1") || !ini.Contains("Other=Hi") || !ini.Contains("PacketSendRate=1") || !ini.Contains("Port=49123") || ini.Contains("Port=123")) return 1;
            var emitted = new List<string>();
            var framer = new Framer();
            framer.Feed("{\"Event\":\"A\",\"Data\":{\"text\":\"}{\\\"x\"".AsSpan(), emitted.Add);
            framer.Feed("}}\0{\"Event\":\"B\",\"Data\":{}}\n".AsSpan(), emitted.Add);
            if (emitted.Count != 2) return 2;
            foreach (var json in emitted) using (JsonDocument.Parse(json)) { }
            var records = new List<MatchRecord>();
            var tracker = new Tracker("Epic|own|0", records.Add);
            var update = """
              {"Event":"UpdateState","Data":{"MatchGuid":"testmatch","Players":[{"PrimaryId":"Epic|other|0","TeamNum":1,"Goals":1},{"PrimaryId":"Epic|own|0","TeamNum":0,"Goals":2,"Shots":5,"Assists":1,"Saves":3,"Touches":29,"Demos":1}],"Game":{"Teams":[{"TeamNum":0,"Name":"Blue","Score":3},{"TeamNum":1,"Name":"Orange","Score":1}],"PlaylistId":11,"bHasWinner":true,"Winner":"Blue"}}}
              """;
            tracker.Message(update); tracker.Flush(true); tracker.Message(update); tracker.Flush(true);
            if (records.Count != 1 || records[0].goals != 2 || records[0].shots != 5 || !records[0].won || records[0].team_num != 0) return 3;
            var unknown = new Tracker("Epic|missing|0", records.Add); unknown.Message(update); unknown.Flush(true);
            if (records.Count != 1) return 4;
            if (JsonSerializer.Serialize(records[0]).Contains("epic_account_id")) return 5;
            var settings = Program.Settings.Create("sample", "test", "Epic|test|0");
            if (settings.ReadToken() != "sample" || settings.EncryptedToken == "sample") return 6;
            if (!RankSync.SelfTest()) return 7;
            var steamRecords = new List<MatchRecord>();
            var steamTracker = new Tracker("Steam|76561198000000001|0", steamRecords.Add);
            steamTracker.Message(update.Replace("Epic|own|0", "Steam|76561198000000001|0")); steamTracker.Flush(true);
            if (steamRecords.Count != 1 || steamRecords[0].goals != 2) return 9;
            var pairing = Program.CreatePairing();
            if (pairing.Token.Length != 64 || pairing.Hash.Length != 64 || pairing.Token == pairing.Hash ||
                !string.Equals(pairing.Hash, RankParser.Fingerprint(pairing.Token), StringComparison.Ordinal)) return 8;
            return 0;
        }
        catch { return 100; }
    }
}
