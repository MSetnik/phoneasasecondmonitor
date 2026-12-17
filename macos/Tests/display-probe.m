#import "VirtualMonitor.h"

static BOOL checkMode(NSObject *monitor, CGDirectDisplayID display, size_t width, size_t height, BOOL hiDPI, BOOL allowFallback) {
    for (int i = 0; i < 50; ++i) {
        if (i == 15 && hiDPI && allowFallback) {
            hiDPI = NO;
            if (!GDResizeMonitor(monitor, (uint32_t)width, (uint32_t)height, 120, NO)) return NO;
        }
        GDSelectMonitorMode(display, (uint32_t)width, (uint32_t)height, hiDPI);
        CGRect bounds = CGDisplayBounds(display);
        CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
        size_t scale = hiDPI ? 2 : 1;
        BOOL backing = mode && CGDisplayModeGetPixelWidth(mode) == width * scale && CGDisplayModeGetPixelHeight(mode) == height * scale;
        if (mode) CGDisplayModeRelease(mode);
        if (backing && CGDisplayIsActive(display) && !CGDisplayIsInMirrorSet(display) &&
            bounds.size.width == width && bounds.size.height == height &&
            !CGRectIntersectsRect(bounds, CGDisplayBounds(CGMainDisplayID()))) return YES;
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    }
    CGRect actual = CGDisplayBounds(display);
    fprintf(stderr, "Expected %zux%zu, got %.0fx%.0f\n", width, height, actual.size.width, actual.size.height);
    return NO;
}

// Start with the same readable landscape canvas a phone requests at pairing.
static BOOL checkReadableDisplay(void) {
    CGDirectDisplayID display = 0;
    NSObject *monitor = GDCreateMonitor(960, 540, 60, YES, 654, &display);
    if (!monitor || !checkMode(monitor, display, 960, 540, YES, NO)) return NO;
    if (!GDResizeMonitor(monitor, 540, 960, 60, YES) || !checkMode(monitor, display, 540, 960, YES, NO)) return NO;
    if (!GDResizeMonitor(monitor, 960, 540, 60, YES) || !checkMode(monitor, display, 960, 540, YES, NO)) return NO;
    puts("Readable desktop rotates at 2x in both orientations");
    return YES;
}

// Each invocation creates one independent monitor, just as a new pairing does.
static BOOL checkImmersiveDisplay(BOOL portrait) {
    const uint32_t w = portrait ? 540 : 1350, h = portrait ? 1350 : 540;
    CGDirectDisplayID display = 0;
    const uint32_t requestedW = portrait ? 384 : 960, requestedH = portrait ? 960 : 384;
    NSObject *monitor NS_VALID_UNTIL_END_OF_SCOPE = GDCreateMonitor(requestedW, requestedH, 60, YES, portrait ? 931 : 932, &display);
    if (!monitor) return NO;
    for (int i = 0; i < 8; ++i) {
        GDSelectMonitorMode(display, requestedW, requestedH, YES);
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.12]];
    }
    if (!GDResizeMonitor(monitor, w, h, 60, YES)) return NO;
    // macOS may expose the same aspect with a different logical size.
    // Prefer Retina and verify a native frame still covers the phone if it is rejected.
    for (int i = 0; i < 70; ++i) {
        if (i == 25 && !GDResizeMonitor(monitor, w, h, 60, NO)) return NO;
        BOOL retina = i < 25;
        if (GDSelectMonitorMode(display, w, h, retina)) {
            printf("5:2 desktop %ux%u at %dx\n", w, h, retina ? 2 : 1);
            return YES;
        }
        if (!retina && i >= 29 && CGDisplayIsActive(display) && !CGDisplayIsInMirrorSet(display)) {
            CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
            BOOL fits = mode && CGDisplayModeGetWidth(mode) * h == CGDisplayModeGetHeight(mode) * w &&
                CGDisplayModeGetPixelWidth(mode) >= requestedW && CGDisplayModeGetPixelHeight(mode) >= requestedH;
            if (mode) CGDisplayModeRelease(mode);
            if (fits) { puts("5:2 desktop at a system-selected size"); return YES; }
        }
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.10]];
    }
    CGRect actual = CGDisplayBounds(display);
    fprintf(stderr, "Expected a desktop matching %u:%u, got %.0fx%.0f\n", w, h, actual.size.width, actual.size.height);
    return NO;
}

// A separate test serial lets the user's paired monitor stay connected.
int main(int argc, const char *argv[]) {
    if (argc == 2 && (strcmp(argv[1], "--wide") == 0 || strcmp(argv[1], "--tall") == 0)) {
        @autoreleasepool { return checkImmersiveDisplay(strcmp(argv[1], "--tall") == 0) ? 0 : 1; }
    }
    if (argc == 2 && strcmp(argv[1], "--readability") == 0) {
        @autoreleasepool { return checkReadableDisplay() ? 0 : 1; }
    }
    @autoreleasepool {
        CGDirectDisplayID display = 0;
        NSObject *monitor = GDCreateMonitor(1280, 1070, 120, YES, 42, &display);
        if (!monitor || !checkMode(monitor, display, 1280, 1070, YES, NO)) return 1;
        const uint32_t modes[][2] = {{1280, 1070}, {1070, 1280}, {498, 1276}, {1280, 720}};
        for (int i = 0; i < 4; ++i) {
            uint32_t width = modes[i][0], height = modes[i][1];
            BOOL hiDPI = i < 3;
            if (!GDResizeMonitor(monitor, width, height, 120, hiDPI) || !checkMode(monitor, display, width, height, hiDPI, i == 2)) return 1;
            CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
            double hz = mode ? CGDisplayModeGetRefreshRate(mode) : 0;
            int scale = mode ? (int)(CGDisplayModeGetPixelWidth(mode) / width) : 0;
            if (mode) CGDisplayModeRelease(mode);
            if (hz < 119) { fprintf(stderr, "Refresh rate %.2f Hz\n", hz); return 1; }
            printf("Same extended 120 Hz display now %ux%u at %dx\n", width, height, scale);
        }
    }
    return 0;
}
