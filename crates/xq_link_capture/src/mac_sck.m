#import <Accelerate/Accelerate.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <dlfcn.h>
#import <os/lock.h>
#import <stdint.h>
#import <stdlib.h>
#import <string.h>

#if __has_include(<ScreenCaptureKit/ScreenCaptureKit.h>)
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#define XQ_HAS_SCK_HEADERS 1
#else
#define XQ_HAS_SCK_HEADERS 0
#endif

#if XQ_HAS_SCK_HEADERS

static BOOL xq_sck_load_framework(void) {
    static dispatch_once_t onceToken;
    static BOOL available = NO;
    dispatch_once(&onceToken, ^{
        if (YES) {
            void *lib = dlopen("/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit", RTLD_LAZY);
            if (lib != NULL && NSClassFromString(@"SCShareableContent") != Nil) {
                available = YES;
            }
        }
    });
    return available;
}

static NSString * _Nullable xq_sck_frame_status_key(void) {
    static dispatch_once_t onceToken;
    static NSString *key = nil;
    dispatch_once(&onceToken, ^{
        NSString * __unsafe_unretained *sym =
            (NSString * __unsafe_unretained *)dlsym(RTLD_DEFAULT, "SCStreamFrameInfoStatus");
        if (sym != NULL && *sym != nil) {
            key = *sym;
        }
    });
    return key;
}

API_AVAILABLE(macos(12.3))
@interface XQSckStreamHolder : NSObject <SCStreamOutput, SCStreamDelegate> {
@public
    os_unfair_lock _lock;
    uint8_t *_rgba;
    size_t _capacity;
    uint8_t *_staging;
    size_t _stagingCapacity;
    uint32_t _width;
    uint32_t _height;
    uint64_t _frameSeq;
    uint64_t _lastGrabbedSeq;
    BOOL _hasFrame;
    BOOL _stoppedWithError;
}
@property (nonatomic, strong) SCStream *stream;
@property (nonatomic, strong) dispatch_queue_t sampleQueue;
@end

@implementation XQSckStreamHolder

- (instancetype)init {
    self = [super init];
    if (self) {
        _lock = OS_UNFAIR_LOCK_INIT;
        _rgba = NULL;
        _capacity = 0;
        _staging = NULL;
        _stagingCapacity = 0;
        _width = 0;
        _height = 0;
        _frameSeq = 0;
        _lastGrabbedSeq = 0;
        _hasFrame = NO;
        _stoppedWithError = NO;
        _sampleQueue = dispatch_queue_create("io.zpj.xiangqix.sck.sample", DISPATCH_QUEUE_SERIAL);
    }
    return self;
}

- (void)dealloc {
    os_unfair_lock_lock(&_lock);
    if (_rgba != NULL) {
        free(_rgba);
        _rgba = NULL;
        _capacity = 0;
    }
    if (_staging != NULL) {
        free(_staging);
        _staging = NULL;
        _stagingCapacity = 0;
    }
    os_unfair_lock_unlock(&_lock);
}

- (void)stream:(SCStream *)stream
    didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer
                   ofType:(SCStreamOutputType)type {
    (void)stream;
    if (type != SCStreamOutputTypeScreen || !CMSampleBufferIsValid(sampleBuffer)) {
        return;
    }
    NSString *statusKey = xq_sck_frame_status_key();
    if (statusKey != nil) {
        CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
        if (attachments != NULL && CFArrayGetCount(attachments) > 0) {
            NSDictionary *info = (__bridge NSDictionary *)CFArrayGetValueAtIndex(attachments, 0);
            NSNumber *statusNum = [info objectForKey:statusKey];
            if (statusNum != nil && [statusNum integerValue] != SCFrameStatusComplete) {
                return;
            }
        }
    }
    CVImageBufferRef pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer);
    if (pixelBuffer == NULL) {
        return;
    }
    if (CVPixelBufferLockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly) != kCVReturnSuccess) {
        return;
    }
    size_t w = CVPixelBufferGetWidth(pixelBuffer);
    size_t h = CVPixelBufferGetHeight(pixelBuffer);
    size_t bpr = CVPixelBufferGetBytesPerRow(pixelBuffer);
    const uint8_t *srcBase = (const uint8_t *)CVPixelBufferGetBaseAddress(pixelBuffer);
    if (srcBase == NULL || w == 0 || h == 0 || bpr < w * 4) {
        CVPixelBufferUnlockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly);
        return;
    }

    size_t needed = w * h * 4;
    // Swizzle into _staging outside _lock (sampleQueue is serial, so _staging is exclusive here).
    if (_stagingCapacity < needed) {
        uint8_t *grown = (uint8_t *)realloc(_staging, needed);
        if (grown == NULL) {
            CVPixelBufferUnlockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly);
            return;
        }
        _staging = grown;
        _stagingCapacity = needed;
    }

    // Swizzle 32BGRA -> RGBA with opaque alpha via Accelerate vImage SIMD (fallback to scalar).
    vImage_Buffer srcBuf = {
        .data = (void *)srcBase,
        .height = (vImagePixelCount)h,
        .width = (vImagePixelCount)w,
        .rowBytes = bpr,
    };
    vImage_Buffer dstBuf = {
        .data = _staging,
        .height = (vImagePixelCount)h,
        .width = (vImagePixelCount)w,
        .rowBytes = w * 4,
    };
    const uint8_t permuteMap[4] = { 2, 1, 0, 3 };
    vImage_Error vErr = vImagePermuteChannels_ARGB8888(&srcBuf, &dstBuf, permuteMap, kvImageNoFlags);
    if (vErr == kvImageNoError) {
        vErr = vImageOverwriteChannelsWithScalar_ARGB8888(255, &dstBuf, &dstBuf, 0x1, kvImageNoFlags);
    }
    if (vErr != kvImageNoError) {
        for (size_t y = 0; y < h; y++) {
            const uint8_t *row = srcBase + y * bpr;
            uint8_t *dst = _staging + y * w * 4;
            for (size_t x = 0; x < w; x++) {
                size_t o = x * 4;
                dst[o] = row[o + 2];
                dst[o + 1] = row[o + 1];
                dst[o + 2] = row[o];
                dst[o + 3] = 255;
            }
        }
    }

    // Publish via O(1) pointer swap under _lock.
    os_unfair_lock_lock(&_lock);
    uint8_t *prev = _rgba;
    size_t prevCap = _capacity;
    _rgba = _staging;
    _capacity = _stagingCapacity;
    _staging = prev;
    _stagingCapacity = prevCap;
    _width = (uint32_t)w;
    _height = (uint32_t)h;
    _frameSeq += 1;
    _hasFrame = YES;
    os_unfair_lock_unlock(&_lock);

    CVPixelBufferUnlockBaseAddress(pixelBuffer, kCVPixelBufferLock_ReadOnly);
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    (void)stream;
    (void)error;
    os_unfair_lock_lock(&_lock);
    _stoppedWithError = YES;
    os_unfair_lock_unlock(&_lock);
}

@end

static void *xq_sck_open_internal(BOOL is_window, uint32_t target_id) {
    if (!xq_sck_load_framework()) {
        return NULL;
    }
    if (xq_sck_load_framework()) {
        Class shareableContentCls = NSClassFromString(@"SCShareableContent");
        Class contentFilterCls = NSClassFromString(@"SCContentFilter");
        Class streamConfigCls = NSClassFromString(@"SCStreamConfiguration");
        Class streamCls = NSClassFromString(@"SCStream");
        if (shareableContentCls == Nil || contentFilterCls == Nil ||
            streamConfigCls == Nil || streamCls == Nil) {
            return NULL;
        }
        @autoreleasepool {
            __block SCShareableContent *content = nil;
            dispatch_semaphore_t sem = dispatch_semaphore_create(0);
            [shareableContentCls getShareableContentExcludingDesktopWindows:NO
                                                       onScreenWindowsOnly:NO
                                                         completionHandler:^(SCShareableContent * _Nullable sc, NSError * _Nullable err) {
                (void)err;
                content = sc;
                dispatch_semaphore_signal(sem);
            }];
            dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2 * NSEC_PER_SEC));
            if (dispatch_semaphore_wait(sem, timeout) != 0 || content == nil) {
                return NULL;
            }

            SCContentFilter *filter = nil;
            size_t pixelW = 0;
            size_t pixelH = 0;

            if (is_window) {
                SCWindow *matched = nil;
                for (SCWindow *w in content.windows) {
                    if (w.windowID == (CGWindowID)target_id) {
                        matched = w;
                        break;
                    }
                }
                if (matched == nil) {
                    return NULL;
                }
                filter = [[contentFilterCls alloc] initWithDesktopIndependentWindow:matched];
                CGFloat scale = 1.0;
                if (YES) {
                    SEL scaleSel = NSSelectorFromString(@"pointPixelScale");
                    if ([filter respondsToSelector:scaleSel]) {
                        id val = [filter valueForKey:@"pointPixelScale"];
                        if ([val respondsToSelector:@selector(floatValue)]) {
                            float s = [val floatValue];
                            if (s > 0.0f) {
                                scale = (CGFloat)s;
                            }
                        }
                    }
                }
                if (scale <= 1.0) {
                    CGDirectDisplayID did = kCGNullDirectDisplay;
                    uint32_t count = 0;
                    if (CGGetDisplaysWithRect(matched.frame, 1, &did, &count) == kCGErrorSuccess && count > 0) {
                        CGRect dBounds = CGDisplayBounds(did);
                        size_t dPxW = CGDisplayPixelsWide(did);
                        if (dBounds.size.width > 1.0 && dPxW > 0) {
                            CGFloat dScale = (CGFloat)dPxW / dBounds.size.width;
                            if (dScale >= 1.0) {
                                scale = dScale;
                            }
                        }
                    }
                }
                pixelW = (size_t)(matched.frame.size.width * scale);
                pixelH = (size_t)(matched.frame.size.height * scale);
            } else {
                SCDisplay *matched = nil;
                for (SCDisplay *d in content.displays) {
                    if (d.displayID == (CGDirectDisplayID)target_id) {
                        matched = d;
                        break;
                    }
                }
                if (matched == nil) {
                    return NULL;
                }
                filter = [[contentFilterCls alloc] initWithDisplay:matched excludingWindows:@[]];
                pixelW = (size_t)CGDisplayPixelsWide((CGDirectDisplayID)target_id);
                pixelH = (size_t)CGDisplayPixelsHigh((CGDirectDisplayID)target_id);
                if (pixelW == 0 || pixelH == 0) {
                    pixelW = (size_t)matched.width;
                    pixelH = (size_t)matched.height;
                }
            }

            if (filter == nil || pixelW == 0 || pixelH == 0) {
                return NULL;
            }

            SCStreamConfiguration *cfg = [[streamConfigCls alloc] init];
            cfg.width = pixelW;
            cfg.height = pixelH;
            cfg.pixelFormat = kCVPixelFormatType_32BGRA;
            cfg.showsCursor = NO;
            cfg.queueDepth = 2;
            cfg.minimumFrameInterval = CMTimeMake(1, 30);

            XQSckStreamHolder *holder = [[XQSckStreamHolder alloc] init];
            SCStream *stream = [[streamCls alloc] initWithFilter:filter configuration:cfg delegate:holder];
            NSError *addErr = nil;
            if (![stream addStreamOutput:holder
                                    type:SCStreamOutputTypeScreen
                      sampleHandlerQueue:holder.sampleQueue
                                   error:&addErr]) {
                return NULL;
            }
            holder.stream = stream;

            __block BOOL started = NO;
            dispatch_semaphore_t startSem = dispatch_semaphore_create(0);
            [stream startCaptureWithCompletionHandler:^(NSError * _Nullable err) {
                started = (err == nil);
                dispatch_semaphore_signal(startSem);
            }];
            dispatch_time_t startTimeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2 * NSEC_PER_SEC));
            if (dispatch_semaphore_wait(startSem, startTimeout) != 0 || !started) {
                dispatch_semaphore_t stopSem = dispatch_semaphore_create(0);
                [stream stopCaptureWithCompletionHandler:^(NSError * _Nullable err) {
                    (void)err;
                    dispatch_semaphore_signal(stopSem);
                }];
                dispatch_time_t stopTimeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1 * NSEC_PER_SEC));
                (void)dispatch_semaphore_wait(stopSem, stopTimeout);
                NSError *removeErr = nil;
                [stream removeStreamOutput:holder type:SCStreamOutputTypeScreen error:&removeErr];
                holder.stream = nil;
                return NULL;
            }

            return (void *)CFBridgingRetain(holder);
        }
    }
    return NULL;
}

static int32_t xq_sck_grab_internal(
    void *handle,
    uint8_t **out_rgba,
    uint32_t *out_w,
    uint32_t *out_h
) {
    if (handle == NULL || out_rgba == NULL || out_w == NULL || out_h == NULL) {
        return -1;
    }
    if (xq_sck_load_framework()) {
        XQSckStreamHolder *holder = (__bridge XQSckStreamHolder *)handle;
        os_unfair_lock_lock(&holder->_lock);
        if (holder->_stoppedWithError) {
            os_unfair_lock_unlock(&holder->_lock);
            return -1;
        }
        if (!holder->_hasFrame || holder->_rgba == NULL || holder->_width == 0 || holder->_height == 0) {
            os_unfair_lock_unlock(&holder->_lock);
            return 0;
        }
        if (holder->_frameSeq != 0 && holder->_frameSeq == holder->_lastGrabbedSeq) {
            os_unfair_lock_unlock(&holder->_lock);
            return 2;
        }
        size_t len = (size_t)holder->_width * (size_t)holder->_height * 4;
        uint8_t *copy = (uint8_t *)malloc(len);
        if (copy == NULL) {
            os_unfair_lock_unlock(&holder->_lock);
            return -1;
        }
        memcpy(copy, holder->_rgba, len);
        holder->_lastGrabbedSeq = holder->_frameSeq;
        *out_rgba = copy;
        *out_w = holder->_width;
        *out_h = holder->_height;
        os_unfair_lock_unlock(&holder->_lock);
        return 1;
    }
    return -1;
}

static void xq_sck_close_internal(void *handle) {
    if (handle == NULL) {
        return;
    }
    if (xq_sck_load_framework()) {
        @autoreleasepool {
            XQSckStreamHolder *holder = (XQSckStreamHolder *)CFBridgingRelease(handle);
            SCStream *stream = holder.stream;
            if (stream != nil) {
                dispatch_semaphore_t sem = dispatch_semaphore_create(0);
                [stream stopCaptureWithCompletionHandler:^(NSError * _Nullable err) {
                    (void)err;
                    dispatch_semaphore_signal(sem);
                }];
                dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1 * NSEC_PER_SEC));
                (void)dispatch_semaphore_wait(sem, timeout);
                NSError *removeErr = nil;
                [stream removeStreamOutput:holder type:SCStreamOutputTypeScreen error:&removeErr];
            }
            holder.stream = nil;
        }
    }
}

#endif

void *xq_sck_window_open(uint32_t window_id) {
#if XQ_HAS_SCK_HEADERS
    return xq_sck_open_internal(YES, window_id);
#else
    (void)window_id;
    return NULL;
#endif
}

int32_t xq_sck_window_grab(void *handle, uint8_t **out_rgba, uint32_t *out_w, uint32_t *out_h) {
#if XQ_HAS_SCK_HEADERS
    return xq_sck_grab_internal(handle, out_rgba, out_w, out_h);
#else
    (void)handle; (void)out_rgba; (void)out_w; (void)out_h;
    return -1;
#endif
}

void xq_sck_window_close(void *handle) {
#if XQ_HAS_SCK_HEADERS
    xq_sck_close_internal(handle);
#else
    (void)handle;
#endif
}

void *xq_sck_display_open(uint32_t display_id) {
#if XQ_HAS_SCK_HEADERS
    return xq_sck_open_internal(NO, display_id);
#else
    (void)display_id;
    return NULL;
#endif
}

int32_t xq_sck_display_grab(void *handle, uint8_t **out_rgba, uint32_t *out_w, uint32_t *out_h) {
#if XQ_HAS_SCK_HEADERS
    return xq_sck_grab_internal(handle, out_rgba, out_w, out_h);
#else
    (void)handle; (void)out_rgba; (void)out_w; (void)out_h;
    return -1;
#endif
}

void xq_sck_display_close(void *handle) {
#if XQ_HAS_SCK_HEADERS
    xq_sck_close_internal(handle);
#else
    (void)handle;
#endif
}

void xq_sck_free_buffer(uint8_t *ptr) {
    if (ptr != NULL) {
        free(ptr);
    }
}
