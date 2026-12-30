// Apple's MobileDevice framework owns the existing trust relationship.
// One USB device, VendDocuments only, one regular file directly under Documents. No directory operations.
#import <Foundation/Foundation.h>

extern CFArrayRef AMDCreateDeviceList(void);
extern int AMDeviceGetInterfaceType(const void *);
extern CFStringRef AMDeviceCopyDeviceIdentifier(const void *);
extern int AMDeviceIsPaired(const void *), AMDeviceValidatePairing(const void *);
extern int AMDeviceConnect(const void *), AMDeviceDisconnect(const void *);
extern int AMDeviceStartSession(const void *), AMDeviceStopSession(const void *);
extern int AMDeviceCreateHouseArrestService(const void *, NSString *, NSDictionary *, void **);
extern int AFCFileInfoOpen(void *, const char *, void **);
extern int AFCKeyValueRead(void *, char **, char **), AFCKeyValueClose(void *);
extern int AFCFileRefOpen(void *, const char *, uint64_t, uint64_t *);
extern int AFCFileRefRead(void *, uint64_t, void *, size_t *);
extern int AMDeviceStartService(const void *, CFStringRef, int *, void *);
extern int AFCConnectionOpen(int, uint32_t, void **);
extern int AFCDirectoryOpen(void *, const char *, void **), AFCDirectoryRead(void *, void *, char **), AFCDirectoryClose(void *, void *);
extern int AFCFileRefClose(void *, uint64_t), AFCConnectionClose(void *);

static NSDictionary *metadata(void *connection, const char *path) {
    void *info = NULL;
    if (AFCFileInfoOpen(connection, path, &info) || !info) return nil;
    NSMutableDictionary *fields = [NSMutableDictionary dictionary];
    char *key = NULL, *value = NULL;
    int status;
    while (!(status = AFCKeyValueRead(info, &key, &value)) && key && value) {
        fields[@(key)] = @(value);
    }
    AFCKeyValueClose(info);
    if (status || ![fields[@"st_ifmt"] isEqual:@"S_IFREG"] || !fields[@"st_mtime"] ||
        !fields[@"st_size"] || (fields[@"st_nlink"] && ![fields[@"st_nlink"] isEqual:@"1"])) return nil;
    return fields;
}

static int transfer(void *connection, const char *path) {
    NSDictionary *before = metadata(connection, path);
    long long size = [before[@"st_size"] longLongValue];
    if (!before || size < 0 || size > (16LL << 30) || ![before[@"st_size"] isEqual:@(size).stringValue]) return 5;
    uint64_t ref = 0;
    if (AFCFileRefOpen(connection, path, 1, &ref)) return 5; // AFC read-only
    // A fixed-width byte count followed by the unmodified file on stdout. No device details.
    uint64_t header = CFSwapInt64HostToBig(size);
    int status = fwrite(&header, 1, sizeof header, stdout) == sizeof header ? 0 : 6;
    static unsigned char buffer[256 * 1024];
    long long remaining = size;
    while (!status && remaining) {
        size_t n = MIN(remaining, (long long)sizeof buffer);
        if (AFCFileRefRead(connection, ref, buffer, &n) || !n || n > sizeof buffer ||
            n > (uint64_t)remaining || fwrite(buffer, 1, n, stdout) != n) {
            status = 6;
            break;
        }
        remaining -= n;
    }
    if (AFCFileRefClose(connection, ref) || fflush(stdout)) return 6;
    NSDictionary *after = metadata(connection, path);
    if (![before[@"st_size"] isEqual:after[@"st_size"]] || ![before[@"st_mtime"] isEqual:after[@"st_mtime"]]) return 6;
    return status;
}

static int readDocument(const void *device, NSString *app, NSString *name) {
    if (AMDeviceConnect(device)) return 3;
    int status = 3;
    if (AMDeviceIsPaired(device) && !AMDeviceValidatePairing(device) && !AMDeviceStartSession(device)) {
        void *connection = NULL;
        status = 4;
        if (!AMDeviceCreateHouseArrestService(device, app, @{@"Command": @"VendDocuments"}, &connection) && connection) {
            status = transfer(connection, [@"/Documents/" stringByAppendingString:name].UTF8String);
            AFCConnectionClose(connection);
        }
        AMDeviceStopSession(device);
    }
    AMDeviceDisconnect(device);
    return status;
}

// Photos' recordings: the device's media folder over AFC, read-only. `list`: one line per video directly in
// /DCIM/NNNAPPLE, "path<TAB>mtime<TAB>size", modified at or after `since` (seconds); `get`: one such file, as `transfer`.
static int photos(const void *device, BOOL list, NSString *arg) {
    if (AMDeviceConnect(device)) return 3;
    int status = 3;
    if (AMDeviceIsPaired(device) && !AMDeviceValidatePairing(device) && !AMDeviceStartSession(device)) {
        int socket = -1;
        void *connection = NULL;
        status = 4;
        if (!AMDeviceStartService(device, CFSTR("com.apple.afc"), &socket, NULL) && socket >= 0 && !AFCConnectionOpen(socket, 0, &connection) && connection) {
            if (!list) status = transfer(connection, arg.UTF8String);
            else {
                status = 0;
                void *top = NULL;
                if (AFCDirectoryOpen(connection, "/DCIM", &top) || !top) status = 5;
                char *folder = NULL;
                while (!status && !AFCDirectoryRead(connection, top, &folder) && folder) {
                    NSString *dir = [@"/DCIM/" stringByAppendingString:@(folder)];
                    if (![@(folder) hasSuffix:@"APPLE"]) continue;
                    void *inner = NULL;
                    if (AFCDirectoryOpen(connection, dir.UTF8String, &inner) || !inner) continue;
                    char *entry = NULL;
                    while (!AFCDirectoryRead(connection, inner, &entry) && entry) {
                        NSString *name = @(entry);
                        NSString *ext = name.pathExtension.uppercaseString;
                        if (![ext isEqual:@"MP4"] && ![ext isEqual:@"MOV"]) continue;
                        NSString *path = [dir stringByAppendingPathComponent:name];
                        NSDictionary *info = metadata(connection, path.UTF8String);
                        if (info && [info[@"st_mtime"] longLongValue] / 1000000000 >= [arg longLongValue])
                            printf("%s\t%lld\t%s\n", path.UTF8String, [info[@"st_mtime"] longLongValue] / 1000000000, [info[@"st_size"] UTF8String]);
                    }
                    AFCDirectoryClose(connection, inner);
                }
                if (top) AFCDirectoryClose(connection, top);
                fflush(stdout);
            }
            AFCConnectionClose(connection);
        }
        AMDeviceStopSession(device);
    }
    AMDeviceDisconnect(device);
    return status;
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 4) return 1;
        NSString *identifier = @(argv[1]), *app = @(argv[2]), *name = @(argv[3]);
        BOOL media = [app isEqual:@"--photos-list"] || [app isEqual:@"--photos-get"];
        if (media && [app isEqual:@"--photos-get"] &&
            ![[NSPredicate predicateWithFormat:@"SELF MATCHES %@", @"/DCIM/[0-9]{3}APPLE/[A-Za-z0-9_]+\\.(MP4|MOV)"] evaluateWithObject:name]) return 1;
        if (media && [app isEqual:@"--photos-list"] && ![[NSPredicate predicateWithFormat:@"SELF MATCHES %@", @"[0-9]{1,12}"] evaluateWithObject:name]) return 1;
        if (!media && (!identifier.length || !app.length || !name.length || [name hasPrefix:@"."] ||
            [name containsString:@"/"] || [name containsString:@"\\"])) return 1;
        if (!identifier.length) return 1;
        CFArrayRef devices = AMDCreateDeviceList();
        if (!devices) return 2;
        const void *found = NULL;
        int matches = 0;
        for (CFIndex i = 0; i < CFArrayGetCount(devices); i++) {
            const void *device = CFArrayGetValueAtIndex(devices, i);
            if (AMDeviceGetInterfaceType(device) != 1) continue;
            NSString *serial = CFBridgingRelease(AMDeviceCopyDeviceIdentifier(device));
            if (serial && [serial caseInsensitiveCompare:identifier] == NSOrderedSame) {
                found = device;
                matches++;
            }
        }
        int status = matches != 1 ? 2 : media ? photos(found, [app isEqual:@"--photos-list"], name) : readDocument(found, app, name);
        CFRelease(devices);
        return status;
    }
}
