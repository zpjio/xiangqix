#import <AVFoundation/AVFoundation.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    uint32_t device_index;
    uint8_t is_continuity_or_virtual;
    char name[256];
} XqMacCameraEntry;

static NSArray<AVCaptureDevice *> *xq_discover_video_devices(void) {
    NSMutableArray<AVCaptureDeviceType> *types = [NSMutableArray array];
    [types addObject:AVCaptureDeviceTypeBuiltInWideAngleCamera];
#if defined(__MAC_14_0) && __MAC_OS_X_VERSION_MAX_ALLOWED >= __MAC_14_0
    if (@available(macOS 14.0, *)) {
        [types addObject:AVCaptureDeviceTypeExternal];
        [types addObject:AVCaptureDeviceTypeContinuityCamera];
    } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        [types addObject:AVCaptureDeviceTypeExternalUnknown];
#pragma clang diagnostic pop
    }
#else
    [types addObject:AVCaptureDeviceTypeExternalUnknown];
#endif
    AVCaptureDeviceDiscoverySession *discovery =
        [AVCaptureDeviceDiscoverySession discoverySessionWithDeviceTypes:types
                                                               mediaType:AVMediaTypeVideo
                                                                position:AVCaptureDevicePositionUnspecified];
    return discovery.devices ?: @[];
}

static uint8_t xq_device_is_continuity_or_virtual(AVCaptureDevice *dev) {
#if defined(__MAC_14_0) && __MAC_OS_X_VERSION_MAX_ALLOWED >= __MAC_14_0
    if (@available(macOS 14.0, *)) {
        if ([dev.deviceType isEqualToString:AVCaptureDeviceTypeContinuityCamera]) {
            return 1;
        }
    }
#endif
    NSString *lower = [dev.localizedName lowercaseString];
    if ([lower containsString:@"iphone"] ||
        [lower containsString:@"ipad"] ||
        [lower containsString:@"camo"] ||
        [lower containsString:@"obs"] ||
        [lower containsString:@"droidcam"] ||
        [lower containsString:@"iriun"] ||
        [lower containsString:@"virtual"] ||
        [lower containsString:@"continuity"]) {
        return 1;
    }
    return 0;
}

static void xq_write_err(char *buf, size_t cap, const char *msg) {
    if (!buf || cap == 0 || !msg) return;
    size_t n = strlen(msg);
    if (n >= cap) n = cap - 1;
    memcpy(buf, msg, n);
    buf[n] = '\0';
}

static BOOL xq_is_camera_tcc_safe(void) {
    NSBundle *bundle = [NSBundle mainBundle];
    if (!bundle) return NO;
    id val = [bundle objectForInfoDictionaryKey:@"NSCameraUsageDescription"];
    if (![val isKindOfClass:[NSString class]] || [(NSString *)val length] == 0) {
        return NO;
    }
    // Unbundled binaries (e.g. `tauri dev` running target/debug/xiangqix-desktop)
    // lack a .app bundle and signed camera entitlement; macOS TCC sends SIGABRT
    // even on `authorizationStatusForMediaType:` or device discovery.
    // Allow explicit opt-in via env var for developers who ad-hoc sign with entitlements.
    const char *allow_unbundled = getenv("XIANGQIX_ALLOW_UNBUNDLED_CAMERA");
    if (allow_unbundled && strcmp(allow_unbundled, "1") == 0) {
        return YES;
    }
    NSString *bundlePath = [bundle bundlePath];
    return bundlePath != nil && [bundlePath hasSuffix:@".app"];
}

int32_t xq_mac_camera_is_tcc_safe(void) {
    @autoreleasepool {
        return xq_is_camera_tcc_safe() ? 1 : 0;
    }
}

// Returns: 0 = not_determined, 1 = denied/restricted, 2 = authorized
int32_t xq_mac_camera_auth_status(void) {
    @autoreleasepool {
        @try {
            if (!xq_is_camera_tcc_safe()) {
                return 0;
            }
            AVAuthorizationStatus st = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo];
            switch (st) {
                case AVAuthorizationStatusAuthorized:
                    return 2;
                case AVAuthorizationStatusDenied:
                case AVAuthorizationStatusRestricted:
                    return 1;
                case AVAuthorizationStatusNotDetermined:
                default:
                    return 0;
            }
        } @catch (NSException *ex) {
            (void)ex;
            return 0;
        }
    }
}

int32_t xq_mac_camera_list(XqMacCameraEntry *out_buf, int32_t max_count) {
    @autoreleasepool {
        if (!out_buf || max_count <= 0) return 0;
        @try {
            if (!xq_is_camera_tcc_safe()) {
                return 0;
            }
            NSArray<AVCaptureDevice *> *devices = xq_discover_video_devices();
            int32_t count = (int32_t)[devices count];
            if (count > max_count) count = max_count;
            for (int32_t i = 0; i < count; i++) {
                AVCaptureDevice *dev = devices[(NSUInteger)i];
                memset(&out_buf[i], 0, sizeof(XqMacCameraEntry));
                out_buf[i].device_index = (uint32_t)i;
                out_buf[i].is_continuity_or_virtual = xq_device_is_continuity_or_virtual(dev);
                const char *utf8 = [dev.localizedName UTF8String];
                if (utf8) {
                    size_t len = strlen(utf8);
                    if (len >= sizeof(out_buf[i].name)) len = sizeof(out_buf[i].name) - 1;
                    memcpy(out_buf[i].name, utf8, len);
                    out_buf[i].name[len] = '\0';
                }
            }
            return count;
        } @catch (NSException *ex) {
            (void)ex;
            return 0;
        }
    }
}

@interface XqMacCamDelegate : NSObject <AVCaptureVideoDataOutputSampleBufferDelegate>
@property (nonatomic, strong) NSCondition *cond;
@property (nonatomic, assign) uint8_t *latestRgba;
@property (nonatomic, assign) size_t latestCap;
@property (nonatomic, assign) uint32_t width;
@property (nonatomic, assign) uint32_t height;
@property (nonatomic, assign) uint64_t frameSeq;
@property (nonatomic, assign) BOOL closed;
@end

@implementation XqMacCamDelegate

- (instancetype)init {
    self = [super init];
    if (self) {
        _cond = [[NSCondition alloc] init];
        _latestRgba = NULL;
        _latestCap = 0;
        _width = 0;
        _height = 0;
        _frameSeq = 0;
        _closed = NO;
    }
    return self;
}

- (void)dealloc {
    if (_latestRgba) {
        free(_latestRgba);
        _latestRgba = NULL;
    }
}

- (void)captureOutput:(AVCaptureOutput *)output
didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer
       fromConnection:(AVCaptureConnection *)connection {
    (void)output;
    (void)connection;
    @try {
        CVImageBufferRef imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer);
        if (!imageBuffer) return;
        if (CVPixelBufferIsPlanar(imageBuffer)) return;
        if (CVPixelBufferGetPixelFormatType(imageBuffer) != kCVPixelFormatType_32BGRA) return;

        if (CVPixelBufferLockBaseAddress(imageBuffer, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
            return;
        }
        size_t w = CVPixelBufferGetWidth(imageBuffer);
        size_t h = CVPixelBufferGetHeight(imageBuffer);
        size_t bpr = CVPixelBufferGetBytesPerRow(imageBuffer);
        const uint8_t *base = (const uint8_t *)CVPixelBufferGetBaseAddress(imageBuffer);

        if (base && w > 0 && h > 0 && w <= 4096 && h <= 4096 && bpr >= w * 4) {
            size_t need = w * h * 4;
            [self.cond lock];
            if (!self.closed) {
                if (need > self.latestCap) {
                    uint8_t *nb = (uint8_t *)realloc(self.latestRgba, need);
                    if (nb) {
                        self.latestRgba = nb;
                        self.latestCap = need;
                    }
                }
                if (self.latestRgba && need <= self.latestCap) {
                    for (size_t y = 0; y < h; y++) {
                        const uint8_t *src = base + y * bpr;
                        uint8_t *dst = self.latestRgba + y * w * 4;
                        for (size_t x = 0; x < w; x++) {
                            // BGRA -> RGBA
                            dst[x * 4 + 0] = src[x * 4 + 2];
                            dst[x * 4 + 1] = src[x * 4 + 1];
                            dst[x * 4 + 2] = src[x * 4 + 0];
                            dst[x * 4 + 3] = 255;
                        }
                    }
                    self.width = (uint32_t)w;
                    self.height = (uint32_t)h;
                    self.frameSeq += 1;
                    [self.cond broadcast];
                }
            }
            [self.cond unlock];
        }

        CVPixelBufferUnlockBaseAddress(imageBuffer, kCVPixelBufferLock_ReadOnly);
    } @catch (NSException *ex) {
        (void)ex;
    }
}

@end

@interface XqMacCamBox : NSObject
@property (nonatomic, strong) AVCaptureSession *session;
@property (nonatomic, strong) AVCaptureVideoDataOutput *output;
@property (nonatomic, strong) XqMacCamDelegate *delegate;
@property (nonatomic, strong) dispatch_queue_t queue;
@property (nonatomic, assign) uint64_t lastGrabbedSeq;
@end

@implementation XqMacCamBox
@end

void *xq_mac_camera_open(uint32_t device_index,
                         uint32_t req_w,
                         uint32_t req_h,
                         char *err_buf,
                         size_t err_cap) {
    @autoreleasepool {
        @try {
            // Guard against macOS TCC SIGABRT on unbundled dev builds or missing usage description.
            if (!xq_is_camera_tcc_safe()) {
                xq_write_err(err_buf, err_cap, "当前为未打包开发版（非 .app 包），macOS 会拦截摄像头访问；请使用打包后的 .app 测试，或在签名后设置 XIANGQIX_ALLOW_UNBUNDLED_CAMERA=1");
                return NULL;
            }

            AVAuthorizationStatus st = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo];
            if (st == AVAuthorizationStatusDenied || st == AVAuthorizationStatusRestricted) {
                xq_write_err(err_buf, err_cap, "未授予摄像头权限，请在系统设置 -> 隐私与安全性 -> 摄像头中允许象棋X");
                return NULL;
            }
            if (st == AVAuthorizationStatusNotDetermined) {
                dispatch_semaphore_t sem = dispatch_semaphore_create(0);
                __block BOOL granted = NO;
                [AVCaptureDevice requestAccessForMediaType:AVMediaTypeVideo completionHandler:^(BOOL ok) {
                    granted = ok;
                    dispatch_semaphore_signal(sem);
                }];
                dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(15 * NSEC_PER_SEC)));
                if (!granted) {
                    xq_write_err(err_buf, err_cap, "摄像头权限未获授权");
                    return NULL;
                }
            }

            NSArray<AVCaptureDevice *> *devices = xq_discover_video_devices();
            if ((NSUInteger)device_index >= [devices count]) {
                xq_write_err(err_buf, err_cap, "未找到指定编号的摄像头设备，请刷新设备列表后重试");
                return NULL;
            }
            AVCaptureDevice *device = devices[(NSUInteger)device_index];

            NSError *error = nil;
            AVCaptureDeviceInput *input = [AVCaptureDeviceInput deviceInputWithDevice:device error:&error];
            if (!input || error) {
                const char *msg = error ? [[error localizedDescription] UTF8String] : "无法打开摄像头输入";
                xq_write_err(err_buf, err_cap, msg ?: "无法打开摄像头输入");
                return NULL;
            }

            AVCaptureSession *session = [[AVCaptureSession alloc] init];
            [session beginConfiguration];

            if (![session canAddInput:input]) {
                [session commitConfiguration];
                xq_write_err(err_buf, err_cap, "摄像头输入无法加入采集会话");
                return NULL;
            }
            [session addInput:input];

            // Configure preset after adding input so device-specific preset support is checked accurately.
            if ((req_w >= 1920 || req_h >= 1080) && [session canSetSessionPreset:AVCaptureSessionPreset1920x1080]) {
                session.sessionPreset = AVCaptureSessionPreset1920x1080;
            } else if ([session canSetSessionPreset:AVCaptureSessionPreset1280x720]) {
                session.sessionPreset = AVCaptureSessionPreset1280x720;
            } else if ([session canSetSessionPreset:AVCaptureSessionPresetHigh]) {
                session.sessionPreset = AVCaptureSessionPresetHigh;
            }

            AVCaptureVideoDataOutput *output = [[AVCaptureVideoDataOutput alloc] init];
            output.videoSettings = @{
                (NSString *)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA)
            };
            output.alwaysDiscardsLateVideoFrames = YES;

            XqMacCamDelegate *delegate = [[XqMacCamDelegate alloc] init];
            dispatch_queue_t queue = dispatch_queue_create("com.xiangqix.camera.capture", DISPATCH_QUEUE_SERIAL);
            [output setSampleBufferDelegate:delegate queue:queue];

            if (![session canAddOutput:output]) {
                [session commitConfiguration];
                xq_write_err(err_buf, err_cap, "摄像头视频输出初始化失败");
                return NULL;
            }
            [session addOutput:output];
            [session commitConfiguration];
            [session startRunning];

            XqMacCamBox *box = [[XqMacCamBox alloc] init];
            box.session = session;
            box.output = output;
            box.delegate = delegate;
            box.queue = queue;
            box.lastGrabbedSeq = 0;

            return (__bridge_retained void *)box;
        } @catch (NSException *ex) {
            const char *reason = ex.reason ? [ex.reason UTF8String] : "打开系统摄像头时发生异常";
            xq_write_err(err_buf, err_cap, reason ?: "打开系统摄像头时发生异常");
            return NULL;
        }
    }
}

int32_t xq_mac_camera_grab(void *handle,
                           uint32_t timeout_ms,
                           uint8_t **out_rgba,
                           uint32_t *out_w,
                           uint32_t *out_h) {
    @autoreleasepool {
        if (!handle || !out_rgba || !out_w || !out_h) return -1;
        *out_rgba = NULL;
        *out_w = 0;
        *out_h = 0;

        @try {
            XqMacCamBox *box = (__bridge XqMacCamBox *)handle;
            XqMacCamDelegate *del = box.delegate;
            NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:(double)timeout_ms / 1000.0];

            [del.cond lock];
            while (!del.closed && del.frameSeq == box.lastGrabbedSeq) {
                if (![del.cond waitUntilDate:deadline]) {
                    break;
                }
            }
            if (del.closed || del.frameSeq == box.lastGrabbedSeq || !del.latestRgba || del.width == 0 || del.height == 0) {
                [del.cond unlock];
                return -2;
            }
            uint32_t w = del.width;
            uint32_t h = del.height;
            size_t len = (size_t)w * (size_t)h * 4;
            uint8_t *copy = (uint8_t *)malloc(len);
            if (!copy) {
                [del.cond unlock];
                return -3;
            }
            memcpy(copy, del.latestRgba, len);
            box.lastGrabbedSeq = del.frameSeq;
            [del.cond unlock];

            *out_rgba = copy;
            *out_w = w;
            *out_h = h;
            return 0;
        } @catch (NSException *ex) {
            (void)ex;
            return -4;
        }
    }
}

void xq_mac_camera_free_buf(uint8_t *buf) {
    if (buf) free(buf);
}

void xq_mac_camera_close(void *handle) {
    @autoreleasepool {
        if (!handle) return;
        @try {
            XqMacCamBox *box = (__bridge_transfer XqMacCamBox *)handle;
            [box.delegate.cond lock];
            box.delegate.closed = YES;
            [box.delegate.cond broadcast];
            [box.delegate.cond unlock];
            [box.session stopRunning];
            [box.output setSampleBufferDelegate:nil queue:NULL];
            if (box.queue) {
                dispatch_sync(box.queue, ^{});
            }
        } @catch (NSException *ex) {
            (void)ex;
        }
    }
}
