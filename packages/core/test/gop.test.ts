import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// What a receiver keeps for the server that takes it over (native/airplay/gop.h), as the phone sends its video: the
// parameter sets only in front of the session's first keyframe, the later keyframes without them.
const cc = process.platform === "win32" ? undefined : Bun.which("cc")
const dir = join(import.meta.dir, "../../../native/airplay")

const program = `
#include <stdio.h>
#include "gop.h"
static unsigned char sps_idr[] = {0,0,0,1,0x67,1,2, 0,0,0,1,0x68,3, 0,0,0,1,0x65,9};
static unsigned char idr[] = {0,0,0,1,0x65,8};
static unsigned char p[] = {0,0,0,1,0x41,7};
static void say(const char *when, gop_t *g) {
    printf("%s:", when);
    for (size_t at = 0; g->whole && at < g->len;) {
        uint32_t n; memcpy(&n, g->data + at, 4);
        printf(" ");
        for (uint32_t i = 0; i < n; i++) printf("%02x", g->data[at + 4 + i]);
        at += 4 + n;
    }
    printf("\\n");
}
int main(void) {
    gop_t g = {0};
    gop_keep(&g, p, sizeof p); say("before any keyframe", &g);
    gop_keep(&g, sps_idr, sizeof sps_idr); gop_keep(&g, p, sizeof p); say("first", &g);
    gop_keep(&g, idr, sizeof idr); gop_keep(&g, p, sizeof p); say("next keyframe", &g);
    static unsigned char big[1 << 20] = {0,0,0,1,0x41};
    for (int i = 0; i < 30; i++) gop_keep(&g, big, sizeof big);
    say("too long", &g);
    gop_keep(&g, idr, sizeof idr); say("after", &g);
    gop_clear(&g); gop_keep(&g, idr, sizeof idr); say("new session", &g);
    return 0;
}
`

test.skipIf(!cc)("the video kept starts again at each keyframe, with the session's parameter sets in front", async () => {
  const work = mkdtempSync(join(tmpdir(), "manina-gop-"))
  writeFileSync(join(work, "t.c"), program)
  const built = Bun.spawnSync([cc!, "-I", dir, "-o", join(work, "t"), join(work, "t.c")])
  expect(built.stderr.toString()).toBe("")
  const lines = Bun.spawnSync([join(work, "t")]).stdout.toString().trim().split("\n")
  const sps = "00000001670102" + "0000000168" + "03"
  const [first, later, delta] = ["000000016509", "000000016508", "000000014107"]
  expect(lines).toEqual([
    "before any keyframe:",
    `first: ${sps}${first} ${delta}`,
    `next keyframe: ${sps}${later} ${delta}`,
    // More than 24 MB since the last keyframe: none kept, until the next one.
    "too long:",
    `after: ${sps}${later}`,
    // A new session's keyframe without its parameter sets: nothing to start with.
    "new session:",
  ])
})
