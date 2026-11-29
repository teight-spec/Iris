#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>

// Read only the matching application identity and its visible normal-window count.
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 2;
        NSString *expected = [[NSString stringWithUTF8String:argv[1]] stringByResolvingSymlinksInPath];
        NSArray *apps = [NSRunningApplication runningApplicationsWithBundleIdentifier:@"local.iris.compose"];
        for (NSRunningApplication *app in apps) {
            NSString *path = app.bundleURL.path.stringByResolvingSymlinksInPath;
            if (![path isEqualToString:expected]) continue;
            pid_t pid = app.processIdentifier;
            NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
            NSInteger visible = 0;
            for (NSDictionary *window in windows) {
                if ([window[(id)kCGWindowOwnerPID] intValue] != pid || [window[(id)kCGWindowLayer] intValue] != 0) continue;
                CGRect bounds;
                if (CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(id)kCGWindowBounds], &bounds)
                    && bounds.size.width >= 250 && bounds.size.height >= 300 && [window[(id)kCGWindowAlpha] doubleValue] > 0) visible++;
            }
            BOOL front = app.active && NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == pid;
            NSDictionary *record = @{@"pid":@(pid), @"frontmost":@(front), @"visibleNormalWindows":@(visible), @"exactBundle":path};
            NSData *data = [NSJSONSerialization dataWithJSONObject:record options:0 error:NULL];
            fwrite(data.bytes, 1, data.length, stdout);
            return 0;
        }
        puts("{}");
        return 0;
    }
}
