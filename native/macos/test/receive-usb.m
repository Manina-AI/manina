// Link against Foundation alone, never MobileDevice. The fixture is supplied in the test's working directory.
#import <Foundation/Foundation.h>
#include <sys/stat.h>

static FILE *input;
static int field;
static char size[32];
static NSString *scenario;

CFArrayRef AMDCreateDeviceList(void) {
    scenario = [NSString stringWithContentsOfFile:@"scenario" encoding:NSUTF8StringEncoding error:nil];
    NSArray *devices = [scenario isEqual:@"duplicate"] ? @[@1, @2] : @[@1];
    return CFBridgingRetain(devices);
}
int AMDeviceGetInterfaceType(const void *device) { return [scenario isEqual:@"wifi"] ? 2 : 1; }
CFStringRef AMDeviceCopyDeviceIdentifier(const void *device) { return CFBridgingRetain([@"" stringByPaddingToLength:40 withString:@"0" startingAtIndex:0]); }
int AMDeviceIsPaired(const void *device) { return ![scenario isEqual:@"unpaired"]; }
int AMDeviceConnect(const void *device) { return 0; }
int AMDeviceValidatePairing(const void *device) { return 0; }
int AMDeviceStartSession(const void *device) { return 0; }
int AMDeviceStopSession(const void *device) { return 0; }
int AMDeviceDisconnect(const void *device) { return 0; }
int AMDeviceCreateHouseArrestService(const void *device, NSString *app, NSDictionary *options, void **connection) {
    if (![app isEqual:@"org.example.share"] || ![options[@"Command"] isEqual:@"VendDocuments"]) return 1;
    *connection = &input;
    return 0;
}
int AFCConnectionClose(void *connection) { return 0; }
int AMDeviceStartService(const void *d, CFStringRef s, int *fd, void *o) { return 1; }
int AFCConnectionOpen(int fd, uint32_t t, void **c) { return 1; }
int AFCDirectoryOpen(void *c, const char *p, void **d) { return 1; }
int AFCDirectoryRead(void *c, void *d, char **e) { return 1; }
int AFCDirectoryClose(void *c, void *d) { return 0; }
int AFCFileInfoOpen(void *connection, const char *path, void **info) {
    if (strcmp(path, "/Documents/clip.mov") && strcmp(path, "/Documents/sample.bin")) return 1;
    struct stat st;
    if (stat("fixture", &st)) return 1;
    snprintf(size, sizeof size, "%lld", st.st_size + [scenario isEqual:@"short"]);
    field = 0;
    *info = &field;
    return 0;
}
int AFCKeyValueRead(void *info, char **key, char **value) {
    char *keys[] = {"st_ifmt", "st_size", "st_mtime", NULL};
    char *values[] = {[scenario isEqual:@"link"] ? "S_IFLNK" : "S_IFREG", size, "1", NULL};
    *key = keys[field];
    *value = values[field++];
    return 0;
}
int AFCKeyValueClose(void *info) { return 0; }
int AFCFileRefOpen(void *connection, const char *path, uint64_t mode, uint64_t *ref) {
    if (mode != 1) return 1;
    input = fopen("fixture", "rb");
    return !input;
}
int AFCFileRefRead(void *connection, uint64_t ref, void *data, size_t *length) {
    *length = fread(data, 1, *length, input);
    return ferror(input);
}
int AFCFileRefClose(void *connection, uint64_t ref) { return fclose(input); }
