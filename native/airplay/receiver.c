// SPDX-License-Identifier: GPL-3.0-only
// The AirPlay mirroring receiver: UxPlay's library behind a pipe. Adapted from the UxPlay callback API.
// stdout carries framed events to the program that started it; stdin takes its commands.
// On Windows (MSYS2 UCRT64) the services are announced by UxPlay's own mDNS responder (lib/mdnsd), on its own
// thread, so there is no Bonjour and nothing to poll: the main thread only reads commands.
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <sddl.h>
#include <fcntl.h>
#include <io.h>
#else
#include <arpa/inet.h>
#include <dns_sd.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <poll.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>
#endif
#include <errno.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "raop.h"

static _Atomic uint32_t owner;
static FILE *media;
static pthread_mutex_t output = PTHREAD_MUTEX_INITIALIZER;
/* Kept for a server that takes this receiver over (`keep`): whether a phone mirrors, its id and model, and the
 * video since the last access unit with parameter sets, so the new server's decoder has a whole picture at once.
 * The phone sends parameter sets (and a keyframe) only when mirroring starts or turns, so that video is the whole
 * session: on our test 13 Pro, 80-100 KB a second while runs went on, past the 24 MB once kept in memory after
 * about eight minutes, and a server started again after that never had a picture. It goes to a temporary file,
 * up to GOP_MAX: about six hours of runs at that rate. */
static pthread_mutex_t kept = PTHREAD_MUTEX_INITIALIZER;
static int mirror_on;
static char sender_id[65], sender_model[51];
#define GOP_MAX (2048ull << 20)
static FILE *gop;
static unsigned long long gop_len;
static int gop_whole;
#ifdef _WIN32
#define seek_to(f, at) _fseeki64(f, (long long)(at), SEEK_SET)
#else
#define seek_to(f, at) fseeko(f, (off_t)(at), SEEK_SET)
#endif
/* After `keep SECONDS PATH`: the server may go, and this receiver waits SECONDS for the next one on PATH. */
static int keep_seconds;
static char keep_path[104];
/* The server went: events are dropped until another one takes this receiver over. */
static _Atomic int detached;
char manina_dns_host[64];
uint32_t manina_dns_interface;

#ifndef _WIN32

// The sender is admitted by its LAN IPv4. Give it an A-only Bonjour target on
// the same interface, even when the Mac also advertises IPv6 or VPN addresses.
static void record_registered(DNSServiceRef ref, DNSRecordRef record, DNSServiceFlags flags,
                              DNSServiceErrorType error, void *ctx) {
    if (error) _exit(1);
}

static DNSServiceRef publish_address(const char *ip, const unsigned char mac[6]) {
    struct in_addr addr;
    struct ifaddrs *interfaces;
    if (inet_pton(AF_INET, ip, &addr) != 1 || getifaddrs(&interfaces)) return NULL;
    for (struct ifaddrs *i = interfaces; i; i = i->ifa_next) {
        if (i->ifa_addr && i->ifa_addr->sa_family == AF_INET &&
            ((struct sockaddr_in *)i->ifa_addr)->sin_addr.s_addr == addr.s_addr) {
            manina_dns_interface = if_nametoindex(i->ifa_name);
            break;
        }
    }
    freeifaddrs(interfaces);
    if (!manina_dns_interface) return NULL;
    snprintf(manina_dns_host, sizeof(manina_dns_host), "manina-%02x%02x%02x%02x%02x%02x.local.",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    DNSServiceRef service = NULL;
    DNSRecordRef record;
    if (DNSServiceCreateConnection(&service)) return NULL;
    if (DNSServiceRegisterRecord(service, &record, kDNSServiceFlagsUnique, manina_dns_interface,
        manina_dns_host, kDNSServiceType_A, kDNSServiceClass_IN, sizeof(addr), &addr, 120,
        record_registered, NULL)) {
        DNSServiceRefDeallocate(service);
        return NULL;
    }
    return service;
}

// A network may filter Bonjour between its devices: the phone then never lists this receiver. A phone on a cable
// to this Mac hears it there, so the same service is announced on every self-assigned (169.254) interface too,
// and still resolves to the LAN address: the picture comes over the network as usual.
#define CABLES 4
static struct { uint32_t index; DNSServiceRef host, raop, airplay; } cables[CABLES];

static void cable_registered(DNSServiceRef ref, DNSRecordRef record, DNSServiceFlags flags,
                             DNSServiceErrorType error, void *ctx) {}

static void announce_on_cables(dnssd_t *dns, unsigned short port, const char *ip) {
    struct in_addr lan;
    struct ifaddrs *interfaces;
    if (!*manina_dns_host || inet_pton(AF_INET, ip, &lan) != 1 || getifaddrs(&interfaces)) return;
    uint32_t present[CABLES];
    int n = 0;
    for (struct ifaddrs *i = interfaces; i && n < CABLES; i = i->ifa_next) {
        if (!i->ifa_addr || i->ifa_addr->sa_family != AF_INET || !(i->ifa_flags & IFF_UP)) continue;
        if (ntohl(((struct sockaddr_in *)i->ifa_addr)->sin_addr.s_addr) >> 16 != 0xA9FE) continue;
        uint32_t index = if_nametoindex(i->ifa_name);
        if (index && index != manina_dns_interface) present[n++] = index;
    }
    freeifaddrs(interfaces);
    for (int c = 0; c < CABLES; c++) {
        int here = 0;
        for (int k = 0; k < n; k++) if (present[k] == cables[c].index) { here = 1; present[k] = 0; }
        if (here || !cables[c].index) continue;
        if (cables[c].airplay) DNSServiceRefDeallocate(cables[c].airplay);
        if (cables[c].raop) DNSServiceRefDeallocate(cables[c].raop);
        if (cables[c].host) DNSServiceRefDeallocate(cables[c].host);
        memset(&cables[c], 0, sizeof cables[c]);
    }
    int name_len = 0, hw_len = 0, raop_len = 0, airplay_len = 0;
    const char *name = dnssd_get_name(dns, &name_len);
    const unsigned char *hw = (const unsigned char *)dnssd_get_hw_addr(dns, &hw_len);
    const char *raop_txt = dnssd_get_raop_txt(dns, &raop_len), *airplay_txt = dnssd_get_airplay_txt(dns, &airplay_len);
    char raop_name[128];
    if (!name || !hw || hw_len != 6 || !raop_txt || !airplay_txt) return;
    snprintf(raop_name, sizeof raop_name, "%02X%02X%02X%02X%02X%02X@%.*s",
             hw[0], hw[1], hw[2], hw[3], hw[4], hw[5], name_len, name);
    for (int k = 0; k < n; k++) {
        if (!present[k]) continue;
        int c = 0;
        while (c < CABLES && cables[c].index) c++;
        if (c == CABLES) return;
        DNSRecordRef record;
        cables[c].index = present[k];
        if (!DNSServiceCreateConnection(&cables[c].host))
            DNSServiceRegisterRecord(cables[c].host, &record, kDNSServiceFlagsShared, present[k], manina_dns_host,
                                     kDNSServiceType_A, kDNSServiceClass_IN, sizeof lan, &lan, 120, cable_registered, NULL);
        DNSServiceRegister(&cables[c].raop, 0, present[k], raop_name, "_raop._tcp", NULL, manina_dns_host,
                           htons(port), raop_len, raop_txt, NULL, NULL);
        DNSServiceRegister(&cables[c].airplay, 0, present[k], name, "_airplay._tcp", NULL, manina_dns_host,
                           htons(port), airplay_len, airplay_txt, NULL, NULL);
    }
}

#endif

// Type, payload length, a number, then payload. One writer at a time.
#ifdef _WIN32
/* Taken over (`keep`): the named pipe the server connected to, instead of `media`. Opened for overlapped I/O, so
 * a write from the video thread is not held up by the main thread's read waiting on the same pipe. */
static HANDLE pipe_out = INVALID_HANDLE_VALUE;

static int pipe_io(HANDLE h, int writing, void *buffer, DWORD n, DWORD *done) {
    OVERLAPPED o = {0};
    if (!(o.hEvent = CreateEventA(NULL, TRUE, FALSE, NULL))) return 0;
    BOOL ok = writing ? WriteFile(h, buffer, n, NULL, &o) : ReadFile(h, buffer, n, NULL, &o);
    if (!ok && GetLastError() == ERROR_IO_PENDING) ok = TRUE;
    ok = ok && GetOverlappedResult(h, &o, done, TRUE);
    CloseHandle(o.hEvent);
    return ok;
}
#endif

static int emit(const void *p, size_t n) {
#ifdef _WIN32
    if (pipe_out != INVALID_HANDLE_VALUE) {
        for (DWORD done; n; p = (const char *)p + done, n -= done)
            if (!pipe_io(pipe_out, 1, (void *)p, n > (1u << 20) ? 1u << 20 : (DWORD)n, &done) || !done) return 0;
        return 1;
    }
#endif
    return fwrite(p, 1, n, media) == n;
}

static int put(char type, const void *data, uint32_t n, uint32_t ts) {
    unsigned char head[9] = {(unsigned char)type};
    memcpy(head + 1, &n, 4);
    memcpy(head + 5, &ts, 4);
    int ok = emit(head, 9) && (!n || emit(data, n));
#ifdef _WIN32
    if (pipe_out != INVALID_HANDLE_VALUE) return ok;
#endif
    return ok && fflush(media) == 0;
}

static void event(char type, const void *data, uint32_t n, uint32_t ts) {
    pthread_mutex_lock(&output);
    int ok = atomic_load(&detached) || put(type, data, n, ts);
    // The server is gone: with `keep`, the receiver waits for the next one (the main loop sees it); else it ends.
    if (!ok && keep_seconds) atomic_store(&detached, 1);
    pthread_mutex_unlock(&output);
    if (!ok && !keep_seconds) _exit(0);
}

/* Whether an Annex B access unit carries a sequence parameter set (NAL type 7): a decoder can start there. */
static int starts_picture(const unsigned char *p, size_t n) {
    for (size_t i = 0; i + 3 < n; i++)
        if (p[i] == 0 && p[i + 1] == 0 && p[i + 2] == 1 && (p[i + 3] & 0x1f) == 7) return 1;
    return 0;
}

/* A temporary file only this receiver has, gone when it ends: NULL when none can be made. */
static FILE *gop_file(void) {
#ifdef _WIN32
    char dir[MAX_PATH], name[MAX_PATH];
    if (!GetTempPathA(sizeof dir, dir) || !GetTempFileNameA(dir, "mrv", 0, name)) return NULL;
    HANDLE h = CreateFileA(name, GENERIC_READ | GENERIC_WRITE, 0, NULL, CREATE_ALWAYS,
                           FILE_ATTRIBUTE_TEMPORARY | FILE_FLAG_DELETE_ON_CLOSE, NULL);
    if (h == INVALID_HANDLE_VALUE) return NULL;
    int fd = _open_osfhandle((intptr_t)h, _O_RDWR | _O_BINARY);
    if (fd < 0) { CloseHandle(h); return NULL; }
    FILE *f = _fdopen(fd, "w+b");
    if (!f) _close(fd);
    return f;
#else
    return tmpfile();
#endif
}

static void keep_video(const unsigned char *p, size_t n) {
    if (starts_picture(p, n)) gop_len = 0, gop_whole = 1;
    if (!gop_whole) return;
    if (gop_len + n + 4 > GOP_MAX) { gop_whole = 0, gop_len = 0; return; }  // too long since the last one: none kept
    if (!gop && !(gop = gop_file())) { gop_whole = 0; return; }
    uint32_t len = (uint32_t)n;
    // Written from where the kept video ends: the start again after parameter sets, else on from the last unit.
    if ((gop_len == 0 && seek_to(gop, 0)) || fwrite(&len, 4, 1, gop) != 1 || fwrite(p, 1, n, gop) != n) {
        gop_whole = 0, gop_len = 0;
        return;
    }
    gop_len += n + 4;
}

static int private_lan(uint32_t src) {
    uint32_t a = ntohl(src);
    return a >> 24 == 10 || a >> 20 == 0xAC1 || a >> 16 == 0xC0A8 || a >> 16 == 0xA9FE;
}

// One phone mirrors here, admitted by its IPv4 address. While the owner is "any" (0.0.0.0), the first sender
// on the local network becomes the owner and is reported, so it can be the only one from then on.
int manina_peer_allowed(const struct sockaddr_storage *addr) {
    if (addr->ss_family == AF_INET6) {  // a phone on a cable (USB) to this Mac mirrors over the link's IPv6
        const struct in6_addr *a6 = &((const struct sockaddr_in6 *)addr)->sin6_addr;
        return IN6_IS_ADDR_LINKLOCAL(a6);
    }
    if (addr->ss_family != AF_INET) return 0;
    uint32_t src = ((const struct sockaddr_in *)addr)->sin_addr.s_addr;
    if (src == atomic_load(&owner)) return 1;
    uint32_t any = htonl(INADDR_ANY);
    if (!private_lan(src) || !atomic_compare_exchange_strong(&owner, &any, src)) return 0;
    char ip[INET_ADDRSTRLEN] = "";
    inet_ntop(AF_INET, &src, ip, sizeof ip);
    event('P', ip, strlen(ip), 0);
    return 1;
}

static void video(void *ctx, raop_ntp_t *ntp, video_decode_struct *d) {
    if (d->is_h265 || d->data_len <= 0) return;
    // Kept and sent under one lock: a server taking over gets each unit once, from the copy or from here.
    pthread_mutex_lock(&kept);
    keep_video(d->data, d->data_len);
    event('V', d->data, d->data_len, 0);
    pthread_mutex_unlock(&kept);
}
static void audio(void *ctx, raop_ntp_t *ntp, audio_decode_struct *d) {}
static void running(void *ctx, bool on) {
    pthread_mutex_lock(&kept);
    mirror_on = on;
    gop_len = 0, gop_whole = 0;
    event(on ? 'B' : 'E', NULL, 0, 0);
    pthread_mutex_unlock(&kept);
}
static void connected(void *ctx) { event('C', NULL, 0, 0); }
static int codec(void *ctx, video_codec_t c, unsigned short sw, unsigned short sh,
                 unsigned short x, unsigned short y, unsigned short w, unsigned short h) {
    return c == VIDEO_CODEC_H264 ? 0 : -1;
}
static void format(void *ctx, unsigned char *ct, unsigned short *spf, bool *screen, bool *is_media, uint64_t *fmt) {}
static void noop(void *ctx) {}
/* The sender's heartbeat (its POST /feedback, every two seconds while it mirrors): passed on, so that a still screen,
 * which brings no video, is told from a sender that has gone. */
static void feedback(void *ctx) { event('F', NULL, 0, 0); }
static void reset(void *ctx, reset_type_t why) {}
static double volume(void *ctx) { return 0; }
static void register_client(void *ctx, const char *id, const char *pk, const char *name) {}
static bool registered(void *ctx, const char *key) { return false; }
static const char *password(void *ctx, int *len) { *len = 0; return NULL; }
// The sender's own id (its deviceID, the same whichever receiver it chooses) and model, as a session begins:
// what ties a mirroring session to one phone, whatever address it came from.
static void client(void *ctx, char *id, char *model, char *name, bool *admit) {
    pthread_mutex_lock(&kept);
    if (id) snprintf(sender_id, sizeof sender_id, "%.64s", id), event('D', id, strnlen(id, 64), 0);
    if (model) snprintf(sender_model, sizeof sender_model, "%.50s", model), event('M', model, strnlen(model, 50), 0);
    pthread_mutex_unlock(&kept);
}
static void quiet(void *ctx, int level, const char *msg) {}

static void command(raop_t *r, const char *line) {
    char ip[INET_ADDRSTRLEN];
    int w, h, fps, seconds;
    char path[sizeof keep_path];
    // "keep SECONDS PATH": when this server goes, wait SECONDS for the next one to connect to PATH (a Unix socket;
    // on Windows a named pipe, \\.\pipe\NAME).
    if (sscanf(line, "keep %d %103[^\r\n]", &seconds, path) == 2 && seconds > 0 && seconds <= 120) {
        snprintf(keep_path, sizeof keep_path, "%s", path);
        keep_seconds = seconds;
        // Nothing of the server's is held: its error output may be a pipe that whoever started the server waits
        // on until every writer is gone (a Windows scheduled task's shell did, and so stayed running).
#ifdef _WIN32
        freopen("NUL", "w", stderr);
#else
        freopen("/dev/null", "w", stderr);
#endif
#ifndef _WIN32
        // Out of the server's process group: what ends the server (a terminal's Ctrl-C, a service stopping) leaves it.
        setsid();
        signal(SIGHUP, SIG_IGN);
        signal(SIGINT, SIG_IGN);
#endif
        return;
    }
    if (sscanf(line, "owner %15s", ip) == 1) {
        struct in_addr a = {htonl(INADDR_ANY)};  // "owner any": the next sender on the LAN
        if ((!strcmp(ip, "any") || inet_pton(AF_INET, ip, &a)) && atomic_exchange(&owner, a.s_addr) != a.s_addr)
            raop_remove_known_connections(r);
    } else if (sscanf(line, "display %d %d %d", &w, &h, &fps) == 3) {
        raop_set_plist(r, "width", w);
        raop_set_plist(r, "height", h);
        raop_set_plist(r, "maxFPS", fps);
    }
}

/* A new server took this receiver over: from now on it gets the events. What it missed comes first, as a new
 * session would bring it: the phone's address, id and model, the session going on, the picture so far, then ready.
 * Called with `kept` and `output` held, once the new output is in place. */
static int replay(unsigned short port) {
    int ok = 1;
    uint32_t a = atomic_load(&owner);
    char ip[INET_ADDRSTRLEN] = "";
    if (ok && a != htonl(INADDR_ANY) && a != htonl(INADDR_LOOPBACK) && inet_ntop(AF_INET, &a, ip, sizeof ip))
        ok = put('P', ip, strlen(ip), 0);
    if (ok && *sender_id) ok = put('D', sender_id, strlen(sender_id), 0);
    if (ok && *sender_model) ok = put('M', sender_model, strlen(sender_model), 0);
    if (ok && mirror_on) {
        ok = put('B', NULL, 0, 0);
        // Read back from the start, and left where it ends for the units still to come.
        if (ok && gop_whole && gop && !fflush(gop) && !seek_to(gop, 0)) {
            unsigned char *unit = NULL;
            size_t cap = 0;
            for (unsigned long long at = 0; ok && at < gop_len;) {
                uint32_t n;
                if (fread(&n, 4, 1, gop) != 1) break;
                if (n > cap) {
                    unsigned char *more = realloc(unit, n);
                    if (!more) break;
                    unit = more, cap = n;
                }
                if (fread(unit, 1, n, gop) != n) break;
                ok = put('V', unit, n, 0);
                at += 4 + (unsigned long long)n;
            }
            free(unit);
            if (seek_to(gop, gop_len)) gop_whole = 0, gop_len = 0;
        }
    }
    return ok && put('R', NULL, 0, port);
}

#ifndef _WIN32
/* The socket the next server connects to, only this user's: -1 when it cannot be made. */
static int wait_for_server(const char *path) {
    struct sockaddr_un at = {.sun_family = AF_UNIX};
    if (strlen(path) >= sizeof at.sun_path) return -1;
    strcpy(at.sun_path, path);
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    unlink(path);
    mode_t was = umask(077);
    int ok = !bind(fd, (struct sockaddr *)&at, sizeof at) && !listen(fd, 1);
    umask(was);
    if (!ok) { close(fd); return -1; }
    return fd;
}


static void take_over(FILE *to, unsigned short port) {
    pthread_mutex_lock(&kept);
    pthread_mutex_lock(&output);
    FILE *was = media;
    media = to;
    int ok = media != NULL && replay(port);
    atomic_store(&detached, !ok);
    pthread_mutex_unlock(&output);
    pthread_mutex_unlock(&kept);
    if (was && was != to) fclose(was);
    if (!ok) _exit(0);
}
#else
/* The pipe the next server connects to, only this user's (by the SID of this process' user) and only from this
 * computer: INVALID_HANDLE_VALUE when it cannot be made or nobody came within `seconds`. */
static HANDLE wait_for_server(const char *name, int seconds) {
    HANDLE token, pipe = INVALID_HANDLE_VALUE;
    char user[256], *sid = NULL, sddl[320];
    DWORD n;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return pipe;
    BOOL ok = GetTokenInformation(token, TokenUser, user, sizeof user, &n) &&
              ConvertSidToStringSidA(((TOKEN_USER *)user)->User.Sid, &sid);
    CloseHandle(token);
    if (!ok) return pipe;
    snprintf(sddl, sizeof sddl, "D:P(A;;GA;;;%s)", sid);
    LocalFree(sid);
    SECURITY_ATTRIBUTES sa = {sizeof sa, NULL, FALSE};
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorA(sddl, SDDL_REVISION_1, &sa.lpSecurityDescriptor, NULL))
        return pipe;
    pipe = CreateNamedPipeA(name, PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
                            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1,
                            1 << 16, 1 << 16, 0, &sa);
    LocalFree(sa.lpSecurityDescriptor);
    if (pipe == INVALID_HANDLE_VALUE) return pipe;
    OVERLAPPED o = {0};
    if (!(o.hEvent = CreateEventA(NULL, TRUE, FALSE, NULL))) { CloseHandle(pipe); return INVALID_HANDLE_VALUE; }
    ok = ConnectNamedPipe(pipe, &o);
    DWORD why = GetLastError();
    if (!ok && why == ERROR_PIPE_CONNECTED) ok = TRUE;
    else if (!ok && why == ERROR_IO_PENDING) {
        ok = WaitForSingleObject(o.hEvent, (DWORD)seconds * 1000) == WAIT_OBJECT_0 && GetOverlappedResult(pipe, &o, &n, FALSE);
        if (!ok) CancelIo(pipe), GetOverlappedResult(pipe, &o, &n, TRUE);
    }
    CloseHandle(o.hEvent);
    if (!ok) CloseHandle(pipe), pipe = INVALID_HANDLE_VALUE;
    return pipe;
}

/* One command line from the pipe, at most `size` - 1 characters; 0 when the server is gone. */
static int pipe_line(HANDLE pipe, char *line, int size) {
    int at = 0;
    for (DWORD done; at < size - 1;) {
        if (!pipe_io(pipe, 0, line + at, 1, &done) || !done) return 0;
        if (line[at++] == '\n') break;
    }
    line[at] = 0;
    return 1;
}

/* The server is gone from the pipe: events are dropped until the next one, and the pipe is let go. */
static void let_go(HANDLE pipe) {
    pthread_mutex_lock(&output);
    atomic_store(&detached, 1);
    pipe_out = INVALID_HANDLE_VALUE;
    pthread_mutex_unlock(&output);
    CloseHandle(pipe);
}

static void take_over(HANDLE pipe, unsigned short port) {
    pthread_mutex_lock(&kept);
    pthread_mutex_lock(&output);
    pipe_out = pipe;
    int ok = replay(port);
    atomic_store(&detached, !ok);
    pthread_mutex_unlock(&output);
    pthread_mutex_unlock(&kept);
    if (!ok) _exit(0);
}
#endif

int main(int argc, char **argv) {
#ifdef _WIN32
    // "--pipe PATH" first: started outside its server (so that it is not in the job of the scheduled task that
    // started the server), with no input or output of the server's; it waits on the named pipe PATH for the server,
    // as a kept receiver waits for the next one.
    int outside = argc > 2 && !strcmp(argv[1], "--pipe");
    if (outside) {
        snprintf(keep_path, sizeof keep_path, "%s", argv[2]);
        keep_seconds = 60;
        argv[2] = argv[0], argv += 2, argc -= 2;
    }
#endif
    if (argc != 7 && argc != 8) return 2;  // name, MAC, key, width, height, fps, optional LAN IPv4
    unsigned char mac[6];
    if (sscanf(argv[2], "%hhx:%hhx:%hhx:%hhx:%hhx:%hhx", &mac[0], &mac[1], &mac[2],
               &mac[3], &mac[4], &mac[5]) != 6) return 2;
#ifdef _WIN32
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa)) return 1;
    if (outside) {
        media = fopen("NUL", "wb");  // nothing goes anywhere until the server connects (`take_over` says it all again)
        // WMI gives a console program a console of its own, whose input never ends: none is read.
        if (!media || !freopen("NUL", "r", stdin)) return 1;
    } else {
        _setmode(_fileno(stdout), _O_BINARY);
        media = _fdopen(_dup(_fileno(stdout)), "wb");
        if (!media || !freopen("NUL", "w", stdout)) return 1;
    }
#else
    media = fdopen(dup(STDOUT_FILENO), "wb");
    if (!media || !freopen("/dev/null", "w", stdout)) return 1;
    signal(SIGPIPE, SIG_IGN);
    DNSServiceRef address = argc == 8 ? publish_address(argv[7], mac) : NULL;
    if (argc == 8 && !address) return 1;
#endif
    atomic_store(&owner, htonl(INADDR_LOOPBACK));
    raop_callbacks_t cb = {.audio_process=audio, .video_process=video,
        .video_set_codec_and_size=codec, .mirror_video_running=running, .video_reset=reset, .conn_init=connected,
        .audio_get_format=format, .audio_set_client_volume=volume, .conn_feedback=feedback, .report_client_request=client,
        .register_client=register_client, .passwd=password, .check_register=registered, .video_pause=noop, .video_resume=noop};
    ntp_global_init();
    int err = 0;
    dnssd_t *dns = dnssd_init(argv[1], strlen(argv[1]), (char *)mac, 6, 0, &err);
    if (!dns || err) return 1;
    raop_t *r = raop_init(&cb);
    if (!r) return 1;
    raop_set_log_callback(r, quiet, NULL);
    if (raop_init2(r, 0, argv[2], argv[3])) return 1;
    raop_set_dnssd(r, dns);
    for (int bit=0; bit<64; bit++) dnssd_set_airplay_features(dns, bit, (0x5A7FFEE6ULL >> bit) & 1);
    raop_set_plist(r, "width", atoi(argv[4]));
    raop_set_plist(r, "height", atoi(argv[5]));
    raop_set_plist(r, "maxFPS", atoi(argv[6]));
    unsigned short port = 0;
#ifdef _WIN32
    // The services are announced from inside this process, so a receiver that is killed cannot take them back,
    // and the phone keeps the old address for a while. A port that is the same for this identity every time keeps
    // that address right: 7100-7999 from the identity, or any free port when that one is taken.
    port = 7100 + ((mac[3] << 16 | mac[4] << 8 | mac[5]) % 900);
    if (raop_start_httpd(r, &port) < 0 || !port) {
        port = 0;
        if (raop_start_httpd(r, &port) < 0 || !port) return 1;
    }
#else
    if (raop_start_httpd(r, &port) < 0 || !port) return 1;
#endif
    raop_set_port(r, port);
    if (dnssd_register_raop(dns, port) || dnssd_register_airplay(dns, port)) return 1;
    event('R', NULL, 0, port);

    // Commands are short complete lines sent atomically by our single pipe writer.
#ifdef _WIN32
    char line[200];
    HANDLE pipe = INVALID_HANDLE_VALUE;
    for (;;) {
        if (pipe == INVALID_HANDLE_VALUE ? fgets(line, sizeof line, stdin) != NULL : pipe_line(pipe, line, sizeof line)) {
            command(r, line);
            continue;
        }
        // The server is gone. Kept (`keep`): wait for the next one on the pipe; else end.
        if (pipe != INVALID_HANDLE_VALUE) let_go(pipe), pipe = INVALID_HANDLE_VALUE;
        if (!keep_seconds) break;
        atomic_store(&detached, 1);
        pipe = wait_for_server(keep_path, keep_seconds);
        keep_seconds = 0;
        if (pipe == INVALID_HANDLE_VALUE) break;
        take_over(pipe, port);
    }
    // Goodbyes first (peer.patch sends each three times): should raop_destroy be slow (a mirroring session), the
    // server ends a receiver that is not gone 3 s after its input closed, before a goodbye later would go out. A
    // receiver that leaves without one stays listed under Screen Mirroring for its TTL, 2 minutes (peer.patch).
    dnssd_unregister(dns);
    raop_destroy(r);
    dnssd_destroy(dns);
    return 0;
#else
    setvbuf(stdin, NULL, _IONBF, 0);
    FILE *in = stdin;
    int listener = -1;
    time_t until = 0;
    struct pollfd fds[5] = {{STDIN_FILENO, POLLIN, 0},
        {dnssd_get_service_fd(dns, 0), POLLIN, 0}, {dnssd_get_service_fd(dns, 1), POLLIN, 0},
        {address ? DNSServiceRefSockFD(address) : -1, POLLIN, 0}, {-1, POLLIN, 0}};
    for (;;) {
        if (address) announce_on_cables(dns, port, argv[7]);  // a cable may be plugged in at any time
        if (listener >= 0 && time(NULL) >= until) break;  // nobody took it over in time
        if (poll(fds, 5, listener >= 0 ? 1000 : 5000) < 0) { if (errno == EINTR) continue; break; }
        char line[200];
        if (fds[0].fd >= 0 && fds[0].revents && !fgets(line, sizeof line, in)) {
            // The server is gone. Kept (`keep`): wait for the next one on the socket; else end.
            if (!keep_seconds || (listener = wait_for_server(keep_path)) < 0) break;
            if (in != stdin) fclose(in);
            in = NULL;
            fds[0].fd = -1, fds[4].fd = listener;
            until = time(NULL) + keep_seconds;
            atomic_store(&detached, 1);
            continue;
        }
        if (fds[0].fd >= 0 && fds[0].revents) command(r, line);
        if (listener >= 0 && fds[4].revents) {
            int conn = accept(listener, NULL, NULL);
            if (conn < 0) continue;
            close(listener), unlink(keep_path);
            listener = -1, fds[4].fd = -1, keep_seconds = 0;
            in = fdopen(conn, "r");
            if (!in) break;
            setvbuf(in, NULL, _IONBF, 0);
            fds[0].fd = conn;
            take_over(fdopen(dup(conn), "wb"), port);
        }
        for (int i=1; i<3; i++) if (fds[i].revents && dnssd_process_service(dns, i-1)) return 1;
        if (fds[3].revents && DNSServiceProcessResult(address)) return 1;
    }
    if (listener >= 0) close(listener), unlink(keep_path);
    raop_destroy(r);
    dnssd_destroy(dns);
    if (address) DNSServiceRefDeallocate(address);
    return 0;
#endif
}
