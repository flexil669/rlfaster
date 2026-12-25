using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace RLFaster;

static class Program
{
    internal static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RLFaster", "Connecteur");
    internal static readonly string InstalledExe = Path.Combine(Root, "RLFaster-Connecteur.exe");
    internal static string ConfigPath => Path.Combine(Root, "config.json");
    internal const string RunName = "RLFasterConnecteur";
    internal const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    internal static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(15) };
    internal const string Site = "https://www.rlfaster.fr";

    [STAThread]
    static int Main(string[] args)
    {
        if (args is ["--self-test"]) return SelfTest.Run();
        if (args is ["--configure", var gameDir])
        {
            try { GameConfig.Enable(gameDir); return 0; }
            catch { return 1; }
        }
        if (args is ["--run"])
        {
            try { Worker.Run().GetAwaiter().GetResult(); return 0; }
            catch (Exception e) { Log("Arrêt du connecteur : " + e.GetType().Name); return 1; }
        }

        ApplicationConfiguration.Initialize();
        Application.Run(new InstallerForm());
        return 0;
    }

    internal static void Log(string message)
    {
        try
        {
            Directory.CreateDirectory(Root);
            var path = Path.Combine(Root, "connecteur.log");
            if (File.Exists(path) && new FileInfo(path).Length > 1_000_000) File.Delete(path);
            File.AppendAllText(path, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {message}\n");
        }
        catch { }
    }

    internal static void OpenSite() => Process.Start(new ProcessStartInfo(Site) { UseShellExecute = true });

    internal sealed record VerifiedAccount(string Epic, string? Steam);
    internal static async Task<VerifiedAccount?> TryVerifyToken(string token, CancellationToken cancellationToken = default)
    {
        if (!Regex.IsMatch(token, @"\A[a-fA-F0-9]{64}\z")) throw new Exception("Le jeton doit contenir 64 caractères.");
        using var request = new HttpRequestMessage(HttpMethod.Get, Site + "/api/stats/connector-token");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var response = await Http.SendAsync(request, cancellationToken);
        if (response.StatusCode == HttpStatusCode.Unauthorized) return null;
        if (!response.IsSuccessStatusCode) throw new Exception("RLFaster est momentanément indisponible. Réessaie.");
        using var data = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        var id = data.RootElement.GetProperty("epic_account_id").GetString();
        if (id == null || !Regex.IsMatch(id, @"\A[A-Za-z0-9_-]{1,128}\z")) throw new Exception("Impossible d'identifier le compte Epic.");
        string? steam = data.RootElement.TryGetProperty("verified_steam_id", out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        if (steam != null && !Regex.IsMatch(steam, @"\A[0-9]{17}\z")) throw new Exception("Identifiant Steam invalide.");
        return new VerifiedAccount(id, steam);
    }

    internal static async Task<VerifiedAccount> VerifyToken(string token) =>
        await TryVerifyToken(token) ?? throw new Exception("Jeton expiré ou invalide. Vérifie ton profil RLFaster.");

    // Generate the secret locally. Only its SHA-256 fingerprint is sent to the
    // browser for explicit consent; the actual bearer secret never enters a URL.
    internal static (string Token, string Hash) CreatePairing()
    {
        var secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(secret))).ToLowerInvariant();
        return (secret, hash);
    }

    internal record Settings(string EncryptedToken, string AccountId, string PrimaryId)
    {
        internal string ReadToken() => Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(EncryptedToken), null, DataProtectionScope.CurrentUser));
        internal static Settings Create(string token, string accountId, string primaryId) =>
            new(Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(token), null, DataProtectionScope.CurrentUser)), accountId, primaryId);
    }

    internal static void AtomicWrite(string path, string text)
    {
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try { File.WriteAllText(temp, text, new UTF8Encoding(false)); File.Move(temp, path, true); }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    // Only the installed worker is stopped, not other Rocket League tools or Node processes.
    internal static void StopInstalledWorker()
    {
        foreach (var p in Process.GetProcessesByName("RLFaster-Connecteur"))
        {
            using (p)
            {
                if (p.Id == Environment.ProcessId) continue;
                try
                {
                    if (string.Equals(p.MainModule?.FileName, InstalledExe, StringComparison.OrdinalIgnoreCase))
                    {
                        p.Kill();
                        if (!p.WaitForExit(5000)) throw new IOException("Le connecteur est toujours en cours d'exécution.");
                    }
                }
                catch (InvalidOperationException) { }
            }
        }
    }

    internal static void Install(Settings settings)
    {
        Directory.CreateDirectory(Root);
        StopInstalledWorker();
        var exe = Environment.ProcessPath ?? throw new IOException("Programme introuvable.");
        if (!string.Equals(exe, InstalledExe, StringComparison.OrdinalIgnoreCase)) File.Copy(exe, InstalledExe, true);
        AtomicWrite(ConfigPath, JsonSerializer.Serialize(settings));
        using var run = Registry.CurrentUser.CreateSubKey(RunKey);
        run.SetValue(RunName, $"\"{InstalledExe}\" --run");
        Process.Start(new ProcessStartInfo(InstalledExe, "--run") { UseShellExecute = false, CreateNoWindow = true });
    }

    internal static void Uninstall()
    {
        using var run = Registry.CurrentUser.OpenSubKey(RunKey, true);
        run?.DeleteValue(RunName, false);
        StopInstalledWorker();
        if (File.Exists(ConfigPath)) File.Delete(ConfigPath);
        if (!string.Equals(Environment.ProcessPath, InstalledExe, StringComparison.OrdinalIgnoreCase) && File.Exists(InstalledExe)) File.Delete(InstalledExe);
        // Keep pending match data and log. No changes to Rocket League's existing configuration.
    }
}

sealed class InstallerForm : Form
{
    private readonly TextBox token = new() { Dock = DockStyle.Fill, UseSystemPasswordChar = true, MaxLength = 128 };
    private readonly TextBox directory = new() { Dock = DockStyle.Fill };
    private readonly ComboBox platform = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 455 };
    private readonly Label status = new() { AutoSize = true, MaximumSize = new Size(480, 0), ForeColor = Color.FromArgb(40, 100, 145) };
    private readonly Button install = new() { Text = "Installer et démarrer", AutoSize = true };
    private readonly Button remove = new() { Text = "Désactiver / désinstaller", AutoSize = true };
    private readonly Button browse = new() { Text = "Parcourir…", AutoSize = true };
    private readonly Button site = new() { Text = "Ouvrir mon profil RLFaster", AutoSize = true };
    private readonly Button pair = new() { Text = "Associer mon compte", AutoSize = true };
    private CancellationTokenSource? pairing;
    private readonly CheckBox manual = new() { Text = "Utiliser un jeton existant (option avancée)", AutoSize = true };

    internal InstallerForm()
    {
        Text = "RLFaster — Connecteur et suivi des rangs";
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi; ClientSize = new Size(560, 650);
        MinimumSize = new Size(510, 590); BackColor = Color.FromArgb(247, 249, 253);
        Font = new Font("Segoe UI", 10);
        var body = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, Padding = new Padding(24), WrapContents = false, AutoScroll = true };
        var title = new Label { Text = "Connecter Rocket League à RLFaster", Font = new Font(Font, FontStyle.Bold), AutoSize = true };
        body.Controls.Add(title);
        body.Controls.Add(new Label { Text = "Ferme Rocket League avant l’installation. Si tu as déjà un autre connecteur RLFaster, garde-le ou désactive-le avant d’installer celui-ci.", MaximumSize = new Size(470, 0), AutoSize = true });
        body.Controls.Add(new Label { Text = "1. Choisis la version de Rocket League que tu utilises.", AutoSize = true });
        platform.Items.AddRange(new object[] { "Epic Games", "Steam" });
        body.Controls.Add(platform);
        body.Controls.Add(new Label { Text = "Associe ton compte Epic dans le navigateur. Pour Steam, confirme aussi ton compte Steam. Compare le code d’association.", AutoSize = true, MaximumSize = new Size(470, 0) });
        body.Controls.Add(pair);
        body.Controls.Add(manual);
        token.Width = 455; token.Visible = false; body.Controls.Add(token);
        body.Controls.Add(site);
        install.Enabled = false;
        manual.CheckedChanged += (_, _) => { token.Visible = manual.Checked; if (manual.Checked && pairing != null) pairing.Cancel(); };
        token.TextChanged += (_, _) => { if (pairing == null) install.Enabled = Regex.IsMatch(token.Text.Trim(), @"\A[a-fA-F0-9]{64}\z"); };
        body.Controls.Add(new Label { Text = "2. Dossier d’installation de Rocket League", AutoSize = true });
        var path = new FlowLayoutPanel { FlowDirection = FlowDirection.LeftToRight, AutoSize = true, WrapContents = false };
        directory.Dock = DockStyle.None; directory.Width = 350; path.Controls.Add(directory); path.Controls.Add(browse); body.Controls.Add(path);
        body.Controls.Add(new Label { Text = "3. Le connecteur s’exécutera en arrière-plan à chaque ouverture de Windows. Les matchs terminés et les observations de rang issues des recherches classées individuelles Epic ou Steam sont envoyés à RLFaster. Aucun journal complet n’est envoyé.", AutoSize = true, MaximumSize = new Size(470, 0) });
        var buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.LeftToRight, AutoSize = true, WrapContents = false };
        buttons.Controls.Add(install); buttons.Controls.Add(remove); body.Controls.Add(buttons); body.Controls.Add(status);
        Controls.Add(body);
        var epicDir = GameConfig.Detect(false);
        var steamDir = GameConfig.Detect(true);
        platform.SelectedIndex = epicDir == null && steamDir != null ? 1 : 0;
        directory.Text = (platform.SelectedIndex == 1 ? steamDir : epicDir) ?? "";
        platform.SelectedIndexChanged += (_, _) =>
        {
            if (pairing != null) pairing.Cancel();
            token.Clear();
            install.Enabled = false;
            directory.Text = GameConfig.Detect(platform.SelectedIndex == 1) ?? "";
            status.Text = "Associe le compte correspondant à cette version du jeu.";
        };
        site.Click += (_, _) => Program.OpenSite();
        pair.Click += async (_, _) => { if (pairing != null) pairing.Cancel(); else await PairAsync(); };
        FormClosing += (_, _) => pairing?.Cancel();
        browse.Click += (_, _) =>
        {
            using var dialog = new FolderBrowserDialog { Description = "Choisis le dossier Rocket League contenant TAGame", UseDescriptionForTitle = true };
            if (dialog.ShowDialog(this) == DialogResult.OK) directory.Text = dialog.SelectedPath;
        };
        install.Click += async (_, _) => await InstallAsync();
        remove.Click += (_, _) =>
        {
            if (MessageBox.Show(this, "Arrêter ce connecteur et supprimer son jeton local ?", Text, MessageBoxButtons.YesNo) != DialogResult.Yes) return;
            try { Program.Uninstall(); status.Text = "Connecteur désactivé. Les matchs déjà envoyés restent sur ton profil."; }
            catch (Exception ex) { status.Text = "Désinstallation incomplète : " + ex.Message; }
        };
    }

    private async Task PairAsync()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromMinutes(10));
        pairing = cts;
        token.Clear();
        manual.Checked = false;
        manual.Enabled = platform.Enabled = false;
        install.Enabled = remove.Enabled = false;
        bool viaSteam = platform.SelectedIndex == 1;
        pair.Text = "Annuler l’association";
        var (secret, hash) = Program.CreatePairing();
        var code = hash[..8].ToUpperInvariant();
        status.Text = "Code : " + code + " — confirme l’association sur le site RLFaster ouvert dans ton navigateur.";
        try
        {
            Process.Start(new ProcessStartInfo("https://rlfaster.fr/#connector-pair=" + hash + (viaSteam ? "&platform=steam" : "")) { UseShellExecute = true });
            while (!cts.IsCancellationRequested)
            {
                Program.VerifiedAccount? account = null;
                try { account = await Program.TryVerifyToken(secret, cts.Token); }
                catch (HttpRequestException) { }
                catch (TaskCanceledException) when (!cts.IsCancellationRequested) { }
                if (account != null)
                {
                    if (cts.IsCancellationRequested) break;
                    if (viaSteam && account.Steam == null) throw new Exception("Le compte Steam n’a pas été vérifié. Réassocie le programme en mode Steam.");
                    token.Text = secret;
                    status.Text = "Compte associé ! Ferme Rocket League puis clique sur « Installer et démarrer ».";
                    break;
                }
                await Task.Delay(3000, cts.Token);
            }
            if (string.IsNullOrEmpty(token.Text) && !IsDisposed) status.Text = "Association annulée ou expirée. Relance-la si nécessaire.";
        }
        catch (OperationCanceledException) { if (!IsDisposed) status.Text = "Association annulée ou expirée."; }
        catch (Exception ex) { if (!IsDisposed) status.Text = "Non associé : " + ex.Message; }
        finally
        {
            pairing = null;
            if (!IsDisposed)
            {
                pair.Text = "Associer mon compte";
                manual.Enabled = remove.Enabled = platform.Enabled = true;
                install.Enabled = Regex.IsMatch(token.Text.Trim(), @"\A[a-fA-F0-9]{64}\z");
            }
        }
    }

    private async Task InstallAsync()
    {
        if (!GameConfig.Valid(directory.Text.Trim())) { status.Text = "Choisis le dossier Rocket League contenant TAGame et Binaries."; return; }
        if (Process.GetProcessesByName("RocketLeague").Length > 0) { status.Text = "Ferme complètement Rocket League avant de continuer."; return; }
        bool viaSteam = platform.SelectedIndex == 1;
        var secret = token.Text.Trim();
        install.Enabled = remove.Enabled = browse.Enabled = site.Enabled = directory.Enabled = token.Enabled = platform.Enabled = pair.Enabled = manual.Enabled = false;
        try
        {
            status.Text = "Vérification de ton jeton…";
            var account = await Program.VerifyToken(secret);
            if (viaSteam && account.Steam == null) throw new Exception("Associe d’abord ton compte Steam depuis le navigateur.");
            var game = directory.Text.Trim();
            status.Text = "Activation des statistiques de Rocket League…";
            try { GameConfig.Enable(game); }
            catch (UnauthorizedAccessException)
            {
                if (MessageBox.Show(this, "Windows demande une autorisation administrateur uniquement pour modifier le fichier de configuration du jeu. Continuer ?", Text, MessageBoxButtons.YesNo) != DialogResult.Yes) throw new Exception("Installation annulée.");
                var psi = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = true, Verb = "runas" };
                psi.ArgumentList.Add("--configure"); psi.ArgumentList.Add(game);
                using var process = Process.Start(psi) ?? throw new Exception("Autorisation non obtenue.");
                await process.WaitForExitAsync();
                if (process.ExitCode != 0) throw new Exception("Le fichier de configuration de Rocket League n’a pas pu être modifié.");
            }
            var playerId = viaSteam ? "Steam|" + account.Steam + "|0" : "Epic|" + account.Epic + "|0";
            Program.Install(Program.Settings.Create(secret, account.Epic, playerId));
            token.Clear();
            status.Text = "Installation terminée ! Relance Rocket League. Tes matchs seront synchronisés ; lance une recherche classée individuelle dans un seul mode pour les rangs.";
        }
        catch (Exception ex) { status.Text = "Installation impossible : " + ex.Message; }
        finally { remove.Enabled = browse.Enabled = site.Enabled = directory.Enabled = token.Enabled = platform.Enabled = pair.Enabled = manual.Enabled = true; install.Enabled = Regex.IsMatch(token.Text.Trim(), @"\A[a-fA-F0-9]{64}\z"); }
    }
}

static class GameConfig
{
    internal const string Section = "[TAGame.MatchStatsExporter_TA]";
    internal static bool Valid(string path)
    {
        try { return Path.IsPathFullyQualified(path) && Directory.Exists(Path.Combine(path, "TAGame", "Config")) && File.Exists(Path.Combine(path, "Binaries", "Win64", "RocketLeague.exe")); }
        catch { return false; }
    }

    internal static string? Detect(bool viaSteam)
    {
        var candidates = new List<string>();
        if (!viaSteam) try
        {
            var manifests = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Epic", "EpicGamesLauncher", "Data", "Manifests");
            foreach (var file in Directory.EnumerateFiles(manifests, "*.item").Take(1000))
                try
                {
                    using var data = JsonDocument.Parse(File.ReadAllText(file));
                    if (data.RootElement.TryGetProperty("InstallLocation", out var path) && path.GetString() is string location) candidates.Add(location);
                }
                catch { }
        }
        catch { }
        if (viaSteam) try
        {
            using var steam = Registry.CurrentUser.OpenSubKey(@"Software\Valve\Steam");
            if (steam?.GetValue("SteamPath") is string steamPath)
            {
                candidates.Add(Path.Combine(steamPath, "steamapps", "common", "rocketleague"));
                var libraries = Path.Combine(steamPath, "steamapps", "libraryfolders.vdf");
                if (File.Exists(libraries))
                    foreach (Match match in Regex.Matches(File.ReadAllText(libraries), "\"path\"\\s+\"([^\"]+)\"", RegexOptions.IgnoreCase))
                        candidates.Add(Path.Combine(match.Groups[1].Value.Replace(@"\\", @"\"), "steamapps", "common", "rocketleague"));
            }
        }
        catch { }
        if (!viaSteam) candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Epic Games", "rocketleague"));
        else candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Steam", "steamapps", "common", "rocketleague"));
        return candidates.FirstOrDefault(Valid);
    }

    internal static string Apply(string text)
    {
        var lines = text.Replace("\r\n", "\n").Replace("\r", "\n").Split('\n').ToList();
        var output = new List<string>();
        bool inSection = false, found = false;
        foreach (var line in lines)
        {
            var trimmed = line.Trim();
            if (trimmed.StartsWith("[") && trimmed.EndsWith("]"))
            {
                if (inSection) { output.Add("PacketSendRate=1"); output.Add("Port=49123"); output.Add("WebPort=49124"); }
                inSection = trimmed.Equals(Section, StringComparison.OrdinalIgnoreCase);
                if (inSection)
                {
                    if (found) throw new IOException("La section des statistiques existe plusieurs fois. Vérifie le fichier INI.");
                    found = true;
                }
            }
            if (inSection && Regex.IsMatch(trimmed, @"^(PacketSendRate|Port|WebPort)\s*=", RegexOptions.IgnoreCase)) continue;
            output.Add(line);
        }
        if (inSection) { output.Add("PacketSendRate=1"); output.Add("Port=49123"); output.Add("WebPort=49124"); }
        if (!found) { output.Add(Section); output.Add("PacketSendRate=1"); output.Add("Port=49123"); output.Add("WebPort=49124"); }
        return string.Join("\r\n", output) + "\r\n";
    }

    internal static void Enable(string gameDir)
    {
        if (!Valid(gameDir) || Process.GetProcessesByName("RocketLeague").Length > 0) throw new IOException("Dossier incorrect ou Rocket League encore ouvert.");
        var folder = Path.Combine(gameDir, "TAGame", "Config");
        var target = Path.Combine(folder, "TAStatsAPI.ini");
        var existing = File.Exists(target) ? target : Path.Combine(folder, "DefaultStatsAPI.ini");
        var text = File.Exists(existing) ? File.ReadAllText(existing) : "";
        var configured = Apply(text);
        // Backup the original and retain every unrelated setting.
        if (File.Exists(target) && !File.Exists(target + ".rlfaster-backup")) File.Copy(target, target + ".rlfaster-backup");
        Program.AtomicWrite(target, configured);
    }
}
