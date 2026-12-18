/* The video a receiver keeps for a server that takes it over (`keep`), so that the new server's decoder has a whole
 * picture at once: the access units since the last keyframe, the first with the parameter sets in front.
 *
 * The phone sends its parameter sets (SPS, PPS) once, in front of the first keyframe of a session (and again only when
 * the format changes); its later keyframes come without them. So they are remembered, and the kept units start again
 * at each keyframe with them put in front: what is kept is one keyframe's worth, however long the session. */
#ifndef MANINA_GOP_H
#define MANINA_GOP_H

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define GOP_MAX (24u << 20)
#define PARAMS_MAX 1024

typedef struct {
    unsigned char *data;  /* each unit: its length (4 bytes, this machine's order), then the unit, Annex B */
    size_t len, cap;
    int whole;            /* `data` starts at a picture a decoder can begin with */
    unsigned char params[PARAMS_MAX];
    size_t params_len;    /* the last parameter sets, Annex B (4-byte start codes) */
} gop_t;

/* The NAL units of an Annex B access unit, one at a time: the type of the next one, and where its bytes are. */
static int gop_next_nal(const unsigned char *p, size_t n, size_t *at, size_t *start, size_t *end) {
    size_t i = *at;
    while (i + 3 <= n && !(p[i] == 0 && p[i + 1] == 0 && p[i + 2] == 1)) i++;
    if (i + 3 > n) return -1;
    *start = i + 3;
    size_t j = *start;
    while (j + 3 <= n && !(p[j] == 0 && p[j + 1] == 0 && (p[j + 2] == 1 || (p[j + 2] == 0 && j + 3 < n && p[j + 3] == 1)))) j++;
    *end = j + 3 <= n ? j : n;
    *at = *end;
    return *start < n ? p[*start] & 0x1f : -1;
}

/* Whether the unit holds a NAL unit of this type (7: SPS, 5: a keyframe's slice). */
static int gop_has(const unsigned char *p, size_t n, int type) {
    size_t at = 0, s, e;
    for (int t; (t = gop_next_nal(p, n, &at, &s, &e)) != -1;)
        if (t == type) return 1;
    return 0;
}

static void gop_clear(gop_t *g) {
    g->len = 0, g->whole = 0, g->params_len = 0;
}

static int gop_append(gop_t *g, const unsigned char *head, size_t head_len, const unsigned char *p, size_t n) {
    size_t unit = head_len + n;
    if (g->len + unit + 4 > GOP_MAX) return 0;
    if (g->len + unit + 4 > g->cap) {
        size_t cap = g->cap ? g->cap : 1 << 20;
        while (cap < g->len + unit + 4) cap *= 2;
        unsigned char *more = realloc(g->data, cap);
        if (!more) return 0;
        g->data = more, g->cap = cap;
    }
    uint32_t len = (uint32_t)unit;
    memcpy(g->data + g->len, &len, 4);
    if (head_len) memcpy(g->data + g->len + 4, head, head_len);
    memcpy(g->data + g->len + 4 + head_len, p, n);
    g->len += unit + 4;
    return 1;
}

/* One access unit as it arrives. */
static void gop_keep(gop_t *g, const unsigned char *p, size_t n) {
    const unsigned char *head = NULL;
    size_t head_len = 0;
    if (gop_has(p, n, 7)) {
        // Its parameter sets are remembered for the keyframes after it.
        size_t at = 0, s, e, len = 0;
        for (int t; (t = gop_next_nal(p, n, &at, &s, &e)) != -1;) {
            if ((t != 7 && t != 8) || len + 4 + (e - s) > PARAMS_MAX) continue;
            memcpy(g->params + len, "\0\0\0\1", 4);
            memcpy(g->params + len + 4, p + s, e - s);
            len += 4 + (e - s);
        }
        g->params_len = len;
        g->len = 0, g->whole = 1;
    } else if (g->params_len && gop_has(p, n, 5)) {
        // A keyframe without them: a new start, with them put in front.
        g->len = 0, g->whole = 1;
        head = g->params, head_len = g->params_len;
    }
    if (!g->whole) return;
    if (!gop_append(g, head, head_len, p, n)) g->len = 0, g->whole = 0;  // too long since the last keyframe: none kept
}

#endif
