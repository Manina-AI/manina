// SPDX-License-Identifier: GPL-3.0-only
// The AirPlay mirroring receiver: UxPlay's library behind a pipe. Adapted from the UxPlay callback API.
// stdout carries framed events to the program that started it; stdin takes its commands.
// On Windows (MSYS2 UCRT64) the services are announced by UxPlay's own mDNS responder (lib/mdnsd), on its own
// thread, so there is no Bonjour and nothing to poll: the main thread only reads commands.
#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#include <fcntl.h>
#include <io.h>
#else
#include <arpa/inet.h>
#include <dns_sd.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <poll.h>
#include <signal.h>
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
static void event(char type, const void *data, uint32_t n, uint32_t ts) {
    pthread_mutex_lock(&output);
    int ok = fputc(type, media) != EOF && fwrite(&n, 4, 1, media) == 1 &&
             fwrite(&ts, 4, 1, media) == 1 && (!n || fwrite(data, 1, n, media) == n) &&
             fflush(media) == 0;
    pthread_mutex_unlock(&output);
    if (!ok) _exit(0);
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
    if (!d->is_h265 && d->data_len > 0) event('V', d->data, d->data_len, 0);
}
static void audio(void *ctx, raop_ntp_t *ntp, audio_decode_struct *d) {}
static void running(void *ctx, bool on) { event(on ? 'B' : 'E', NULL, 0, 0); }
static void connected(void *ctx) { event('C', NULL, 0, 0); }
static int codec(void *ctx, video_codec_t c, unsigned short sw, unsigned short sh,
                 unsigned short x, unsigned short y, unsigned short w, unsigned short h) {
    return c == VIDEO_CODEC_H264 ? 0 : -1;
}
static void format(void *ctx, unsigned char *ct, unsigned short *spf, bool *screen, bool *is_media, uint64_t *fmt) {}
static void noop(void *ctx) {}
static void reset(void *ctx, reset_type_t why) {}
static double volume(void *ctx) { return 0; }
static void register_client(void *ctx, const char *id, const char *pk, const char *name) {}
static bool registered(void *ctx, const char *key) { return false; }
static const char *password(void *ctx, int *len) { *len = 0; return NULL; }
// The sender's own id (its deviceID, the same whichever receiver it chooses) and model, as a session begins:
// what ties a mirroring session to one phone, whatever address it came from.
static void client(void *ctx, char *id, char *model, char *name, bool *admit) {
    if (id) event('D', id, strnlen(id, 64), 0);
    if (model) event('M', model, strnlen(model, 50), 0);
}
static void quiet(void *ctx, int level, const char *msg) {}

static void command(raop_t *r, const char *line) {
    char ip[INET_ADDRSTRLEN];
    int w, h, fps;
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

int main(int argc, char **argv) {
    if (argc != 7 && argc != 8) return 2;  // name, MAC, key, width, height, fps, optional LAN IPv4
    unsigned char mac[6];
    if (sscanf(argv[2], "%hhx:%hhx:%hhx:%hhx:%hhx:%hhx", &mac[0], &mac[1], &mac[2],
               &mac[3], &mac[4], &mac[5]) != 6) return 2;
#ifdef _WIN32
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa)) return 1;
    _setmode(_fileno(stdout), _O_BINARY);
    media = _fdopen(_dup(_fileno(stdout)), "wb");
    if (!media || !freopen("NUL", "w", stdout)) return 1;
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
        .audio_get_format=format, .audio_set_client_volume=volume, .conn_feedback=noop, .report_client_request=client,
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
    char line[100];
    while (fgets(line, sizeof line, stdin)) command(r, line);
    // Goodbyes first (peer.patch sends each three times): should raop_destroy be slow (a mirroring session), the
    // server ends a receiver that is not gone 3 s after its input closed, before a goodbye later would go out. A
    // receiver that leaves without one stays listed under Screen Mirroring for its TTL, 2 minutes (peer.patch).
    dnssd_unregister(dns);
    raop_destroy(r);
    dnssd_destroy(dns);
    return 0;
#else
    setvbuf(stdin, NULL, _IONBF, 0);
    struct pollfd fds[4] = {{STDIN_FILENO, POLLIN, 0},
        {dnssd_get_service_fd(dns, 0), POLLIN, 0}, {dnssd_get_service_fd(dns, 1), POLLIN, 0},
        {address ? DNSServiceRefSockFD(address) : -1, POLLIN, 0}};
    for (;;) {
        if (address) announce_on_cables(dns, port, argv[7]);  // a cable may be plugged in at any time
        if (poll(fds, 4, 5000) < 0) { if (errno == EINTR) continue; break; }
        if (fds[0].revents) {
            char line[100];
            if (!fgets(line, sizeof line, stdin)) break;
            command(r, line);
        }
        for (int i=1; i<3; i++) if (fds[i].revents && dnssd_process_service(dns, i-1)) return 1;
        if (fds[3].revents && DNSServiceProcessResult(address)) return 1;
    }
    raop_destroy(r);
    dnssd_destroy(dns);
    if (address) DNSServiceRefDeallocate(address);
    return 0;
#endif
}
