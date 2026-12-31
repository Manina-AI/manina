// A Bluetooth LE keyboard and pointer for this PC's iPhones: HID over GATT on the PC's own radio, through the
// in-box Windows stack (GattServiceProvider; no driver, no extra hardware). One process serves them all and each
// report goes to one phone. Speaks exactly what native/macos/Radio.swift speaks (docs/native-programs.md, `radio`).
//
// Differences from the Mac, all inside this program:
// - Windows advertises under the computer's own name; `name` from `init` cannot be set on the air.
// - A phone is named by its Windows device id (BluetoothLE#BluetoothLE<adapter>-<phone>), stable once bonded.
// - The link to a paired phone is kept by a GattSession with MaintainConnection (on a Mac: connecting as a central).
// - Pairing is asked for from this side with DeviceInformationCustomPairing and accepted here, so no Windows
//   prompt has to be clicked.
using System.Text.Json.Nodes;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.GenericAttributeProfile;
using Windows.Devices.Enumeration;
using Windows.Devices.Radios;
using Windows.Security.Cryptography;
using Windows.Storage.Streams;

namespace Manina;

sealed class Radio
{
    static Guid Sig(int n) => new($"{n:x8}-0000-1000-8000-00805f9b34fb");
    static byte[] Hex(string s) => s.Split(' ').Select(b => Convert.ToByte(b, 16)).ToArray();

    // The same report map as Radio.swift: a relative mouse with wheel and pan is wire report 1, a keyboard 2,
    // consumer keys 3. iOS's pointer speed, on which POINTER in phone.ts was measured, depends on it.
    static readonly byte[] MouseMap = Hex("05 01 09 02 a1 01 85 01 09 01 a1 00 05 09 19 01 29 05 15 00 25 01 75 01 95 05 81 02 75 03 95 01 81 01 05 01 09 30 09 31 09 38 15 81 25 7f 75 08 95 03 81 06 05 0c 0a 38 02 95 01 81 06 c0 c0");
    static readonly byte[] KeyboardMap = Hex("05 01 09 06 a1 01 85 02 05 07 19 e0 29 e7 15 00 25 01 75 01 95 08 81 02 95 01 75 08 81 01 95 05 75 01 05 08 19 01 29 05 91 02 95 01 75 03 91 01 95 06 75 08 15 00 26 ff 00 05 07 19 00 2a ff 00 81 00 c0");
    static readonly byte[] ConsumerMap = Hex("05 0c 09 01 a1 01 85 03 15 00 26 ff 03 19 00 2a ff 03 75 10 95 01 81 00 c0");

    // Touch Screen. Push/Pop restores the 8-bit count fields after each Finger.
    // Each slot holds Tip and Confidence, an ID, then absolute X and Y (0..10000).
    static readonly byte[] Finger = Hex("09 22 a1 02 a4 09 42 09 47 25 01 75 01 95 02 81 02 75 06 95 01 81 03 09 51 25 02 75 08 81 02 05 01 09 30 09 31 26 10 27 75 10 95 02 81 02 b4 c0");
    static readonly byte[] TouchMap = [.. Hex("05 0d 09 04 a1 01 85 04 15 00 25 02 75 08 95 01"), .. Finger, .. Finger, .. Hex("09 54 81 02 85 05 09 55 b1 02 c0")];

    /// The reports, by the server's numbers: the report's id on the wire and its length.
    static readonly (int id, int wire, int length)[] ReportShapes = [(2, 1, 5), (1, 2, 8), (3, 3, 2), (4, 4, 13)];

    readonly object gate = new();
    string name = "Manina";
    /// The phones that paired before: only they may pair again while the window is closed.
    HashSet<string> owners = new(StringComparer.OrdinalIgnoreCase);
    bool accepting;
    readonly HashSet<string> offered = new(StringComparer.OrdinalIgnoreCase);
    readonly HashSet<string> denied = new(StringComparer.OrdinalIgnoreCase);
    readonly HashSet<string> suspended = new(StringComparer.OrdinalIgnoreCase);
    bool single;

    GattServiceProvider? hidProvider;
    readonly List<GattServiceProvider> providers = [];
    /// The server's report number -> input report characteristic.
    readonly Dictionary<int, GattLocalCharacteristic> reports = [];
    readonly Dictionary<GattLocalCharacteristic, int> reportLength = [];
    /// Each phone's own values of the reports and of what it wrote: one phone never reads another's.
    readonly Dictionary<string, Dictionary<object, byte[]>> own = new(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string, DateTime> subscribedAt = new(StringComparer.OrdinalIgnoreCase);
    /// Phones known to this program: their device objects tell whether the link is up.
    readonly Dictionary<string, BluetoothLEDevice> devices = new(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string, GattSession> sessions = new(StringComparer.OrdinalIgnoreCase);
    readonly HashSet<string> seen = new(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string, (int count, DateTime last)> asked = new(StringComparer.OrdinalIgnoreCase);
    readonly HashSet<string> sending = new(StringComparer.OrdinalIgnoreCase);
    /// The pairing this side asked for, by device, while it runs: a read held for it waits on it.
    readonly Dictionary<string, Task> pairing = new(StringComparer.OrdinalIgnoreCase);
    /// Links to each owner that ended before it listened, one after another; and the owners that listened on the
    /// link that is up now. An iPhone that no longer has this PC's bond takes the link and drops it without ever
    /// subscribing, and Windows makes a new one at once: without counting, it says "reaching the iPhone" forever.
    readonly Dictionary<string, int> lost = new(StringComparer.OrdinalIgnoreCase);
    readonly HashSet<string> listened = new(StringComparer.OrdinalIgnoreCase);
    /// When the first of those links ended, and the owners whose pairing was already given up on this run of drops.
    readonly Dictionary<string, DateTime> lostSince = new(StringComparer.OrdinalIgnoreCase);
    readonly HashSet<string> givenUp = new(StringComparer.OrdinalIgnoreCase);
    const int LostLinks = 3;
    /// How long the links must go on dropping without listening before the bond counts as gone on the phone. An
    /// iPhone that still has it can take and drop the link a few times while the helper starts: on our test PC,
    /// three drops 1.3 s apart within 4 s of a server start, which removed a good pairing. One that lost it keeps
    /// dropping for as long as it is near.
    static readonly TimeSpan LostFor = TimeSpan.FromSeconds(60);

    /// A Bluetooth helper that is not this one advertises under this PC's name (one left by `manina serve --stop keep`
    /// and a second started by a server of another config dir, reproduced on our test PC): the iPhone takes a link
    /// from either, finds the keyboard not listening and drops it, which is no sign that it lost its pairing. These
    /// are the radios running now, each told by a file it holds open for as long as it runs.
    static readonly DateTime StartedAt = DateTime.UtcNow;
    static readonly string LockPrefix = Path.Combine(Path.GetTempPath(), "manina-radio-");
    FileStream? myLock = HoldLock();
    DateTime otherSeen = DateTime.MinValue;
    readonly HashSet<string> heldSaid = new(StringComparer.OrdinalIgnoreCase);
    /// How long after the last time another radio was there, or after this one started, drops still say nothing.
    static readonly TimeSpan HoldFor = TimeSpan.FromMinutes(2);

    static FileStream? HoldLock()
    {
        try { return new FileStream($"{LockPrefix}{Environment.ProcessId}.lock", FileMode.Create, FileAccess.Write, FileShare.Read, 1, FileOptions.DeleteOnClose); }
        catch (Exception e) { Program.Log($"radio lock: {e.Message}"); return null; }
    }

    /// The pids of the other radios running now.
    static List<int> OtherRadios()
    {
        var found = new List<int>();
        try
        {
            foreach (var f in Directory.GetFiles(Path.GetTempPath(), "manina-radio-*.lock"))
            {
                if (!int.TryParse(Path.GetFileNameWithoutExtension(f)["manina-radio-".Length..], out var pid) || pid == Environment.ProcessId) continue;
                try
                {
                    using var p = System.Diagnostics.Process.GetProcessById(pid);
                    if (p.ProcessName.Equals("manina-helper", StringComparison.OrdinalIgnoreCase)) found.Add(pid);
                }
                catch (ArgumentException) { } // gone: the file stayed
            }
        }
        catch (IOException) { }
        return found;
    }

    /// Why the pairing must be kept when links dropped without listening, or null when the drops may count: another
    /// radio runs or ran a moment ago (the contest, not the phone, ended the links), or this one just started.
    internal static string? HoldBond(TimeSpan helperAge, int others, TimeSpan sinceOther)
    {
        if (others > 0) return $"{others} other Bluetooth helper(s) advertise under this PC's name";
        if (sinceOther < HoldFor) return $"another Bluetooth helper advertised {sinceOther.TotalSeconds:0} s ago";
        if (helperAge < HoldFor) return $"this helper started {helperAge.TotalSeconds:0} s ago";
        return null;
    }

    /// Whether `links` links in a row, the first ended `since` ago, all dropped without listening say that the
    /// phone no longer has this PC's pairing: several of them, and over a minute, not only in a quick burst.
    internal static bool BondGone(int links, TimeSpan since) => links >= LostLinks && since >= LostFor;
    /// Next attempt for an owner. If a link ended before it listened, wait 1 s after the first such link,
    /// doubling to 30 s, until it listens. Reached for every second, an iPhone without this PC's bond took the link and
    /// dropped it about once a second for hours on our test PC. One that listened is reached for at once.
    readonly Dictionary<string, DateTime> reachAfter = new(StringComparer.OrdinalIgnoreCase);
    /// Phones whose classic Bluetooth pairing with this PC was looked for, once each while the helper runs.
    readonly HashSet<string> classicChecked = new(StringComparer.OrdinalIgnoreCase);
    /// Since when each owner's link has been up without the phone listening; when the phone last asked anything
    /// (read, wrote, subscribed); and the owners told about a link they hold but do not use (`Unused`).
    readonly Dictionary<string, DateTime> upUnheard = new(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string, DateTime> heard = new(StringComparer.OrdinalIgnoreCase);
    readonly HashSet<string> unusedSaid = new(StringComparer.OrdinalIgnoreCase);
    /// How long a phone may hold the link without asking anything before it is said to hold one it does not use. On
    /// our test PC an iPhone that uses the link reads within a second of it coming up or of the helper publishing.
    static readonly TimeSpan UnusedAfter = TimeSpan.FromSeconds(20);
    string? lastReady;
    /// Kept in a field: a radio object nobody holds stops telling when Bluetooth is turned on or off.
    Windows.Devices.Radios.Radio? radio;
    bool published;
    /// Started once (`init`): an `init` from a later server (the helper stays between servers: `radio --pipe`) says
    /// what there is again, and publishes nothing anew.
    bool started;
    /// One publishing or advertising again at a time: Bluetooth turned on calls it while a first one may still run.
    readonly SemaphoreSlim advertiseGate = new(1, 1);
    /// Backoff shared by initial publication and resuming an interrupted advertisement.
    int publishFailures;
    int publishWaiting;

    public async Task Run()
    {
        // Served on a pipe, the helper stays between servers while a phone is paired; no window stays open then.
        Program.Stays = () => { lock (gate) return owners.Count > 0; };
        Program.Detached = () => { lock (gate) accepting = false; };
        await foreach (var m in Program.InputLines())
        {
            try { await Input(m); }
            catch (Exception e) { Program.Emit(new JsonObject { ["event"] = "error", ["message"] = e.Message }); }
        }
        Stop();
    }

    void Stop()
    {
        lock (gate)
        {
            foreach (var p in providers) try { p.StopAdvertising(); } catch { }
            foreach (var s in sessions.Values) s?.Dispose();
        }
        Environment.Exit(0);
    }

    /// The links kept to phones that are no longer owners are let go: Windows would keep reconnecting them.
    void LetGo()
    {
        foreach (var id in sessions.Keys.Where(id => !owners.Contains(id)).ToList())
        {
            sessions[id]?.Dispose();
            sessions.Remove(id);
            reachAfter.Remove(id);
        }
        foreach (var id in devices.Keys.Where(id => !owners.Contains(id)).ToList())
        {
            devices[id].Dispose();
            devices.Remove(id);
        }
    }

    /// A device id as the log says it: its last part, the two addresses.
    static string Short(string id) => id.Length > 17 ? id[^17..] : id;

    static void Setup(string stage)
    {
        Program.Log($"setup: {stage}");
        Program.Emit(new JsonObject { ["event"] = "setup", ["stage"] = stage });
    }

    bool Allowed(string id) => !denied.Contains(id) && (owners.Contains(id) || accepting);

    bool Connected(string id) =>
        !devices.TryGetValue(id, out var d) || d.ConnectionStatus == BluetoothConnectionStatus.Connected;

    /// The report numbers this phone listens to now: subscribed on a link that is up.
    HashSet<int> Subscriptions(string id)
    {
        var set = new HashSet<int>();
        if (!Connected(id)) return set;
        foreach (var (number, ch) in reports)
            if (Live(ch).Any(c => Same(c.Session.DeviceId.Id, id))) set.Add(number);
        return set;
    }

    /// The phones subscribed to a report on a session that is still open: Windows can list one whose session closed.
    static IEnumerable<GattSubscribedClient> Live(GattLocalCharacteristic ch) =>
        ch.SubscribedClients.Where(c => c.Session.SessionStatus == GattSessionStatus.Active);

    static bool Same(string a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

    IEnumerable<string> Subscribers() =>
        reports.Values.SelectMany(ch => Live(ch).Select(c => c.Session.DeviceId.Id))
            .Distinct(StringComparer.OrdinalIgnoreCase);

    /// A phone's HID host listens: it subscribed on its bonded link, as Radio.swift's `ready`.
    bool Ready(string id) => !suspended.Contains(id) && Allowed(id) && Subscriptions(id).Contains(2);

    string? SinglePhone() =>
        Subscribers().Where(Ready).OrderBy(id => subscribedAt.GetValueOrDefault(id)).LastOrDefault();

    void ReportState(bool always = false)
    {
        var now = single
            ? (SinglePhone() is { } one ? [one] : new List<string>())
            : Subscribers().Where(Ready).OrderBy(x => x, StringComparer.Ordinal).ToList();
        var touch = now.Where(id => Subscriptions(id).Contains(4)).ToList();
        var key = string.Join("\n", now) + "|" + string.Join("\n", touch);
        foreach (var id in now) { listened.Add(id); lost.Remove(id); lostSince.Remove(id); givenUp.Remove(id); reachAfter.Remove(id); }
        foreach (var id in now) if (classicChecked.Add(id)) _ = DropClassic(id);
        Explain(now);
        if (!always && lastReady == key) return;
        lastReady = key;
        if (single)
            Program.Emit(new JsonObject
            {
                ["event"] = "hid", ["ready"] = now.Count > 0, ["id"] = now.FirstOrDefault(),
                ["detail"] = now.Count == 0 ? "waiting for the iPhone to connect and pair" : "the iPhone is listening to the keyboard and pointer",
            });
        else
            Program.Emit(new JsonObject { ["event"] = "hid", ["ready"] = new JsonArray(now.Select(x => (JsonNode?)x).ToArray()),
                ["touch"] = new JsonArray(touch.Select(x => (JsonNode?)x).ToArray()) });
    }

    string lastWhy = "";

    /// Why an owner is not listening, in the helper's log when that changes: what tells a link that is up from one
    /// that is not, and a phone that never subscribed from one that said it is suspended.
    void Explain(List<string> listening)
    {
        var why = string.Join("; ", owners.Where(id => !listening.Contains(id, StringComparer.OrdinalIgnoreCase)).Select(id =>
        {
            var link = devices.TryGetValue(id, out var d) ? d.ConnectionStatus.ToString() : "unknown";
            var session = sessions.TryGetValue(id, out var gs) ? (gs == null ? "opening" : gs.SessionStatus.ToString()) : "none";
            var subs = string.Join(",", Subscriptions(id));
            var heard = Subscribers().Any(s => Same(s, id));
            return $"{(id.Length > 17 ? id[^17..] : id)}: link {link}, session {session}, subscribed [{subs}]{(heard ? "" : " (none at all)")}{(suspended.Contains(id) ? ", suspended" : "")}";
        }));
        if (why == lastWhy) return;
        lastWhy = why;
        if (why.Length > 0) Program.Log($"not listening: {why}");
    }

    void Adopt()
    {
        if (!accepting) return;
        if (single)
        {
            var phone = SinglePhone();
            if (phone == null || owners.Contains(phone)) return;
            owners = new(StringComparer.OrdinalIgnoreCase) { phone };
            LetGo();
            Program.Emit(new JsonObject { ["event"] = "paired", ["id"] = phone });
            return;
        }
        foreach (var id in Subscribers().ToList())
        {
            if (offered.Contains(id) || !Allowed(id) || owners.Contains(id) || Subscriptions(id).Count == 0) continue;
            offered.Add(id);
            owners.Add(id);
            Program.Emit(new JsonObject { ["event"] = "paired", ["id"] = id });
        }
    }

    // ---- Devices, links and pairing ----

    async Task<BluetoothLEDevice?> Device(string id)
    {
        lock (gate) if (devices.TryGetValue(id, out var known)) return known;
        BluetoothLEDevice? d = null;
        try { d = await BluetoothLEDevice.FromIdAsync(id); } catch { }
        if (d == null) return null;
        lock (gate)
        {
            if (devices.TryGetValue(id, out var raced)) { d.Dispose(); return raced; }
            devices[id] = d;
        }
        d.ConnectionStatusChanged += (_, _) =>
        {
            lock (gate)
            {
                // A suspend said on a link that is gone is not carried to the next: iOS need not say it is back.
                if (d.ConnectionStatus == BluetoothConnectionStatus.Disconnected)
                {
                    suspended.Remove(id);
                    LinkEnded(id);
                }
                Dropped();
                ReachPhones();
            }
        };
        return d;
    }

    /// A link to an owner ended: one that never listened on it counts toward the bond being gone on the phone.
    void LinkEnded(string id)
    {
        if (!owners.Contains(id) || listened.Remove(id) || State() != 5)
        {
            lost.Remove(id); lostSince.Remove(id); givenUp.Remove(id); reachAfter.Remove(id);
            return;
        }
        var now = DateTime.UtcNow;
        lost[id] = lost.GetValueOrDefault(id) + 1;
        if (lost[id] == 1) lostSince[id] = now;
        reachAfter[id] = now.AddSeconds(Math.Min(30, Math.Pow(2, lost[id] - 1)));
        var others = OtherRadios();
        if (others.Count > 0) otherSeen = now;
        if (!BondGone(lost[id], now - lostSince[id])) return;
        if (HoldBond(now - StartedAt, others.Count, now - otherSeen) is { } held)
        {
            // The drops so far were not the phone's doing: counted anew once nothing else is in the way.
            if (heldSaid.Add(held.Split(' ')[0] + id)) Program.Log($"{Short(id)} dropped {lost[id]} links without listening, but the pairing is kept: {held} (pids {string.Join(", ", others)})");
            lost.Remove(id); lostSince.Remove(id); givenUp.Remove(id);
            return;
        }
        // Said for this phone alone: the PC's other phones may be fine.
        Program.Emit(new JsonObject { ["event"] = "setup", ["stage"] = Unbonded, ["id"] = id });
        if (givenUp.Add(id))
        {
            Program.Log($"{Short(id)} dropped {lost[id]} links without listening over {(now - lostSince[id]).TotalSeconds:0} s");
            _ = Unpair(id, "unbonded");
        }
    }

    /// An owner whose link has been up UnusedAfter, published to, without the phone asking anything on it: the iPhone
    /// holds a link its keyboard host does not use. Reproduced on our test PC and iPhone 15: the iPhone was the link's
    /// central, its log said the PC's "service changed" came "for an unknown device" and it ignored it, across helper
    /// restarts, until Bluetooth was turned off and on on the iPhone. Nothing this side drops that link but removing
    /// the pairing (the helper ending, the device disabled, a new advertisement do not), which would leave the iPhone
    /// with a pairing Windows no longer has: the server is told (`unused`), once per link, and tells the person the one step that works.
    void LookForUnused()
    {
        var now = DateTime.UtcNow;
        foreach (var id in owners)
        {
            var up = published && devices.TryGetValue(id, out var d) && d.ConnectionStatus == BluetoothConnectionStatus.Connected
                && Subscriptions(id).Count == 0;
            if (!up) { upUnheard.Remove(id); unusedSaid.Remove(id); continue; }
            if (!upUnheard.TryGetValue(id, out var since)) { upUnheard[id] = now; continue; }
            if (heard.TryGetValue(id, out var asked) && asked >= since) { upUnheard[id] = now; continue; }
            if (now - since < UnusedAfter || !unusedSaid.Add(id)) continue;
            Program.Log($"{Short(id)} holds the link {(int)(now - since).TotalSeconds} s without asking anything on it");
            Program.Emit(new JsonObject { ["event"] = "unused", ["id"] = id });
        }
    }

    /**
     * Remove Windows' own LE pairing with a phone. When the iPhone has lost its pairing and Windows still holds one,
     * Windows drops the iPhone's new pairing request without a word (no event, no prompt), so the phone can never
     * pair again until the old one is removed. `why`: "forget" (the person forgot the phone: removed even while it
     * listens), "pair" (a window opens for a phone that does not listen) or "unbonded" (it links and drops without
     * listening). Works from the person's own session, where the helper runs (AccessDenied from a service or ssh).
     */
    async Task Unpair(string id, string why)
    {
        try
        {
            var pairing = (await DeviceInformation.CreateFromIdAsync(id)).Pairing;
            if (!pairing.IsPaired) return;
            if (why != "forget")
                lock (gate) if (Subscriptions(id).Contains(2)) return;
            // A window opened for a phone whose link is up and has not dropped without listening: the iPhone itself
            // keeps that link, encrypted with this pairing, so it still has it. Removed, the link drops and the iPhone
            // keeps a pairing Windows no longer has (reproduced on our test PC and phone): it can neither come back
            // nor pair again until it forgets this PC. An iPhone that lost the pairing links and drops (`lost`).
            if (why == "pair" && await Device(id) is { ConnectionStatus: BluetoothConnectionStatus.Connected })
                lock (gate)
                    if (lost.GetValueOrDefault(id) == 0)
                    {
                        Program.Log($"Windows' pairing of {Short(id)} kept: the iPhone holds the link with it");
                        return;
                    }
            var result = await pairing.UnpairAsync();
            var removed = result.Status is DeviceUnpairingResultStatus.Unpaired or DeviceUnpairingResultStatus.AlreadyUnpaired;
            Program.Log($"Windows' old pairing of {Short(id)} ({why}): {(removed ? "removed" : $"not removed, {result.Status}")}");
            if (why != "forget") Program.Emit(new JsonObject { ["event"] = "bond", ["id"] = id, ["removed"] = removed, ["status"] = result.Status.ToString() });
            if (removed) lock (gate) { classicChecked.Remove(id); asked.Remove(id); }
        }
        catch (Exception e) { Program.Log($"Windows' old pairing of {Short(id)} ({why}): {e.Message}"); }
    }

    /// What the person does when the iPhone dropped LostLinks links in a row without listening.
    static readonly string Unbonded =
        $"the iPhone takes the Bluetooth link and drops it without listening: most likely it no longer has {Environment.MachineName} as a paired device. " +
        $"On the iPhone: Settings > Bluetooth; if {Environment.MachineName} is under My Devices, tap (i) > Forget This Device; " +
        $"if it is under Settings > Accessibility > Touch > AssistiveTouch > Devices > Bluetooth Devices, forget it there too. " +
        $"Then run `manina iphone pair` and tap {Environment.MachineName} under Other Devices";

    const string Container = "System.Devices.ContainerId";

    /// Windows also pairs the phone over classic Bluetooth (as a speaker and hands-free device) beside Manina's
    /// keyboard and pointer, and the iPhone then lists this PC twice under My Devices, both under the PC's name. The
    /// classic pairing is the same phone (the same container) and is no use to Manina: it is removed, and the iPhone
    /// drops its entry with it.
    static async Task DropClassic(string id)
    {
        try
        {
            var le = await DeviceInformation.CreateFromIdAsync(id, [Container]);
            if (le.Properties.GetValueOrDefault(Container) is not Guid phone) return;
            var classic = await DeviceInformation.FindAllAsync(BluetoothDevice.GetDeviceSelectorFromPairingState(true), [Container]);
            foreach (var d in classic)
            {
                if (d.Properties.GetValueOrDefault(Container) is not Guid other || other != phone) continue;
                var result = await d.Pairing.UnpairAsync();
                Program.Log($"classic pairing of {Short(id)} removed: {result.Status}");
            }
        }
        catch (Exception e) { Program.Log($"classic pairing: {e.Message}"); }
    }

    /// A phone does not come back by itself to a keyboard that advertises: keep the link to each owner.
    void ReachPhones()
    {
        if (State() != 5) return;
        foreach (var id in owners.ToList())
        {
            if (reachAfter.TryGetValue(id, out var after) && DateTime.UtcNow < after) continue;
            // A session Windows closed (Bluetooth turned off, a long drop) never opens again by itself: a new one is
            // made. Kept, the phone stayed "reaching" until the helper was started again.
            if (sessions.TryGetValue(id, out var held))
            {
                if (held == null || held.SessionStatus != GattSessionStatus.Closed) continue;
                held.Dispose();
                sessions.Remove(id);
                Program.Log($"reach {id}: the link Windows kept was closed, making a new one");
            }
            // A new session can still say Closed while Windows reaches an absent phone.
            // Give MaintainConnection time to work across state polls. ReportState clears
            // this wait as soon as HID is ready, and LinkEnded handles actual link loss.
            reachAfter[id] = DateTime.UtcNow.AddSeconds(10);
            sessions[id] = null!;
            _ = Task.Run(async () =>
            {
                try
                {
                    var d = await Device(id);
                    if (d == null) { lock (gate) Unreached(id); return; }
                    var s = await GattSession.FromDeviceIdAsync(d.BluetoothDeviceId);
                    lock (gate)
                    {
                        // Let go meanwhile, or reached by another try (let go and taken again): this one is not kept.
                        if (!owners.Contains(id) || !sessions.TryGetValue(id, out var held) || held != null) { s.Dispose(); Unreached(id); return; }
                        s.MaintainConnection = true;
                        sessions[id] = s;
                    }
                    Setup("reaching the iPhone");
                }
                catch (Exception e)
                {
                    lock (gate) Unreached(id);
                    Program.Log($"reach {id}: {e.Message}");
                }
            });
        }
    }

    /// A try to reach a phone ended without a link: its place is freed, unless another try's link holds it.
    void Unreached(string id)
    {
        if (sessions.TryGetValue(id, out var held) && held == null) sessions.Remove(id);
    }

    /// Asked for while a phone may pair, and again while it is not bonded (iOS ignores a request that follows a
    /// failed pairing too closely).
    Task RequestPairing(string id, bool read = false)
    {
        if (seen.Add(id)) Program.Log($"seen: {Short(id)} read before pairing (accepting {accepting}, allowed {Allowed(id)})");
        if (!accepting || !Allowed(id)) return Task.CompletedTask;
        if (pairing.TryGetValue(id, out var running)) return running;
        // One pairing at a time: an iPhone forgotten and found again comes back under a new address while its old one
        // is still seen, and two pairings with the one phone both fail (reproduced on our test PC and phone).
        if (pairing.Count > 0) return Task.CompletedTask;
        var (count, last) = asked.GetValueOrDefault(id);
        // A read is the phone itself asking now (it was tapped): it is not kept waiting for the spacing a failed
        // attempt left, which may have come from a sweep over phones seen before.
        if (count >= 10 || (!read && DateTime.UtcNow - last < TimeSpan.FromSeconds(12)))
        {
            if (read) Program.Log($"pairing {Short(id)} not asked again: asked {count} times");
            return Task.CompletedTask;
        }
        // The spacing starts now; an attempt is counted only where `Pair` asks: a sweep over a phone seen before and no
        // longer on a link (every second while the window is open) would else use up its ten tries in two minutes, and
        // the phone tapped after that would be refused ("Connection Unsuccessful").
        asked[id] = (count, DateTime.UtcNow);
        var task = Task.Run(async () =>
        {
            try { await Pair(id); }
            catch (Exception e) { Setup($"Bluetooth pairing failed: {e.Message}"); }
            finally { lock (gate) pairing.Remove(id); }
        });
        pairing[id] = task;
        return task;
    }

    /// The appearance categories (Bluetooth Assigned Numbers, appearance >> 6) of what may pair as an iPhone: unknown
    /// (what an iPhone gives) and phone. A computer or anything else that connects while a window is open (a Mac
    /// looking at the PC's services) is never asked to pair.
    internal static bool MayBePhone(ushort appearance) => (appearance >> 6) is 0 or 1;

    async Task Pair(string id)
    {
        var d = await Device(id);
        if (d == null) return;
        // Read afresh: the device kept from before still says paired after the pairing was removed in Windows'
        // settings, and nothing would pair that iPhone again until the helper restarts.
        var pairing = (await DeviceInformation.CreateFromIdAsync(id)).Pairing;
        if (pairing.IsPaired) { Paired(id); return; }
        // Only a device on a link now: an address the phone left (it took a new one) is never asked.
        if (d.ConnectionStatus != BluetoothConnectionStatus.Connected) return;
        var appearance = d.Appearance?.RawValue ?? 0;
        if (!MayBePhone(appearance))
        {
            Program.Log($"not asked to pair: {Short(id)} is no phone (appearance 0x{appearance:X4})");
            return;
        }
        lock (gate) asked[id] = (asked.GetValueOrDefault(id).count + 1, DateTime.UtcNow);
        Setup("requesting Bluetooth pairing");
        var custom = pairing.Custom;
        void accept(DeviceInformationCustomPairing _, DevicePairingRequestedEventArgs a)
        {
            bool ok;
            lock (gate) ok = Allowed(id);
            Setup(ok ? "accepting Bluetooth pairing" : "Bluetooth pairing denied: not the paired iPhone");
            if (ok) a.Accept();
        }
        custom.PairingRequested += accept;
        try
        {
            var kinds = DevicePairingKinds.ConfirmOnly | DevicePairingKinds.ConfirmPinMatch | DevicePairingKinds.DisplayPin;
            var result = await custom.PairAsync(kinds, DevicePairingProtectionLevel.Encryption);
            if (result.Status is DevicePairingResultStatus.Paired or DevicePairingResultStatus.AlreadyPaired) Paired(id);
            else
            {
                Setup($"Bluetooth pairing failed: {result.Status}");
                Program.Log($"pairing {Short(id)}: {result.Status}");
            }
        }
        finally { custom.PairingRequested -= accept; }
    }

    void Paired(string id)
    {
        lock (gate)
        {
            Setup("Bluetooth pairing complete");
            reachAfter.Remove(id);
            if (single)
            {
                if (owners.Contains(id)) return;
                owners = new(StringComparer.OrdinalIgnoreCase) { id };
                LetGo();
            }
            else
            {
                if (!owners.Add(id)) return;
                offered.Add(id);
            }
            // Paired now, on the iPhone: the newest pairing, taken before any device that only began to listen (`Adopt`).
            Program.Emit(new JsonObject { ["event"] = "paired", ["id"] = id, ["fresh"] = true });
            ReachPhones();
            ReportState();
        }
    }

    void Seen(string id)
    {
        _ = Device(id);
        lock (gate) RequestPairing(id);
    }

    // ---- The GATT database ----

    async Task<bool> Start()
    {
        var adapter = await BluetoothAdapter.GetDefaultAsync();
        if (adapter == null)
        {
            Program.Emit(new JsonObject { ["event"] = "radio", ["state"] = 2 });
            Program.Emit(new JsonObject { ["event"] = "error", ["message"] = "this PC has no Bluetooth adapter" });
            return false;
        }
        if (!adapter.IsLowEnergySupported || !adapter.IsPeripheralRoleSupported)
        {
            Program.Emit(new JsonObject { ["event"] = "radio", ["state"] = 2 });
            Program.Emit(new JsonObject { ["event"] = "error", ["message"] = "this PC's Bluetooth radio cannot act as a keyboard (no LE peripheral role)" });
            return false;
        }
        radio = await adapter.GetRadioAsync();
        // Bluetooth turned on later (or again): the services are published then, or advertised again.
        if (radio != null) radio.StateChanged += (_, _) =>
        {
            Program.Emit(new JsonObject { ["event"] = "radio", ["state"] = State() });
            if (State() == 5) _ = Task.Run(() => Advertise());
            else lock (gate)
            {
                // Time with the adapter off is not evidence that a phone forgot its pairing.
                lost.Clear();
                lostSince.Clear();
                givenUp.Clear();
                reachAfter.Clear();
            }
        };
        Program.Emit(new JsonObject { ["event"] = "radio", ["state"] = State() });
        return State() == 5 && await Advertise();
    }

    /// A window opened while Bluetooth is turned off (Quick Settings, or airplane mode): no phone can pair, and the
    /// person is about to pair one, so it is turned on, as Windows lets an app do unless "Let apps control device
    /// radios" is off. Turned off in Device Manager (Disabled) it is left so; the server then says how to turn it on.
    async Task TurnOn()
    {
        if (radio == null || radio.State != RadioState.Off) return;
        try
        {
            var access = await Windows.Devices.Radios.Radio.RequestAccessAsync();
            if (access != RadioAccessStatus.Allowed) { Program.Log($"Bluetooth is off and Windows does not let Manina turn it on ({access})"); return; }
            var result = await radio.SetStateAsync(RadioState.On);
            Program.Log($"Bluetooth was off: turned on for the pairing ({result})");
        }
        catch (Exception e) { Program.Log($"Bluetooth is off and could not be turned on: {e.Message}"); }
    }

    int State() => radio?.State switch
    {
        RadioState.On => 5,
        RadioState.Off => 4,
        RadioState.Disabled => 4,
        _ => 0,
    };

    /// Publishes the GATT database and advertises it, the first time; again after Bluetooth was off, advertises what
    /// stopped and reaches the phones again. A first publishing that fails leaves nothing behind, so the next tries anew.
    async Task<bool> Advertise()
    {
        await advertiseGate.WaitAsync();
        try
        {
            if (State() != 5) return false; // turned off again meanwhile: the radio's state says so
            if (!published)
            {
                try { published = await Publish(); }
                catch (Exception e)
                {
                    if (State() == 5) Program.Emit(new JsonObject { ["event"] = "error", ["message"] = $"could not publish the keyboard: {e.Message}" });
                    else Program.Log($"publish: {e.Message}");
                }
                if (!published) { Unpublish(); PublishLater(); return false; }
                publishFailures = 0;
            }
            else
            {
                List<GattServiceProvider> all;
                GattServiceProvider? hid;
                lock (gate) (all, hid) = (providers.ToList(), hidProvider);
                foreach (var p in all)
                    if (p.AdvertisementStatus != GattServiceProviderAdvertisementStatus.Started)
                        try { p.StartAdvertising(new GattServiceProviderAdvertisingParameters { IsConnectable = true, IsDiscoverable = p == hid }); }
                        catch (Exception e)
                        {
                            if (p == hid && State() == 5) Program.Emit(new JsonObject { ["event"] = "error", ["message"] = $"could not advertise again: {e.Message}" });
                            else Program.Log($"advertise again: {e.Message}");
                        }
                // Still advertising (Windows kept it through, or said so before the radio's state came): no new start
                // tells the server, so this does.
                if (hid?.AdvertisementStatus == GattServiceProviderAdvertisementStatus.Started && State() == 5)
                {
                    publishFailures = 0;
                    Program.Emit(new JsonObject { ["event"] = "radio", ["state"] = State() });
                    Program.Emit(new JsonObject { ["event"] = "advertising" });
                }
                // StartAdvertising can throw or return without a status change after a power cycle.
                // Keep the existing services and subscriptions, and check again after the delay.
                else PublishLater();
            }
            lock (gate)
            {
                // Bluetooth just came on. Retry now without shortening the backoff for a lost bond.
                foreach (var id in owners) if (!lost.ContainsKey(id)) reachAfter.Remove(id);
                ReachPhones();
                ReportState(always: true);
            }
            return true;
        }
        finally { advertiseGate.Release(); }
    }

    /// Retry while Bluetooth is on. Right after the PC starts, signs in or turns Bluetooth back on,
    /// Windows can take longer than the wait to start advertising (it said Aborted and nothing more), and with
    /// nothing advertised the iPhone connects but finds no keyboard (paired, not connected) until the server restarts.
    /// 5 s, then twice as long each time up to a minute, for as long as it fails.
    void PublishLater()
    {
        if (State() != 5 || Interlocked.Exchange(ref publishWaiting, 1) != 0) return;
        var wait = Math.Min(60, 5 << Math.Min(Interlocked.Increment(ref publishFailures) - 1, 4));
        Program.Log($"publishing again in {wait} s");
        _ = Task.Run(async () =>
        {
            await Task.Delay(wait * 1000);
            Interlocked.Exchange(ref publishWaiting, 0);
            lock (gate) if (hidProvider?.AdvertisementStatus == GattServiceProviderAdvertisementStatus.Started) return;
            await Advertise();
        });
    }

    /// What a failed publishing made, dropped.
    void Unpublish()
    {
        lock (gate)
        {
            foreach (var p in providers) try { p.StopAdvertising(); } catch { }
            providers.Clear();
            reports.Clear();
            reportLength.Clear();
            hidProvider = null;
        }
    }

    /// The GATT database and its advertising; once.
    async Task<bool> Publish()
    {
        var enc = GattProtectionLevel.EncryptionRequired;
        var hid = await Provider(Sig(0x1812));
        lock (gate) hidProvider = hid;
        var service = hid.Service;
        // What the keyboard and pointer are (HID Information, the Report Map, each report's Reference, Protocol Mode) is
        // read without encryption: the phone's first read of it reaches this side before any pairing, and this side
        // pairs it then (Serve), accepting by itself. Were they encrypted, the phone would start the pairing itself on
        // its first read, and Windows would wait for someone at the PC to allow it (BTHUSB 29/37 after 30 s; the iPhone
        // says "Connection Unsuccessful"). The reports themselves and subscribing to them stay encrypted.
        var open = GattProtectionLevel.Plain;
        await Readable(service, 0x2A4A, [0x11, 1, 0, 3], open);
        await Readable(service, 0x2A4B, [.. MouseMap, .. KeyboardMap, .. ConsumerMap, .. TouchMap], open);
        await Writable(service, 0x2A4C, GattCharacteristicProperties.WriteWithoutResponse, null, enc, (id, v) =>
        {
            if (v[0] == 0) suspended.Add(id); else suspended.Remove(id);
        });
        await Writable(service, 0x2A4E, GattCharacteristicProperties.Read | GattCharacteristicProperties.WriteWithoutResponse, [1], enc, null);
        foreach (var shape in ReportShapes)
        {
            // Keep the LED at its old position for peers with cached handles.
            if (shape.id == 4)
            {
                var led = await Writable(service, 0x2A4D,
                    GattCharacteristicProperties.Read | GattCharacteristicProperties.Write | GattCharacteristicProperties.WriteWithoutResponse, [0], enc, null);
                await Reference(led, 2, 2, open);
            }
            var ch = await Characteristic(service, 0x2A4D, new GattLocalCharacteristicParameters
            {
                CharacteristicProperties = GattCharacteristicProperties.Read | GattCharacteristicProperties.Notify,
                ReadProtectionLevel = enc,
                WriteProtectionLevel = enc, // subscribing too (its descriptor is written), as the Mac's notifyEncryptionRequired
            });
            await Reference(ch, shape.wire, 1, open);
            var empty = new byte[shape.length];
            Serve(ch, empty);
            lock (gate)
            {
                reports[shape.id] = ch;
                reportLength[ch] = shape.length;
            }
            var number = shape.id;
            ch.SubscribedClientsChanged += (c, _) => Subscribed(c, number);
        }
        var maximum = await Readable(service, 0x2A4D, [2], enc);
        await Reference(maximum, 5, 3, open);

        // The phone reads these before the link is bonded: that is how this side learns who to ask for pairing.
        try
        {
            var battery = await Provider(Sig(0x180F));
            await Readable(battery.Service, 0x2A19, [100], GattProtectionLevel.Plain);
        }
        catch (Exception e) { Program.Log($"battery service: {e.Message}"); }
        try
        {
            var info = await Provider(Sig(0x180A));
            await Readable(info.Service, 0x2A29, "Manina"u8.ToArray(), GattProtectionLevel.Plain);
            // The PnP ID the pointer's travel was measured with.
            await Readable(info.Service, 0x2A50, [2, 0x3A, 0x30, 0x1F, 0x84, 0x01, 0x01], GattProtectionLevel.Plain);
        }
        catch (Exception e) { Program.Log($"device information service: {e.Message}"); }

        var started = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var everStarted = false;
        hid.AdvertisementStatusChanged += (sender, a) =>
        {
            Program.Log($"advertisement: {a.Status} ({a.Error})");
            lock (gate) if (hid != hidProvider) return; // from a publishing that failed and was undone
            // Each start, the first or after Bluetooth was turned off and on, is told: the server counts advertising
            // from it.
            if (a.Status == GattServiceProviderAdvertisementStatus.Started)
            {
                publishFailures = 0;
                everStarted = true;
                started.TrySetResult(true);
                if (State() == 5)
                {
                    Program.Emit(new JsonObject { ["event"] = "radio", ["state"] = State() });
                    Program.Emit(new JsonObject { ["event"] = "advertising" });
                }
            }
            // An Aborted before Started is passing (Windows reports one while it sets advertising up): wait it out.
            // With Bluetooth off, the radio's state says so already. With it on, advertising is started again a few
            // seconds later: stopped for good, no phone could come back.
            else if (a.Status == GattServiceProviderAdvertisementStatus.Aborted && everStarted && State() == 5)
            {
                Program.Emit(new JsonObject { ["event"] = "error", ["message"] = $"advertising stopped: {a.Error}" });
                PublishLater();
            }
        };
        var parameters = new GattServiceProviderAdvertisingParameters { IsConnectable = true, IsDiscoverable = true };
        hid.StartAdvertising(parameters);
        List<GattServiceProvider> others;
        lock (gate) others = providers.Where(p => p != hid).ToList();
        foreach (var p in others)
            try { p.StartAdvertising(new GattServiceProviderAdvertisingParameters { IsConnectable = true, IsDiscoverable = false }); } catch { }
        await Task.WhenAny(started.Task, Task.Delay(10000));
        if (hid.AdvertisementStatus != GattServiceProviderAdvertisementStatus.Started)
        {
            lock (gate) hidProvider = null; // a Started coming late is not told: this publishing is undone
            if (State() == 5) Program.Emit(new JsonObject { ["event"] = "error", ["message"] = $"could not advertise: {hid.AdvertisementStatus}" });
            return false;
        }
        Setup($"advertising as {Environment.MachineName} (Windows uses the computer's name)");
        return true;
    }

    async Task<GattServiceProvider> Provider(Guid uuid)
    {
        var result = await GattServiceProvider.CreateAsync(uuid);
        if (result.Error != BluetoothError.Success) throw new InvalidOperationException($"service {uuid}: {result.Error}");
        lock (gate) providers.Add(result.ServiceProvider);
        return result.ServiceProvider;
    }

    static async Task<GattLocalCharacteristic> Characteristic(GattLocalService s, int uuid, GattLocalCharacteristicParameters p)
    {
        var result = await s.CreateCharacteristicAsync(Sig(uuid), p);
        if (result.Error != BluetoothError.Success) throw new InvalidOperationException($"characteristic {uuid:X4}: {result.Error}");
        return result.Characteristic;
    }

    static async Task Reference(GattLocalCharacteristic ch, int wire, int type, GattProtectionLevel level)
    {
        var result = await ch.CreateDescriptorAsync(Sig(0x2908), new GattLocalDescriptorParameters
        {
            ReadProtectionLevel = level,
            StaticValue = CryptographicBuffer.CreateFromByteArray([(byte)wire, (byte)type]),
        });
        if (result.Error != BluetoothError.Success) throw new InvalidOperationException($"report reference: {result.Error}");
    }

    async Task<GattLocalCharacteristic> Readable(GattLocalService s, int uuid, byte[] value, GattProtectionLevel level)
    {
        var ch = await Characteristic(s, uuid, new GattLocalCharacteristicParameters
        {
            CharacteristicProperties = GattCharacteristicProperties.Read,
            ReadProtectionLevel = level,
        });
        Serve(ch, value);
        return ch;
    }

    /// A value served on request: it tells this side which phone is reading, and each phone reads its own.
    void Serve(GattLocalCharacteristic ch, byte[] initial)
    {
        ch.ReadRequested += async (_, args) =>
        {
            // A phone gone mid-request throws here; an async void handler's exception would end the program.
            try
            {
                using var deferral = args.GetDeferral();
                var id = args.Session.DeviceId.Id;
                lock (gate) heard[id] = DateTime.UtcNow;
                var request = await args.GetRequestAsync();
                if (request == null) return;
                // A phone not paired yet, while a window is open: this side asks it to pair now, and the answer waits
                // for that (20 s at most, under the phone's 30 s): the phone reads in order, so it asks nothing that
                // needs encryption, and never starts a pairing of its own, until this one is done.
                Task first;
                lock (gate) first = owners.Contains(id) ? Task.CompletedTask : RequestPairing(id, read: true);
                if (!first.IsCompleted) await Task.WhenAny(first, Task.Delay(20_000));
                byte[] bytes;
                lock (gate) bytes = own.GetValueOrDefault(id)?.GetValueOrDefault(ch) ?? initial;
                var offset = (int)request.Offset;
                if (offset > bytes.Length) request.RespondWithProtocolError(GattProtocolError.InvalidOffset);
                else request.RespondWithValue(CryptographicBuffer.CreateFromByteArray(bytes[offset..]));
                Seen(id);
            }
            catch (Exception e) { Program.Log($"read: {e.Message}"); }
        };
    }

    async Task<GattLocalCharacteristic> Writable(GattLocalService s, int uuid, GattCharacteristicProperties props,
        byte[]? initial, GattProtectionLevel level, Action<string, byte[]>? written)
    {
        var p = new GattLocalCharacteristicParameters { CharacteristicProperties = props, WriteProtectionLevel = level };
        // Reading it is never kept back: Protocol Mode and the LED report are read by the phone while it sets up.
        if (props.HasFlag(GattCharacteristicProperties.Read)) p.ReadProtectionLevel = GattProtectionLevel.Plain;
        var ch = await Characteristic(s, uuid, p);
        if (initial != null) Serve(ch, initial);
        ch.WriteRequested += async (_, args) =>
        {
            try
            {
                using var deferral = args.GetDeferral();
                var id = args.Session.DeviceId.Id;
                lock (gate) heard[id] = DateTime.UtcNow;
                var request = await args.GetRequestAsync();
                if (request == null) return;
                CryptographicBuffer.CopyToByteArray(request.Value, out byte[] v);
                v ??= [];
                if (v.Length == 1)
                    lock (gate)
                    {
                        if (written != null) written(id, v);
                        else (own.TryGetValue(id, out var mine) ? mine : own[id] = [])[ch] = v;
                        ReportState();
                    }
                if (request.Option == GattWriteOption.WriteWithResponse) request.Respond();
            }
            catch (Exception e) { Program.Log($"write: {e.Message}"); }
        };
        return ch;
    }

    void Subscribed(GattLocalCharacteristic ch, int number)
    {
        var ids = Live(ch).Select(c => c.Session.DeviceId.Id).ToList();
        foreach (var id in ids) _ = Device(id);
        lock (gate)
        {
            foreach (var id in ids)
            {
                heard[id] = DateTime.UtcNow;
                if (!subscribedAt.ContainsKey(id) || !seen.Contains(id)) subscribedAt[id] = DateTime.UtcNow;
                RequestPairing(id);
            }
            // Gone, or no longer listening: what it reads again starts from nothing held.
            foreach (var (id, values) in own)
                if (!ids.Contains(id, StringComparer.OrdinalIgnoreCase)) values.Remove(ch);
            Setup($"a phone's subscriptions to report {number} changed ({ids.Count} listening)");
            Adopt();
            Dropped();
        }
    }

    /// A report for a phone that no longer listens is not sent: the server hears so through `hid`.
    void Dropped() => ReportState();

    // ---- Commands ----

    async Task Input(JsonObject m)
    {
        switch ((string?)m["op"])
        {
            case "init":
                lock (gate)
                {
                    name = (string?)m["name"] ?? name;
                    single = m["owners"] == null;
                    var list = single
                        ? ((string?)m["owner"] is { } one ? [one] : new List<string>())
                        : m["owners"]!.AsArray().Select(n => (string)n!).ToList();
                    owners = new(list, StringComparer.OrdinalIgnoreCase);
                    foreach (var d in m["denied"]?.AsArray() ?? []) denied.Add((string)d!);
                    accepting = (bool?)m["accepting"] == true;
                    if (started)
                    {
                        // A later server: the keyboard stayed published and advertised, and the iPhones kept listening
                        // to it (published again, an iPhone could keep the link without listening on it: reproduced on
                        // our test PC and iPhone 15). Said again for the new server, with nothing published anew.
                        LetGo();
                        Program.Emit(new JsonObject { ["event"] = "radio", ["state"] = State() });
                        if (published && hidProvider?.AdvertisementStatus == GattServiceProviderAdvertisementStatus.Started)
                            Program.Emit(new JsonObject { ["event"] = "advertising" });
                        ReachPhones();
                        ReportState(always: true);
                        break;
                    }
                    started = true;
                }
                await Start(); // reaches the phones once advertising
                break;
            case "owners":
                lock (gate)
                {
                    owners = new(m["ids"]!.AsArray().Select(n => (string)n!), StringComparer.OrdinalIgnoreCase);
                    LetGo();
                    Dropped();
                    ReachPhones();
                }
                break;
            case "accept":
                lock (gate)
                {
                    accepting = (bool?)m["on"] == true;
                    if (accepting) { offered.Clear(); asked.Clear(); }
                    Adopt();
                    Dropped();
                    if (accepting) foreach (var id in seen.ToList()) RequestPairing(id);
                }
                if ((bool?)m["on"] == true) await TurnOn();
                break;
            case "deny":
                lock (gate)
                {
                    var id = (string?)m["id"];
                    if (id == null) return;
                    denied.Add(id);
                    owners.Remove(id);
                    LetGo();
                    ReportState(always: true);
                }
                break;
            case "identity":
                break; // A macOS notion: Windows resolves a phone's private address itself.
            case "state":
                lock (gate)
                {
                    ReachPhones();
                    foreach (var id in seen.ToList()) RequestPairing(id);
                    ReportState(always: true);
                    LookForUnused();
                }
                break;
            case "unpair":
                foreach (var id in m["ids"]?.AsArray() ?? []) await Unpair((string)id!, (string?)m["why"] ?? "pair"); // before a "stop" that follows
                break;
            case "stop":
                Stop();
                break;
            case "hid":
                await Hid(m); // in order, each sent before the next is read (sent from beside this loop, the pointer went astray)
                break;
        }
    }

    async Task Hid(JsonObject m)
    {
        var ticket = (int?)m["ticket"];
        if (ticket == null) return;
        GattLocalCharacteristic? ch;
        GattSubscribedClient? client;
        byte[] data;
        string? to;
        lock (gate)
        {
            to = single ? SinglePhone() : (string?)m["to"];
            ch = reports.GetValueOrDefault((int?)m["report"] ?? 0);
            try { data = Convert.FromBase64String((string?)m["data"] ?? ""); }
            catch (FormatException) { Ack(ticket.Value, false); return; }
            client = ch == null ? null : Live(ch).FirstOrDefault(c => to != null && Same(c.Session.DeviceId.Id, to));
            if (to == null || ch == null || client == null || !Ready(to) || sending.Contains(to) || reportLength[ch] != data.Length
                || (ch == reports.GetValueOrDefault(4) && data[12] > 2))
            {
                Ack(ticket.Value, false);
                return;
            }
            sending.Add(to);
            (own.TryGetValue(to, out var mine) ? mine : own[to] = [])[ch] = data;
        }
        var ok = false;
        try
        {
            var result = await ch.NotifyValueAsync(CryptographicBuffer.CreateFromByteArray(data), client);
            ok = result.Status == GattCommunicationStatus.Success;
        }
        catch (Exception e) { Program.Log($"notify: {e.Message}"); }
        lock (gate) sending.Remove(to);
        Ack(ticket.Value, ok);
    }

    static void Ack(int ticket, bool ok) => Program.Emit(new JsonObject { ["event"] = "ack", ["ticket"] = ticket, ["ok"] = ok });
}
