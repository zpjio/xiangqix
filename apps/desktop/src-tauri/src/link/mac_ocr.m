#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Vision/Vision.h>
#include <stdlib.h>
#include <string.h>

char *xq_mac_ocr_rgba(const uint8_t *rgba, uint32_t width, uint32_t height) {
    if (!rgba || width == 0 || height == 0) {
        return NULL;
    }
    @autoreleasepool {
        size_t bytesPerRow = (size_t)width * 4;
        CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
        if (!colorSpace) {
            return NULL;
        }
        CGDataProviderRef provider = CGDataProviderCreateWithData(
            NULL,
            rgba,
            bytesPerRow * (size_t)height,
            NULL
        );
        if (!provider) {
            CGColorSpaceRelease(colorSpace);
            return NULL;
        }
        CGImageRef image = CGImageCreate(
            (size_t)width,
            (size_t)height,
            8,
            32,
            bytesPerRow,
            colorSpace,
            kCGBitmapByteOrderDefault | kCGImageAlphaLast,
            provider,
            NULL,
            false,
            kCGRenderingIntentDefault
        );
        CGDataProviderRelease(provider);
        CGColorSpaceRelease(colorSpace);
        if (!image) {
            return NULL;
        }

        __block NSMutableArray<NSString *> *lines = [NSMutableArray array];
        VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc]
            initWithCompletionHandler:^(VNRequest * _Nonnull req, NSError * _Nullable err) {
                if (err) {
                    return;
                }
                for (id item in req.results) {
                    if ([item isKindOfClass:[VNRecognizedTextObservation class]]) {
                        VNRecognizedTextObservation *obs = (VNRecognizedTextObservation *)item;
                        VNRecognizedText *top = [[obs topCandidates:1] firstObject];
                        if (top.string.length > 0) {
                            [lines addObject:top.string];
                        }
                    }
                }
            }];
        request.recognitionLevel = VNRequestTextRecognitionLevelFast;
        request.usesLanguageCorrection = YES;
        request.recognitionLanguages = @[@"zh-Hans", @"zh-Hant", @"en-US"];

        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc]
            initWithCGImage:image
                    options:@{}];
        NSError *performError = nil;
        [handler performRequests:@[request] error:&performError];
        CGImageRelease(image);

        if (performError || lines.count == 0) {
            return NULL;
        }
        NSString *joined = [lines componentsJoinedByString:@"\n"];
        const char *utf8 = [joined UTF8String];
        if (!utf8) {
            return NULL;
        }
        return strdup(utf8);
    }
}

void xq_mac_ocr_free(char *ptr) {
    if (ptr) {
        free(ptr);
    }
}
