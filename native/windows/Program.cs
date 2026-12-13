// manina-helper for Windows: `radio`, `video`, `ocr PICTURE`, `ocr-serve`. What each speaks is in docs/native-programs.md.
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Manina;

static class Program
{
    static readonly object outLock = new();

    /// One JSON object per line on stdout.
    /// One event line on stdout. JSON nodes, not serialized objects: the helper is trimmed, which leaves no
    /// reflection to serialize with.
    public static void Emit(JsonObject value)
    {
        var line = value.ToJsonString();
        lock (outLock)
        {
            Console.Out.Write(line + "\n");
            Console.Out.Flush();
        }
    }

    /// A line for the server's log, with the time: a pairing is read back in order with Windows' own Bluetooth events.
    public static void Log(string message) => Console.Error.WriteLine($"{DateTime.Now:HH:mm:ss.fff} {message}");

    static async Task<int> Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        Console.InputEncoding = new UTF8Encoding(false);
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
            default:
                Log("usage: manina-helper radio | video | ocr PICTURE | ocr-serve");
                return 2;
        }
    }

    /// Lines of JSON from stdin until it closes.
    public static async IAsyncEnumerable<JsonObject> InputLines()
    {
        using var reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        string? line;
        while ((line = await reader.ReadLineAsync()) != null)
        {
            JsonObject? m = null;
            try { m = JsonNode.Parse(line) as JsonObject; } catch (JsonException) { }
            if (m != null) yield return m;
        }
    }
}
