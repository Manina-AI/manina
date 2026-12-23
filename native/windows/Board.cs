// `manina-helper board`: the USB serial port of Manina's ESP32 board, carried over stdin and stdout as it is. What is
// said on it is packages/core/src/device/iphone/board.ts's.
using System.IO.Ports;
using Microsoft.Win32;

namespace Manina;

static class Board
{
    /// The board's USB ids (Espressif's vendor id, and the product id it gave the board).
    const string Id = "VID_303A&PID_841F";

    /// The COM port of a board plugged in now. Windows keeps those of boards unplugged since: only one that is there counts.
    static string? Port()
    {
        var there = SerialPort.GetPortNames().ToHashSet(StringComparer.OrdinalIgnoreCase);
        using var usb = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Enum\USB");
        foreach (var name in usb?.GetSubKeyNames() ?? [])
        {
            if (!name.StartsWith(Id, StringComparison.OrdinalIgnoreCase)) continue;
            using var device = usb!.OpenSubKey(name);
            foreach (var instance in device?.GetSubKeyNames() ?? [])
            {
                using var parameters = device!.OpenSubKey($@"{instance}\Device Parameters");
                if (parameters?.GetValue("PortName") is string port && there.Contains(port)) return port;
            }
        }
        return null;
    }

    /// `board --wait`: ends once a board is plugged in.
    public static async Task<int> Wait()
    {
        while (Port() == null) await Task.Delay(1000);
        return 0;
    }

    /// Runs until the board is unplugged (or starts again), or stdin closes.
    public static async Task<int> Run()
    {
        if (Port() is not { } name) return 3;
        try
        {
            using var port = new SerialPort(name, 115200) { DtrEnable = true, RtsEnable = true };
            port.Open();
            var down = Console.OpenStandardInput().CopyToAsync(port.BaseStream);
            var up = Copy(port.BaseStream, Console.OpenStandardOutput());
            await await Task.WhenAny(down, up);
            return 0;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            Program.Log($"board: {e.Message}");
            return 1;
        }
    }

    static async Task Copy(Stream from, Stream to)
    {
        var buffer = new byte[4096];
        for (int n; (n = await from.ReadAsync(buffer)) > 0;)
        {
            await to.WriteAsync(buffer.AsMemory(0, n));
            await to.FlushAsync();
        }
    }
}
