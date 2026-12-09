// `manina-helper ocr PICTURE`: the text on one JPEG, as a JSON array of words with boxes 0..1 of the picture
// (docs/native-programs.md, `ocr`). Windows.Media.Ocr, Simplified Chinese when installed, else the user's languages.
// `manina-helper ocr-serve`: the same for each picture named on stdin, one line in, one line out, in one process.
using System.Text.Json.Nodes;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage;

namespace Manina;

static class Ocr
{
    public static async Task<int> Run(string path)
    {
        try
        {
            Console.Out.Write((await Read(path)).ToJsonString());
            return 0;
        }
        catch (Exception e)
        {
            Program.Log($"ocr: {e.Message}");
            return 1;
        }
    }

    /// `{"path": PICTURE}` lines on stdin: for each, `{"words": [...]}` (as `ocr` prints) or `{"error": MESSAGE}`.
    /// Starting a process and Windows' OCR for each picture costs more than reading it.
    public static async Task Serve()
    {
        await foreach (var m in Program.InputLines())
        {
            try { Program.Emit(new JsonObject { ["words"] = await Read((string?)m["path"] ?? "") }); }
            catch (Exception e) { Program.Emit(new JsonObject { ["error"] = e.Message }); }
        }
    }

    static OcrEngine? engine;

    static async Task<JsonArray> Read(string path)
    {
        var file = await StorageFile.GetFileFromPathAsync(Path.GetFullPath(path));
        using var stream = await file.OpenReadAsync();
        var decoder = await BitmapDecoder.CreateAsync(stream);
        // Windows reads the small text of a mirrored phone screen better at twice the size (and no slower).
        // Twice the size reads small text better, up to the largest picture Windows' OCR takes (it reads nothing
        // in a larger one).
        var scale = Math.Min(2.0, (double)OcrEngine.MaxImageDimension / Math.Max(decoder.PixelWidth, decoder.PixelHeight));
        var transform = new BitmapTransform
        {
            ScaledWidth = (uint)(decoder.PixelWidth * scale),
            ScaledHeight = (uint)(decoder.PixelHeight * scale),
            InterpolationMode = BitmapInterpolationMode.Fant,
        };
        using var bitmap = await decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied,
            transform, ExifOrientationMode.IgnoreExifOrientation, ColorManagementMode.DoNotColorManage);
        engine ??= OcrEngine.TryCreateFromLanguage(new Language("zh-Hans-CN"))
            ?? OcrEngine.TryCreateFromUserProfileLanguages()
            ?? throw new InvalidOperationException("no OCR language is installed on this PC");
        var width = (double)bitmap.PixelWidth;
        var height = (double)bitmap.PixelHeight;
        var words = new JsonArray();
        foreach (var line in (await engine.RecognizeAsync(bitmap)).Lines)
            foreach (var (text, r) in Runs(line))
                words.Add((JsonNode)new JsonObject
                {
                    ["text"] = text,
                    ["left"] = r.X / width,
                    ["top"] = r.Y / height,
                    ["right"] = (r.X + r.Width) / width,
                    ["bottom"] = (r.Y + r.Height) / height,
                });
        return words;
    }

    /// Words as the Mac gives them: Windows returns each Chinese character as a word of its own, while text without
    /// spaces is one word everywhere else. Neighbours in a line are joined when one side is Chinese and the gap is
    /// less than a character's height.
    static IEnumerable<(string, Windows.Foundation.Rect)> Runs(OcrLine line)
    {
        string? text = null;
        var box = default(Windows.Foundation.Rect);
        foreach (var w in line.Words)
        {
            if (string.IsNullOrEmpty(w.Text)) continue;
            var r = w.BoundingRect;
            if (text != null && (Cjk(text[^1]) || Cjk(w.Text[0])) && r.X - (box.X + box.Width) < Math.Max(box.Height, r.Height))
            {
                text += w.Text;
                box.Union(r);
                continue;
            }
            if (text != null) yield return (text, box);
            (text, box) = (w.Text, r);
        }
        if (text != null) yield return (text, box);
    }

    static bool Cjk(char c) => c is >= '⺀' and <= '鿿' or >= '豈' and <= '﫿' or >= '＀' and <= '￯';
}
