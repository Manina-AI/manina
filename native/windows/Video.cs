// `manina-helper video`: decodes the mirrored screen as it arrives and keeps the current picture
// (docs/native-programs.md, `video`). In: a type byte, a 4-byte little-endian length, the payload.
// V = one H.264 access unit (Annex B), F = answer with the current JPEG (length, bytes; 0 = none), R = forget.
//
// Decoding is Windows' own H.264 decoder (Media Foundation), in this process, in low-latency mode: each access
// unit's picture comes out as soon as it is fed, nothing is held back for reordering (the stream's SPS is made to say
// there is none: H264.cs). Every frame is decoded; only a request turns the latest one into a JPEG.
using System.Buffers.Binary;
using System.Runtime.InteropServices;
using Windows.Graphics.Imaging;
using System.Runtime.InteropServices.WindowsRuntime;
using Windows.Storage.Streams;

namespace Manina;

static class Video
{
    public static async Task<int> Run()
    {
        var input = Console.OpenStandardInput();
        var output = Console.OpenStandardOutput();
        var header = new byte[5];
        Decoder? decoder = null;
        bool replay = false;
        while (await Fill(input, header))
        {
            var length = BinaryPrimitives.ReadUInt32LittleEndian(header.AsSpan(1));
            if (length > 16 << 20) { Program.Log($"video: a message of {length} bytes, not from Manina"); break; } // as Video.swift
            var payload = new byte[length];
            if (length > 0 && !await Fill(input, payload)) break;
            switch ((char)header[0])
            {
                case 'P':
                    replay = true;
                    break;
                case 'L':
                    decoder?.ForgetPicture();
                    replay = false;
                    break;
                case 'V':
                    try
                    {
                        decoder ??= new Decoder();
                        decoder.Decode(payload);
                    }
                    catch (Exception e)
                    {
                        Program.Log($"video: {e.Message}");
                        decoder?.Dispose();
                        decoder = null;
                    }
                    break;
                case 'F':
                    var jpeg = payload is [1]
                        ? (!replay && decoder?.HasPicture == true ? new byte[] { 1 } : null)
                        : await Jpeg(replay ? null : decoder?.Picture());
                    var size = new byte[4];
                    BinaryPrimitives.WriteInt32LittleEndian(size, jpeg?.Length ?? 0);
                    await output.WriteAsync(size);
                    if (jpeg != null) await output.WriteAsync(jpeg);
                    await output.FlushAsync();
                    break;
                case 'R':
                    replay = false;
                    decoder?.Dispose();
                    decoder = null;
                    break;
            }
        }
        decoder?.Dispose();
        return 0;
    }

    /// A JPEG of quality 0.9, as the Mac's.
    static async Task<byte[]?> Jpeg(SoftwareBitmap? bitmap)
    {
        if (bitmap == null) return null;
        using (bitmap)
        {
            using var stream = new InMemoryRandomAccessStream();
            var options = new BitmapPropertySet { { "ImageQuality", new BitmapTypedValue(0.9, Windows.Foundation.PropertyType.Single) } };
            var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.JpegEncoderId, stream, options);
            encoder.SetSoftwareBitmap(bitmap);
            await encoder.FlushAsync();
            var bytes = new byte[stream.Size];
            await stream.AsStreamForRead().ReadExactlyAsync(bytes);
            return bytes;
        }
    }

    static async Task<bool> Fill(Stream s, byte[] buffer)
    {
        var read = 0;
        while (read < buffer.Length)
        {
            var n = await s.ReadAsync(buffer.AsMemory(read));
            if (n == 0) return false;
            read += n;
        }
        return true;
    }
}

/// Media Foundation's H.264 decoder (a synchronous MFT), called through its COM vtables.
unsafe sealed class Decoder : IDisposable
{
    static readonly Guid CLSID_H264Decoder = new("62CE7E72-4C71-4d20-B15D-452831A87D9D");
    static readonly Guid IID_IMFTransform = new("bf94c121-5b05-4e6f-8000-ba598961414d");
    static readonly Guid MF_MT_MAJOR_TYPE = new("48eba18e-f8c9-4687-bf11-0a74c9f96a8f");
    static readonly Guid MF_MT_SUBTYPE = new("f7e34c9a-42e8-4714-b74b-cb29d72c35e5");
    static readonly Guid MF_MT_FRAME_SIZE = new("1652c33d-d6b2-4012-b834-72030849a37d");
    static readonly Guid MF_MT_DEFAULT_STRIDE = new("644b4e48-1e02-4516-b0eb-c01ca9d49ac6");
    static readonly Guid MF_MT_MINIMUM_DISPLAY_APERTURE = new("d7388766-18fe-48c6-a177-ee894867c8c4");
    static readonly Guid MF_LOW_LATENCY = new("9c27891a-ed7a-40e1-88e8-b22727a024ee");
    static readonly Guid MFMediaType_Video = new("73646976-0000-0010-8000-00AA00389B71");
    static readonly Guid MFVideoFormat_H264 = new("34363248-0000-0010-8000-00AA00389B71");
    static readonly Guid MFVideoFormat_NV12 = new("3231564E-0000-0010-8000-00AA00389B71");
    const int NEED_MORE_INPUT = unchecked((int)0xC00D6D72), STREAM_CHANGE = unchecked((int)0xC00D6D61), NOT_ACCEPTING = unchecked((int)0xC00D36B5);

    [DllImport("mfplat.dll")] static extern int MFStartup(uint version, uint flags);
    [DllImport("mfplat.dll")] static extern int MFCreateMediaType(out nint type);
    [DllImport("mfplat.dll")] static extern int MFCreateSample(out nint sample);
    [DllImport("mfplat.dll")] static extern int MFCreateMemoryBuffer(uint length, out nint buffer);
    [DllImport("ole32.dll")] static extern int CoInitializeEx(nint reserved, uint coinit);
    [DllImport("ole32.dll")] static extern int CoCreateInstance(in Guid clsid, nint outer, uint context, in Guid iid, out nint obj);

    static bool started;

    // vtable slots: IUnknown 0-2, IMFAttributes 3-32, IMFTransform 3-25, IMFSample 33-46 (GetBufferByIndex 40), IMFMediaBuffer 3-7
    static nint Slot(nint o, int i) => (*(nint**)o)[i];
    static void Release(nint o) { if (o != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)Slot(o, 2))(o); }
    static void Check(int hr, string what) { if (hr < 0) throw new InvalidOperationException($"{what}: 0x{hr:X8}"); }

    static int SetUINT32(nint a, in Guid k, uint v) { fixed (Guid* g = &k) return ((delegate* unmanaged[Stdcall]<nint, Guid*, uint, int>)Slot(a, 21))(a, g, v); }
    static int GetUINT32(nint a, in Guid k, out uint v) { fixed (Guid* g = &k) fixed (uint* p = &v) return ((delegate* unmanaged[Stdcall]<nint, Guid*, uint*, int>)Slot(a, 7))(a, g, p); }
    static int GetUINT64(nint a, in Guid k, out ulong v) { fixed (Guid* g = &k) fixed (ulong* p = &v) return ((delegate* unmanaged[Stdcall]<nint, Guid*, ulong*, int>)Slot(a, 8))(a, g, p); }
    static int GetGUID(nint a, in Guid k, out Guid v) { fixed (Guid* g = &k) fixed (Guid* p = &v) return ((delegate* unmanaged[Stdcall]<nint, Guid*, Guid*, int>)Slot(a, 10))(a, g, p); }
    static int SetGUID(nint a, in Guid k, in Guid v) { fixed (Guid* g = &k) fixed (Guid* p = &v) return ((delegate* unmanaged[Stdcall]<nint, Guid*, Guid*, int>)Slot(a, 24))(a, g, p); }
    static int GetBlob(nint a, in Guid k, byte* buf, uint size) { fixed (Guid* g = &k) return ((delegate* unmanaged[Stdcall]<nint, Guid*, byte*, uint, uint*, int>)Slot(a, 15))(a, g, buf, size, null); }

    [StructLayout(LayoutKind.Sequential)] struct OutputInfo { public uint Flags, Size, Alignment; }
    [StructLayout(LayoutKind.Sequential)] struct OutputBuffer { public uint StreamId; public nint Sample; public uint Status; public nint Events; }

    nint mft;
    readonly object gate = new();
    // Two output samples: the decoder writes into one while the other holds the latest picture.
    nint latest, spare;
    uint outputSize;
    int width, height, stride, cropX, cropY, cropW, cropH;
    bool hasPicture;
    long time, liveFrom;

    public Decoder()
    {
        if (!started)
        {
            CoInitializeEx(0, 0); // multithreaded
            Check(MFStartup(0x00020070, 0), "MFStartup");
            started = true;
        }
        Check(CoCreateInstance(CLSID_H264Decoder, 0, 1, IID_IMFTransform, out mft), "H.264 decoder");
        nint attributes;
        if (((delegate* unmanaged[Stdcall]<nint, nint*, int>)Slot(mft, 8))(mft, &attributes) >= 0 && attributes != 0)
        {
            SetUINT32(attributes, MF_LOW_LATENCY, 1);
            Release(attributes);
        }
        Check(MFCreateMediaType(out var type), "media type");
        SetGUID(type, MF_MT_MAJOR_TYPE, MFMediaType_Video);
        SetGUID(type, MF_MT_SUBTYPE, MFVideoFormat_H264);
        var hr = ((delegate* unmanaged[Stdcall]<nint, uint, nint, uint, int>)Slot(mft, 15))(mft, 0, type, 0);
        Release(type);
        Check(hr, "decoder input type");
        ChooseOutput();
        Message(0x10000000); // MFT_MESSAGE_NOTIFY_BEGIN_STREAMING
        Message(0x10000003); // MFT_MESSAGE_NOTIFY_START_OF_STREAM
    }

    void Message(uint message) => ((delegate* unmanaged[Stdcall]<nint, uint, nuint, int>)Slot(mft, 23))(mft, message, 0);

    /// NV12 out; the size and crop come from the decoder once it has seen the stream's parameter sets.
    void ChooseOutput()
    {
        for (uint i = 0; ; i++)
        {
            nint type;
            if (((delegate* unmanaged[Stdcall]<nint, uint, uint, nint*, int>)Slot(mft, 14))(mft, 0, i, &type) < 0) return;
            GetGUID(type, MF_MT_SUBTYPE, out var subtype);
            if (subtype == MFVideoFormat_NV12)
            {
                var hr = ((delegate* unmanaged[Stdcall]<nint, uint, nint, uint, int>)Slot(mft, 16))(mft, 0, type, 0);
                if (hr >= 0) ReadFormat(type);
                Release(type);
                return;
            }
            Release(type);
        }
    }

    void ReadFormat(nint type)
    {
        if (GetUINT64(type, MF_MT_FRAME_SIZE, out var size) < 0) return;
        int w = (int)(size >> 32), h = (int)(size & 0xFFFFFFFF);
        int s = GetUINT32(type, MF_MT_DEFAULT_STRIDE, out var st) >= 0 ? (int)st : w;
        // MFVideoArea: OffsetX (fract, value), OffsetY (fract, value), cx, cy
        var area = stackalloc byte[16];
        int x = 0, y = 0, cw = w, ch = h;
        if (GetBlob(type, MF_MT_MINIMUM_DISPLAY_APERTURE, area, 16) >= 0)
        {
            x = BinaryPrimitives.ReadInt16LittleEndian(new ReadOnlySpan<byte>(area + 2, 2));
            y = BinaryPrimitives.ReadInt16LittleEndian(new ReadOnlySpan<byte>(area + 6, 2));
            cw = BinaryPrimitives.ReadInt32LittleEndian(new ReadOnlySpan<byte>(area + 8, 4));
            ch = BinaryPrimitives.ReadInt32LittleEndian(new ReadOnlySpan<byte>(area + 12, 4));
        }
        OutputInfo info = default;
        if (((delegate* unmanaged[Stdcall]<nint, uint, OutputInfo*, int>)Slot(mft, 7))(mft, 0, &info) < 0) return;
        if (Environment.GetEnvironmentVariable("MANINA_VIDEO_DEBUG") == "1")
            Program.Log($"video: format {w}x{h} stride {s} crop {x},{y} {cw}x{ch} buffer {info.Size} flags 0x{info.Flags:X}");
        lock (gate)
        {
            // A new shape: the picture held is of the old one (a phone turned sideways has the same buffer size).
            if ((width, height, stride, cropX, cropY, cropW, cropH) != (w, h, s, x, y, cw, ch)) hasPicture = false;
            (width, height, stride, cropX, cropY, cropW, cropH) = (w, h, s, x, y, cw, ch);
            if (info.Size != outputSize)
            {
                Release(latest); Release(spare);
                latest = spare = 0;
                hasPicture = false;
                outputSize = info.Size;
            }
        }
    }

    static nint NewSample(uint size)
    {
        Check(MFCreateSample(out var sample), "sample");
        Check(MFCreateMemoryBuffer(size, out var buffer), "buffer");
        ((delegate* unmanaged[Stdcall]<nint, nint, int>)Slot(sample, 42))(sample, buffer); // AddBuffer
        Release(buffer);
        return sample;
    }

    /// A sample handed back to the decoder must look unwritten: with the length of the last picture still set,
    /// the decoder fails (E_FAIL) on every picture after the first.
    static void Empty(nint sample)
    {
        nint buffer;
        if (((delegate* unmanaged[Stdcall]<nint, uint, nint*, int>)Slot(sample, 40))(sample, 0, &buffer) < 0) return; // GetBufferByIndex
        ((delegate* unmanaged[Stdcall]<nint, uint, int>)Slot(buffer, 6))(buffer, 0); // SetCurrentLength
        Release(buffer);
    }

    public void Decode(byte[] unit)
    {
        unit = H264.WithoutReordering(unit);
        Check(MFCreateMemoryBuffer((uint)unit.Length, out var buffer), "buffer");
        byte* p = null;
        var hr = ((delegate* unmanaged[Stdcall]<nint, byte**, uint*, uint*, int>)Slot(buffer, 3))(buffer, &p, null, null);
        if (hr < 0) { Release(buffer); Check(hr, "buffer lock"); }
        Marshal.Copy(unit, 0, (nint)p, unit.Length);
        ((delegate* unmanaged[Stdcall]<nint, int>)Slot(buffer, 4))(buffer);
        ((delegate* unmanaged[Stdcall]<nint, uint, int>)Slot(buffer, 6))(buffer, (uint)unit.Length);
        hr = MFCreateSample(out var sample);
        if (hr < 0) { Release(buffer); Check(hr, "sample"); }
        ((delegate* unmanaged[Stdcall]<nint, nint, int>)Slot(sample, 42))(sample, buffer);
        Release(buffer);
        ((delegate* unmanaged[Stdcall]<nint, long, int>)Slot(sample, 36))(sample, time); // SetSampleTime, 100 ns
        time += 166_667;
        hr = ProcessInput(sample);
        // Full: take what it has ready, then it takes this unit (dropped, every picture until the next keyframe breaks).
        if (hr == NOT_ACCEPTING) { Drain(); hr = ProcessInput(sample); }
        Release(sample);
        if (hr < 0) Program.Log($"video: input 0x{hr:X8}");
        Drain();
    }

    int ProcessInput(nint sample) => ((delegate* unmanaged[Stdcall]<nint, uint, nint, uint, int>)Slot(mft, 24))(mft, 0, sample, 0);

    /// Takes every picture the decoder has ready; the newest becomes the current one.
    void Drain()
    {
        for (var guard = 0; guard < 16; guard++)
        {
            nint target;
            lock (gate)
            {
                if (outputSize == 0) { ChooseOutput(); if (outputSize == 0) return; }
                if (spare == 0) spare = NewSample(outputSize);
                target = spare;
            }
            Empty(target);
            // A recycled sample must not keep its previous timestamp if the transform omits one.
            if (liveFrom != 0) Check(((delegate* unmanaged[Stdcall]<nint, long, int>)Slot(target, 36))(target, -1), "clear sample time");
            var buffer = new OutputBuffer { Sample = target };
            uint status;
            var hr = ((delegate* unmanaged[Stdcall]<nint, uint, uint, OutputBuffer*, uint*, int>)Slot(mft, 25))(mft, 0, 1, &buffer, &status);
            if (buffer.Events != 0) Release(buffer.Events);
            if (hr == NEED_MORE_INPUT) return;
            if (hr == STREAM_CHANGE) { ChooseOutput(); continue; }
            if (hr < 0) { Program.Log($"video: output 0x{hr:X8}"); return; }
            // A delayed replay output can arrive after the first live input. Keep decoding it,
            // but publish only a sample whose timestamp belongs to the live part of this stream.
            long stamp;
            if (liveFrom != 0 && (((delegate* unmanaged[Stdcall]<nint, long*, int>)Slot(target, 35))(target, &stamp) < 0 || stamp < liveFrom)) continue;
            lock (gate)
            {
                (latest, spare) = (target, latest);
                hasPicture = true;
            }
        }
    }

    // Retain the reference pictures inside the decoder, but never serve the last replayed sample.
    public void ForgetPicture()
    {
        liveFrom = time;
        lock (gate) hasPicture = false;
    }

    public bool HasPicture { get { lock (gate) return hasPicture; } }

    /// The current picture, cropped to what the phone shows.
    public SoftwareBitmap? Picture()
    {
        lock (gate)
        {
            if (!hasPicture || latest == 0) return null;
            nint buffer;
            if (((delegate* unmanaged[Stdcall]<nint, nint*, int>)Slot(latest, 41))(latest, &buffer) < 0) return null; // ConvertToContiguousBuffer
            byte* p = null;
            uint length = 0;
            if (((delegate* unmanaged[Stdcall]<nint, byte**, uint*, uint*, int>)Slot(buffer, 3))(buffer, &p, null, &length) < 0) { Release(buffer); return null; }
            try { return Bgra(p, length); }
            finally
            {
                ((delegate* unmanaged[Stdcall]<nint, int>)Slot(buffer, 4))(buffer);
                Release(buffer);
            }
        }
    }

    /// NV12 (BT.709, video range) to BGRA, cropped, rows in parallel.
    SoftwareBitmap? Bgra(byte* nv12, uint length)
    {
        int w = cropW, h = cropH, x0 = cropX, y0 = cropY, s = stride, frameH = height;
        if (w <= 0 || h <= 0 || s <= 0 || x0 < 0 || y0 < 0 || x0 + w > s || y0 + h > frameH || (long)s * frameH * 3 / 2 > length) return null;
        var pixels = new byte[w * h * 4];
        nint src = (nint)nv12;
        Parallel.For(0, h, row =>
        {
            var y = (byte*)src + (long)(row + y0) * s + x0;
            var uv = (byte*)src + (long)s * frameH + (long)((row + y0) >> 1) * s + (x0 & ~1);
            fixed (byte* dst = &pixels[row * w * 4])
            {
                var o = dst;
                for (int i = 0; i < w; i++, o += 4)
                {
                    int c = 298 * (y[i] - 16);
                    int k = (i + (x0 & 1)) & ~1;
                    int d = uv[k] - 128, e = uv[k + 1] - 128;
                    o[0] = Clamp((c + 541 * d + 128) >> 8);
                    o[1] = Clamp((c - 55 * d - 136 * e + 128) >> 8);
                    o[2] = Clamp((c + 459 * e + 128) >> 8);
                    o[3] = 255;
                }
            }
        });
        return SoftwareBitmap.CreateCopyFromBuffer(pixels.AsBuffer(), BitmapPixelFormat.Bgra8, w, h, BitmapAlphaMode.Ignore);
    }

    static byte Clamp(int v) => (byte)(v < 0 ? 0 : v > 255 ? 255 : v);

    public void Dispose()
    {
        lock (gate)
        {
            Release(latest); Release(spare);
            latest = spare = 0;
            Release(mft);
            mft = 0;
        }
    }
}
