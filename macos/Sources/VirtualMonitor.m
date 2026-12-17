#import "VirtualMonitor.h"

// These CoreGraphics classes are exported but do not have public SDK headers.
// Resolve them at runtime so an unsupported OS can report a setup error.
@interface GDDescriptor : NSObject
@property(nonatomic, strong) dispatch_queue_t queue;
@property(nonatomic, copy) NSString *name;
@property(nonatomic) unsigned int maxPixelsWide, maxPixelsHigh, vendorID, productID, serialNum;
@property(nonatomic) CGSize sizeInMillimeters;
@property(nonatomic) CGPoint whitePoint, redPrimary, greenPrimary, bluePrimary;
@end
@interface GDMode : NSObject
- (instancetype)initWithWidth:(unsigned int)width height:(unsigned int)height refreshRate:(double)rate;
@end
@interface GDSettings : NSObject
@property(nonatomic) unsigned int hiDPI;
@property(nonatomic, copy) NSArray *modes;
@end
@interface GDMonitor : NSObject
- (instancetype)initWithDescriptor:(GDDescriptor *)descriptor;
- (BOOL)applySettings:(GDSettings *)settings;
@property(nonatomic, readonly) CGDirectDisplayID displayID;
@end

// WindowServer can prefer the unscaled mode on a narrow portrait display.
// The matching HiDPI variant is present among the duplicate logical resolutions.
BOOL GDSelectMonitorMode(CGDirectDisplayID display, uint32_t width, uint32_t height, BOOL hiDPI) {
    if (!display || !CGDisplayIsActive(display) || CGDisplayIsInMirrorSet(display)) return NO;
    BOOL (^matches)(CGDisplayModeRef) = ^BOOL(CGDisplayModeRef mode) {
        size_t scale = hiDPI ? 2 : 1;
        return mode && CGDisplayModeGetWidth(mode) == width && CGDisplayModeGetHeight(mode) == height &&
            CGDisplayModeGetPixelWidth(mode) == width * scale && CGDisplayModeGetPixelHeight(mode) == height * scale;
    };
    CGDisplayModeRef current = CGDisplayCopyDisplayMode(display);
    BOOL ready = matches(current);
    if (current) CGDisplayModeRelease(current);
    if (ready) return YES;
    NSDictionary *options = @{(__bridge NSString *)kCGDisplayShowDuplicateLowResolutionModes: @YES};
    NSArray *modes = CFBridgingRelease(CGDisplayCopyAllDisplayModes(display, (__bridge CFDictionaryRef)options));
    for (id value in modes) {
        CGDisplayModeRef mode = (__bridge CGDisplayModeRef)value;
        if (matches(mode)) {
            CGDisplaySetDisplayMode(display, mode, NULL);
            break;
        }
    }
    // Read the settled mode on the next poll before exposing a capture filter.
    return NO;
}

BOOL GDResizeMonitor(NSObject *monitor, uint32_t width, uint32_t height, uint32_t fps, BOOL hiDPI) {
    @try {
        GDMode *mode = [(GDMode *)[NSClassFromString(@"CGVirtualDisplayMode") alloc] initWithWidth:width height:height refreshRate:fps];
        GDSettings *settings = [NSClassFromString(@"CGVirtualDisplaySettings") new];
        if (!settings || !mode) return NO;
        settings.hiDPI = hiDPI;
        settings.modes = @[mode];
        return [(GDMonitor *)monitor applySettings:settings];
    } @catch (NSException *exception) {
        return NO;
    }
}

NSObject *GDCreateMonitor(uint32_t width, uint32_t height, uint32_t fps, BOOL hiDPI, uint32_t serial, CGDirectDisplayID *identifier) {
    @try {
        GDDescriptor *descriptor = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
        descriptor.name = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CFBundleDisplayName"] ?: @"Galaxy Display";
        descriptor.queue = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
        descriptor.vendorID = 0x4753;
        descriptor.productID = 1;
        descriptor.serialNum = serial;
        // Either orientation may need a 540-point short edge at 2x and
        // the viewer accepts aspect ratios up to 5:1. Actual modes stay smaller when possible.
        descriptor.maxPixelsWide = 540 * 2 * 5;
        descriptor.maxPixelsHigh = descriptor.maxPixelsWide;
        descriptor.sizeInMillimeters = CGSizeMake(width * 0.18, height * 0.18);
        descriptor.whitePoint = CGPointMake(0.3127, 0.3290);
        descriptor.redPrimary = CGPointMake(0.64, 0.33);
        descriptor.greenPrimary = CGPointMake(0.30, 0.60);
        descriptor.bluePrimary = CGPointMake(0.15, 0.06);
        GDMonitor *monitor = [(GDMonitor *)[NSClassFromString(@"CGVirtualDisplay") alloc] initWithDescriptor:descriptor];
        if (!monitor || !GDResizeMonitor(monitor, width, height, fps, hiDPI) || !monitor.displayID) return nil;
        *identifier = monitor.displayID;
        return monitor;
    } @catch (NSException *exception) {
        return nil;
    }
}
