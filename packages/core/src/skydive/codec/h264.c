// The H.264 encoder Skydive's video goes through, as a WebAssembly module: minih264 (CC0, github.com/lieff/minih264)
// and what turns a picture's PNG rows into the planes it encodes. One encoder per instance. Built by build.sh into
// h264.wasm, which is kept beside this file and carried in the program.
#define H264E_MAX_THREADS 0
#define H264E_SVC_API 0
#define MINIH264_IMPLEMENTATION
#include "minih264e.h"

#define EXPORT(name) __attribute__((export_name(#name)))

extern unsigned char __heap_base;
static unsigned char *top = &__heap_base;

/** Memory that is never given back: an instance is dropped whole with its encoder. */
static void *take(unsigned long bytes) {
  unsigned char *at = (unsigned char *)(((unsigned long)top + 63) & ~63ul);
  unsigned long need = (unsigned long)at + bytes;
  unsigned long have = __builtin_wasm_memory_size(0) * 65536ul;
  if (need > have && __builtin_wasm_memory_grow(0, (need - have + 65535) / 65536) == (unsigned long)-1) return 0;
  top = at + bytes;
  return at;
}

static H264E_persist_t *enc;
static H264E_scratch_t *scratch;
static H264E_io_yuv_t yuv;
static int width, height;
static unsigned char *rows;
static unsigned char *coded;
static int coded_bytes;

/** An encoder for pictures of this size (both even), a key frame every `gop` frames. 0, or minih264's error. */
EXPORT(open) int open(int w, int h, int gop) {
  H264E_create_param_t p;
  memset(&p, 0, sizeof p);
  p.width = w;
  p.height = h;
  p.gop = gop;
  p.const_input_flag = 1; // sizes that are no multiple of 16 are cropped by the encoder itself
  int persist = 0, scr = 0;
  int e = H264E_sizeof(&p, &persist, &scr);
  if (e) return e;
  enc = take(persist);
  scratch = take(scr);
  if (!enc || !scratch) return 100;
  e = H264E_init(enc, &p);
  if (e) return e;
  width = w;
  height = h;
  yuv.yuv[0] = take((unsigned long)w * h);
  yuv.yuv[1] = take((unsigned long)w * h / 4);
  yuv.yuv[2] = take((unsigned long)w * h / 4);
  yuv.stride[0] = w;
  yuv.stride[1] = yuv.stride[2] = w / 2;
  rows = take((unsigned long)h * (1 + (unsigned long)w * 4));
  return yuv.yuv[2] && rows ? 0 : 100;
}

/** Where the picture's rows go: a PNG's rows as inflated, each a filter byte and `width` pixels of `channels` bytes. */
EXPORT(rows) unsigned char *rows_at(void) { return rows; }

static int paeth(int a, int b, int c) {
  int p = a + b - c, pa = p > a ? p - a : a - p, pb = p > b ? p - b : b - p, pc = p > c ? p - c : c - p;
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** The rows, of 3 (RGB) or 4 (RGBA) bytes a pixel, undone of their PNG filters and made the planes to encode. 0 when done. */
EXPORT(picture) int picture(int channels) {
  if (!rows || (channels != 3 && channels != 4)) return 1;
  int stride = width * channels;
  unsigned char *prev = 0;
  for (int y = 0; y < height; y++) {
    unsigned char *line = rows + (unsigned long)y * (stride + 1);
    int filter = line[0];
    unsigned char *row = line + 1;
    if (filter > 4) return 2;
    if (filter) {
      for (int i = 0; i < stride; i++) {
        int a = i >= channels ? row[i - channels] : 0;
        int b = prev ? prev[i] : 0;
        int c = prev && i >= channels ? prev[i - channels] : 0;
        int add = filter == 1 ? a : filter == 2 ? b : filter == 3 ? (a + b) >> 1 : paeth(a, b, c);
        row[i] = (unsigned char)(row[i] + add);
      }
    }
    prev = row;
  }
  // BT.601, video range: what a decoder takes a stream to be that says nothing else.
  for (int y = 0; y < height; y++) {
    const unsigned char *row = rows + (unsigned long)y * (stride + 1) + 1;
    unsigned char *out = yuv.yuv[0] + (unsigned long)y * width;
    for (int x = 0; x < width; x++, row += channels) out[x] = (unsigned char)(((66 * row[0] + 129 * row[1] + 25 * row[2] + 128) >> 8) + 16);
  }
  for (int y = 0; y < height / 2; y++) {
    const unsigned char *r0 = rows + (unsigned long)(2 * y) * (stride + 1) + 1;
    const unsigned char *r1 = r0 + stride + 1;
    unsigned char *u = yuv.yuv[1] + (unsigned long)y * (width / 2), *v = yuv.yuv[2] + (unsigned long)y * (width / 2);
    for (int x = 0; x < width / 2; x++, r0 += 2 * channels, r1 += 2 * channels) {
      int r = (r0[0] + r0[channels] + r1[0] + r1[channels] + 2) >> 2;
      int g = (r0[1] + r0[channels + 1] + r1[1] + r1[channels + 1] + 2) >> 2;
      int b = (r0[2] + r0[channels + 2] + r1[2] + r1[channels + 2] + 2) >> 2;
      u[x] = (unsigned char)(((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128);
      v[x] = (unsigned char)(((112 * r - 94 * g - 18 * b + 128) >> 8) + 128);
    }
  }
  return 0;
}

/**
 * Encodes the picture in the planes, as a key frame when `key`: the bytes (Annex B) are at `data()`. Their count, or
 * minus minih264's error. `frame_bytes`: the size to aim at; `speed`: 0 (best) to 10 (fastest).
 */
EXPORT(encode) int encode(int key, int frame_bytes, int speed, int qp_min, int qp_max) {
  H264E_run_param_t r;
  memset(&r, 0, sizeof r);
  r.frame_type = key ? H264E_FRAME_TYPE_KEY : H264E_FRAME_TYPE_DEFAULT;
  r.encode_speed = speed;
  r.desired_frame_bytes = frame_bytes;
  r.qp_min = qp_min;
  r.qp_max = qp_max;
  int e = H264E_encode(enc, scratch, &r, &yuv, &coded, &coded_bytes);
  return e ? -e : coded_bytes;
}

EXPORT(data) unsigned char *data(void) { return coded; }
