// The phone's sequence parameter sets, rewritten to say what is true of a mirrored screen: no frame is ever shown
// out of order. Without that (an iPhone's SPS has no bitstream_restriction), Windows' decoder keeps the last frames
// back for reordering that never comes, even in low-latency mode, and a screen that stands still sends nothing to push
// them out: the picture stays a second behind. This is what low-latency streaming clients do (Moonlight, for one).
// Syntax: ITU-T H.264, 7.3.2.1.1 (seq_parameter_set_data) and E.1.1 (vui_parameters).

namespace Manina;

static class H264
{
    static byte[]? lastIn, lastOut;

    /// The access unit with each SPS rewritten (max_num_reorder_frames 0); the same bytes when there is none.
    public static byte[] WithoutReordering(byte[] unit)
    {
        var nals = Split(unit);
        if (!nals.Exists(n => (unit[n.start] & 0x1F) == 7)) return unit;
        using var o = new MemoryStream(unit.Length + 16);
        foreach (var (start, end) in nals)
        {
            var nal = unit.AsSpan(start, end - start);
            o.Write([0, 0, 0, 1]);
            if ((nal[0] & 0x1F) != 7) { o.Write(nal); continue; }
            if (lastIn == null || !nal.SequenceEqual(lastIn))
            {
                lastIn = nal.ToArray();
                try { lastOut = Rewrite(lastIn); }
                catch (Exception e) { Program.Log($"video: SPS kept as it was ({e.Message})"); lastOut = lastIn; }
            }
            o.Write(lastOut);
        }
        return o.ToArray();
    }

    /// NAL units of an Annex B stream: where each starts (after its start code) and ends.
    static List<(int start, int end)> Split(byte[] b)
    {
        var starts = new List<int>();
        for (var i = 0; i + 2 < b.Length; i++)
            if (b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1) { starts.Add(i + 3); i += 2; }
        var nals = new List<(int, int)>();
        for (var k = 0; k < starts.Count; k++)
        {
            var end = k + 1 < starts.Count ? starts[k + 1] - 3 : b.Length;
            while (end > starts[k] && b[end - 1] == 0) end--; // a four-byte start code's leading zero
            if (end > starts[k]) nals.Add((starts[k], end));
        }
        return nals;
    }

    static byte[] Rewrite(byte[] nal)
    {
        var r = new Bits(Unescape(nal.AsSpan(1)));
        var w = new Writer();
        int Copy(int n) { var v = r.Read(n); w.Write(v, n); return v; }
        int Ue() { var v = r.Ue(); w.Ue(v); return v; }
        void Se() => w.Se(r.Se());

        var profile = Copy(8);
        Copy(16); // constraint flags, level
        Ue(); // seq_parameter_set_id
        if (profile is 100 or 110 or 122 or 244 or 44 or 83 or 86 or 118 or 128 or 138 or 139 or 134 or 135)
        {
            var chroma = Ue();
            if (chroma == 3) Copy(1);
            Ue(); Ue(); // bit depths
            Copy(1); // qpprime_y_zero_transform_bypass_flag
            if (Copy(1) == 1) // seq_scaling_matrix_present_flag
                for (var i = 0; i < (chroma != 3 ? 8 : 12); i++)
                    if (Copy(1) == 1)
                    {
                        int last = 8, next = 8;
                        for (var j = 0; j < (i < 6 ? 16 : 64); j++)
                        {
                            if (next != 0) { var delta = r.Se(); w.Se(delta); next = (last + delta + 256) % 256; }
                            last = next == 0 ? last : next;
                        }
                    }
        }
        Ue(); // log2_max_frame_num_minus4
        var poc = Ue();
        if (poc == 0) Ue();
        else if (poc == 1)
        {
            Copy(1); Se(); Se();
            var cycle = Ue();
            for (var i = 0; i < cycle; i++) Se();
        }
        var refs = Ue(); // max_num_ref_frames
        Copy(1); Ue(); Ue(); // gaps, width, height
        if (Copy(1) == 0) Copy(1); // frame_mbs_only_flag, mb_adaptive_frame_field_flag
        Copy(1); // direct_8x8_inference_flag
        if (Copy(1) == 1) { Ue(); Ue(); Ue(); Ue(); } // frame cropping
        var vui = r.Read(1);
        w.Write(1, 1);
        if (vui == 1)
        {
            if (Copy(1) == 1 && Copy(8) == 255) Copy(32); // aspect ratio
            if (Copy(1) == 1) Copy(1); // overscan
            if (Copy(1) == 1) { Copy(4); if (Copy(1) == 1) Copy(24); } // video signal type, colour description
            if (Copy(1) == 1) { Ue(); Ue(); } // chroma location
            if (Copy(1) == 1) { Copy(32); Copy(32); Copy(1); } // timing
            var nal_ = Copy(1) == 1;
            if (nal_) Hrd(Copy, Ue);
            var vcl = Copy(1) == 1;
            if (vcl) Hrd(Copy, Ue);
            if (nal_ || vcl) Copy(1); // low_delay_hrd_flag
            Copy(1); // pic_struct_present_flag
            if (r.Read(1) == 1) { r.Read(1); for (var i = 0; i < 6; i++) r.Ue(); } // the restriction there was, replaced
        }
        else w.Write(0, 8); // no aspect ratio, overscan, signal type, chroma location, timing, HRDs, pic_struct
        // bitstream_restriction: motion vectors may cross picture edges, no byte or bit limits, the usual vector range,
        // nothing reordered, and as many frames buffered as are referenced.
        w.Write(1, 1);
        w.Write(1, 1);
        w.Ue(2); w.Ue(1); w.Ue(16); w.Ue(16);
        w.Ue(0);
        w.Ue(Math.Max(1, refs));
        w.Write(1, 1); // rbsp_stop_one_bit
        return [nal[0], .. Escape(w.Bytes())];
    }

    static void Hrd(Func<int, int> copy, Func<int> ue)
    {
        var count = ue();
        copy(8); // bit_rate_scale, cpb_size_scale
        for (var i = 0; i <= count; i++) { ue(); ue(); copy(1); }
        copy(20); // four 5-bit lengths
    }

    static byte[] Unescape(ReadOnlySpan<byte> b)
    {
        var o = new List<byte>(b.Length);
        for (var i = 0; i < b.Length; i++)
        {
            if (i >= 2 && b[i] == 3 && b[i - 1] == 0 && b[i - 2] == 0 && o.Count >= 2 && o[^1] == 0 && o[^2] == 0) continue;
            o.Add(b[i]);
        }
        return [.. o];
    }

    static byte[] Escape(byte[] b)
    {
        var o = new List<byte>(b.Length + 4);
        var zeros = 0;
        foreach (var x in b)
        {
            if (zeros >= 2 && x <= 3) { o.Add(3); zeros = 0; }
            o.Add(x);
            zeros = x == 0 ? zeros + 1 : 0;
        }
        return [.. o];
    }

    sealed class Bits(byte[] data)
    {
        int at;
        public int Read(int n)
        {
            var v = 0;
            for (var i = 0; i < n; i++, at++)
            {
                if (at >= data.Length * 8) throw new InvalidDataException("the SPS ends early");
                v = (v << 1) | ((data[at >> 3] >> (7 - (at & 7))) & 1);
            }
            return v;
        }
        public int Ue()
        {
            var zeros = 0;
            while (Read(1) == 0) if (++zeros > 31) throw new InvalidDataException("bad Exp-Golomb code");
            return (1 << zeros) - 1 + Read(zeros);
        }
        public int Se() { var k = Ue(); return (k & 1) == 1 ? (k + 1) / 2 : -(k / 2); }
    }

    sealed class Writer
    {
        readonly List<byte> bytes = [];
        int bits;
        public void Write(int v, int n)
        {
            for (var i = n - 1; i >= 0; i--, bits++)
            {
                if ((bits & 7) == 0) bytes.Add(0);
                if (((v >> i) & 1) == 1) bytes[^1] |= (byte)(0x80 >> (bits & 7));
            }
        }
        public void Ue(int v)
        {
            var k = v + 1;
            var len = 31 - System.Numerics.BitOperations.LeadingZeroCount((uint)k);
            Write(0, len);
            Write(k, len + 1);
        }
        public void Se(int v) => Ue(v <= 0 ? -2 * v : 2 * v - 1);
        public byte[] Bytes() => [.. bytes];
    }
}
