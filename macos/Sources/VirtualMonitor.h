#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>

// The returned object owns the display. Releasing it disconnects the monitor.
NSObject * _Nullable GDCreateMonitor(uint32_t width, uint32_t height, uint32_t fps, BOOL hiDPI, uint32_t serial,
                                     CGDirectDisplayID * _Nonnull identifier);
BOOL GDResizeMonitor(NSObject * _Nonnull monitor, uint32_t width, uint32_t height, uint32_t fps, BOOL hiDPI);
BOOL GDSelectMonitorMode(CGDirectDisplayID display, uint32_t width, uint32_t height, BOOL hiDPI);
