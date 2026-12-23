// manina-helper for Windows: `radio`, `video`, `ocr PICTURE`, `ocr-serve`, `board`. What each speaks is in docs/native-programs.md.
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Manina;

static class Program
{
    static readonly object outLock = new();
    /// `radio --pipe NAME`: the helper serves the named pipe NAME (this user only, this computer only) instead of
    /// stdin and stdout, one server at a time, and stays between servers while a phone is paired (`Stays`). The server
    /// starts it so on Windows: the keyboard stays published while the server restarts, updates or ends when idle.
    static string? pipe;
    /// Where events go: stdout, or the pipe of the server connected now. None between servers: what happens then is
    /// said again to the next one (its `init`).
    static TextWriter? output;
    static TextWriter? errors;
    /// Log lines said between servers, for the next one (the latest 500).
    static readonly Queue<string> unsaid = new();
    /// Whether the helper stays when its server goes (`pipe`): set by the radio, true while a phone is paired.
    public static Func<bool> Stays = () => false;
    /// Called when the server went and the helper stays.
    public static Action Detached = () => { };

    /// One event line on stdout. JSON nodes, not serialized objects: the helper is trimmed, which leaves no
    /// reflection to serialize with.
    public static void Emit(JsonObject value)
    {
        var line = value.ToJsonString();
        lock (outLock)
        {
            if (output == null) return;
            try
            {
                output.Write(line + "\n");
                output.Flush();
            }
            catch (IOException) { output = null; } // the server went (one served on a pipe waits for the next)
        }
    }

    /// A line for the server's log, with the time: a pairing is read back in order with Windows' own Bluetooth events.
    /// Served on a pipe, it goes to the server as a `log` event, or waits for the next server.
    public static void Log(string message)
    {
        var line = $"{DateTime.Now:HH:mm:ss.fff} {message}";
        if (pipe == null)
        {
            try { errors?.WriteLine(line); } catch (IOException) { }
            return;
        }
        lock (outLock)
            if (output == null)
            {
                unsaid.Enqueue(line);
                if (unsaid.Count > 500) unsaid.Dequeue();
                return;
            }
        Emit(new JsonObject { ["event"] = "log", ["line"] = line });
    }

    static async Task<int> Main(string[] args)
    {
        if (args is ["radio", "--pipe", var name]) pipe = name;
        else
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.InputEncoding = new UTF8Encoding(false);
            output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
            errors = new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false)) { AutoFlush = true };
        }
        switch (args.FirstOrDefault())
        {
            case "radio":
                await new Radio().Run();
                return 0;
            case "video":
                return await Video.Run();
            case "ocr" when args.Length > 1:
                return await Ocr.Run(args[1]);
            case "ocr-serve":
                await Ocr.Serve();
                return 0;
            case "board":
                return await (args.Contains("--wait") ? Board.Wait() : Board.Run());
            default:
                Log("usage: manina-helper radio | video | ocr PICTURE | ocr-serve | board [--wait]");
                return 2;
        }
    }

    /// Lines of JSON from stdin until it closes; served on a pipe (`pipe`), from each server in turn while the helper
    /// stays (`Stays`).
    public static async IAsyncEnumerable<JsonObject> InputLines()
    {
        if (pipe == null)
        {
            using var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            await foreach (var m in Lines(stdin)) yield return m;
            yield break;
        }
        // The server that started it connects within seconds; a later one whenever it starts.
        for (var first = true; first || Stays(); first = false)
        {
            if (!first)
            {
                Detached();
                Log("the server went: the keyboard and pointer stay published for the next one");
            }
            var server = new NamedPipeServerStream(pipe, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            using (var wait = new CancellationTokenSource(first ? TimeSpan.FromMinutes(1) : Timeout.InfiniteTimeSpan))
            {
                try { await server.WaitForConnectionAsync(wait.Token); }
                catch (OperationCanceledException) { yield break; }
            }
            using var reader = new StreamReader(server, new UTF8Encoding(false));
            lock (outLock) output = new StreamWriter(server, new UTF8Encoding(false)) { AutoFlush = true };
            string[] said;
            lock (outLock) { said = unsaid.ToArray(); unsaid.Clear(); }
            foreach (var line in said) Emit(new JsonObject { ["event"] = "log", ["line"] = line });
            if (!first) Log("a new server connected");
            await foreach (var m in Lines(reader)) yield return m;
            lock (outLock) output = null;
            server.Dispose();
        }
    }

    static async IAsyncEnumerable<JsonObject> Lines(TextReader reader)
    {
        string? line;
        while ((line = await ReadLine(reader)) != null)
        {
            JsonObject? m = null;
            try { m = JsonNode.Parse(line) as JsonObject; } catch (JsonException) { }
            if (m != null) yield return m;
        }
    }

    /// A line, or null once the input closed or broke (a server that went without closing it).
    static async Task<string?> ReadLine(TextReader reader)
    {
        try { return await reader.ReadLineAsync(); }
        catch (IOException) { return null; }
    }
}
