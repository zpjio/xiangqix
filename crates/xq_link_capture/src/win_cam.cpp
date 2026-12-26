#define WIN32_LEAN_AND_MEAN
#define NOMINMAX

#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mferror.h>

#include <limits.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>

namespace {

/// Scoped per-thread COM initializer. Never uninitializes COM on a different thread.
struct ComGuard {
    bool owned;
    bool ok;

    ComGuard() {
        HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        owned = SUCCEEDED(hr);
        ok = owned || hr == RPC_E_CHANGED_MODE;
    }

    ~ComGuard() {
        if (owned) {
            CoUninitialize();
        }
    }
};

} // namespace

extern "C" {

typedef struct {
    uint32_t device_index;
    uint8_t is_continuity_or_virtual;
    char name[256];
} XqWinCameraEntry;

struct XqWinCameraHandle {
    IMFMediaSource *source;
    IMFSourceReader *reader;
    bool mf_started;
    uint32_t cached_w;
    uint32_t cached_h;
    LONG cached_stride;
};

static void xq_win_write_err(char *buf, size_t cap, const char *msg) {
    if (!buf || cap == 0 || !msg) return;
    size_t n = strlen(msg);
    if (n >= cap) n = cap - 1;
    memcpy(buf, msg, n);
    buf[n] = '\0';
}

static uint8_t xq_win_name_is_virtual(const char *name) {
    if (!name) return 0;
    char lower[256];
    size_t n = strlen(name);
    if (n >= sizeof(lower)) n = sizeof(lower) - 1;
    for (size_t i = 0; i < n; i++) {
        char c = name[i];
        lower[i] = (c >= 'A' && c <= 'Z') ? (char)(c - 'A' + 'a') : c;
    }
    lower[n] = '\0';
    if (strstr(lower, "virtual") ||
        strstr(lower, "obs") ||
        strstr(lower, "droidcam") ||
        strstr(lower, "camo") ||
        strstr(lower, "iriun") ||
        strstr(lower, "iphone") ||
        strstr(lower, "epoccam")) {
        return 1;
    }
    return 0;
}

int32_t xq_win_camera_list(XqWinCameraEntry *out_buf, int32_t max_count) {
    if (!out_buf || max_count <= 0) return 0;

    ComGuard com;
    if (!com.ok) {
        return 0;
    }
    if (FAILED(MFStartup(MF_VERSION, MFSTARTUP_LITE))) {
        return 0;
    }

    IMFAttributes *attr = nullptr;
    IMFActivate **devices = nullptr;
    UINT32 count = 0;
    int32_t written = 0;

    if (SUCCEEDED(MFCreateAttributes(&attr, 1))) {
        if (SUCCEEDED(attr->SetGUID(
                MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE,
                MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID))) {
            if (SUCCEEDED(MFEnumDeviceSources(attr, &devices, &count))) {
                UINT32 limit = count;
                if ((int32_t)limit > max_count) limit = (UINT32)max_count;
                for (UINT32 i = 0; i < limit; i++) {
                    memset(&out_buf[written], 0, sizeof(XqWinCameraEntry));
                    out_buf[written].device_index = i;
                    WCHAR *wname = nullptr;
                    UINT32 cch = 0;
                    if (SUCCEEDED(devices[i]->GetAllocatedString(
                            MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME, &wname, &cch)) &&
                        wname) {
                        WideCharToMultiByte(
                            CP_UTF8, 0, wname, -1,
                            out_buf[written].name,
                            (int)sizeof(out_buf[written].name) - 1,
                            nullptr, nullptr);
                        out_buf[written].name[sizeof(out_buf[written].name) - 1] = '\0';
                        CoTaskMemFree(wname);
                    } else {
                        snprintf(out_buf[written].name, sizeof(out_buf[written].name),
                                 "Camera #%u", i);
                    }
                    out_buf[written].is_continuity_or_virtual =
                        xq_win_name_is_virtual(out_buf[written].name);
                    written++;
                }
                for (UINT32 i = 0; i < count; i++) {
                    if (devices[i]) devices[i]->Release();
                }
                CoTaskMemFree(devices);
            }
        }
        attr->Release();
    }

    MFShutdown();
    return written;
}

void *xq_win_camera_open(uint32_t device_index,
                         uint32_t req_w,
                         uint32_t req_h,
                         char *err_buf,
                         size_t err_cap) {
    ComGuard com;
    if (!com.ok) {
        xq_win_write_err(err_buf, err_cap, "COM 初始化失败，无法打开摄像头");
        return nullptr;
    }
    if (FAILED(MFStartup(MF_VERSION, MFSTARTUP_LITE))) {
        xq_win_write_err(err_buf, err_cap, "Media Foundation 初始化失败");
        return nullptr;
    }

    IMFAttributes *enum_attr = nullptr;
    IMFActivate **devices = nullptr;
    UINT32 count = 0;
    IMFMediaSource *source = nullptr;
    IMFSourceReader *reader = nullptr;

    HRESULT hr = MFCreateAttributes(&enum_attr, 1);
    if (SUCCEEDED(hr)) {
        hr = enum_attr->SetGUID(
            MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE,
            MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID);
    }
    if (SUCCEEDED(hr)) {
        hr = MFEnumDeviceSources(enum_attr, &devices, &count);
    }
    if (enum_attr) enum_attr->Release();

    if (FAILED(hr) || !devices || device_index >= count) {
        if (devices) {
            for (UINT32 i = 0; i < count; i++) {
                if (devices[i]) devices[i]->Release();
            }
            CoTaskMemFree(devices);
        }
        MFShutdown();
        xq_win_write_err(err_buf, err_cap, "未找到指定编号的摄像头设备，请刷新列表后重试");
        return nullptr;
    }

    hr = devices[device_index]->ActivateObject(IID_PPV_ARGS(&source));
    for (UINT32 i = 0; i < count; i++) {
        if (devices[i]) devices[i]->Release();
    }
    CoTaskMemFree(devices);

    if (FAILED(hr) || !source) {
        MFShutdown();
        xq_win_write_err(err_buf, err_cap, "无法激活摄像头设备（可能正被其他应用占用）");
        return nullptr;
    }

    IMFAttributes *reader_attr = nullptr;
    if (SUCCEEDED(MFCreateAttributes(&reader_attr, 1))) {
        reader_attr->SetUINT32(MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, TRUE);
    }
    hr = MFCreateSourceReaderFromMediaSource(source, reader_attr, &reader);
    if (reader_attr) reader_attr->Release();

    if (FAILED(hr) || !reader) {
        source->Release();
        MFShutdown();
        xq_win_write_err(err_buf, err_cap, "无法创建摄像头读取器");
        return nullptr;
    }

    // Request RGB32 output with target resolution; fall back to RGB32 at native size if needed.
    IMFMediaType *mt = nullptr;
    if (SUCCEEDED(MFCreateMediaType(&mt))) {
        mt->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
        mt->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_RGB32);
        if (req_w > 0 && req_h > 0) {
            MFSetAttributeSize(mt, MF_MT_FRAME_SIZE, req_w, req_h);
        }
        if (FAILED(reader->SetCurrentMediaType(
                MF_SOURCE_READER_FIRST_VIDEO_STREAM, nullptr, mt))) {
            mt->DeleteItem(MF_MT_FRAME_SIZE);
            hr = reader->SetCurrentMediaType(
                MF_SOURCE_READER_FIRST_VIDEO_STREAM, nullptr, mt);
        } else {
            hr = S_OK;
        }
        mt->Release();
    }

    if (FAILED(hr)) {
        reader->Release();
        source->Release();
        MFShutdown();
        xq_win_write_err(err_buf, err_cap, "无法协商摄像头 RGB32 视频输出格式");
        return nullptr;
    }

    auto *handle = new XqWinCameraHandle();
    handle->source = source;
    handle->reader = reader;
    handle->mf_started = true;
    handle->cached_w = 0;
    handle->cached_h = 0;
    handle->cached_stride = 0;
    return handle;
}

int32_t xq_win_camera_grab(void *ptr,
                           uint32_t timeout_ms,
                           uint8_t **out_rgba,
                           uint32_t *out_w,
                           uint32_t *out_h) {
    if (!ptr || !out_rgba || !out_w || !out_h) return -1;
    *out_rgba = nullptr;
    *out_w = 0;
    *out_h = 0;

    ComGuard com;
    if (!com.ok) return -1;

    auto *h = static_cast<XqWinCameraHandle *>(ptr);
    ULONGLONG deadline = GetTickCount64() + (ULONGLONG)timeout_ms;

    IMFSample *sample = nullptr;
    bool format_changed = false;
    while (true) {
        DWORD flags = 0;
        HRESULT hr = h->reader->ReadSample(
            MF_SOURCE_READER_FIRST_VIDEO_STREAM,
            0, nullptr, &flags, nullptr, &sample);
        if (FAILED(hr)) {
            return -2;
        }
        if (flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED) {
            format_changed = true;
        }
        if (flags & MF_SOURCE_READERF_ENDOFSTREAM) {
            if (sample) sample->Release();
            return -3;
        }
        if (sample) {
            break;
        }
        if (GetTickCount64() >= deadline) {
            return -4;
        }
        Sleep(10);
    }

    UINT32 w = h->cached_w;
    UINT32 height = h->cached_h;
    LONG stride = h->cached_stride;
    if (format_changed || w == 0 || height == 0) {
        IMFMediaType *cur_mt = nullptr;
        w = 0;
        height = 0;
        stride = 0;
        if (SUCCEEDED(h->reader->GetCurrentMediaType(
                MF_SOURCE_READER_FIRST_VIDEO_STREAM, &cur_mt)) && cur_mt) {
            MFGetAttributeSize(cur_mt, MF_MT_FRAME_SIZE, &w, &height);
            UINT32 raw_stride = 0;
            if (SUCCEEDED(cur_mt->GetUINT32(MF_MT_DEFAULT_STRIDE, &raw_stride))) {
                stride = (LONG)raw_stride;
            }
            cur_mt->Release();
        }
        h->cached_w = w;
        h->cached_h = height;
        h->cached_stride = stride;
    }
    if (w == 0 || height == 0 || w > 4096 || height > 4096) {
        sample->Release();
        return -5;
    }
    if (stride == 0) {
        stride = (LONG)(w * 4);
    }

    IMFMediaBuffer *buf = nullptr;
    HRESULT hr = sample->ConvertToContiguousBuffer(&buf);
    sample->Release();
    if (FAILED(hr) || !buf) {
        return -6;
    }

    BYTE *data = nullptr;
    DWORD cur_len = 0;
    hr = buf->Lock(&data, nullptr, &cur_len);
    if (FAILED(hr) || !data) {
        buf->Release();
        return -7;
    }

    if (w == 0 || height == 0 || w > 16384 || height > 16384 || stride == LONG_MIN) {
        buf->Unlock();
        buf->Release();
        return -8;
    }
    bool bottom_up = stride < 0;
    size_t abs_stride = (size_t)(bottom_up ? -stride : stride);
    size_t row_bytes = (size_t)w * 4;
    if (abs_stride < row_bytes || abs_stride > SIZE_MAX / (size_t)height) {
        buf->Unlock();
        buf->Release();
        return -8;
    }
    size_t min_bytes = abs_stride * (size_t)height;
    if ((size_t)cur_len < min_bytes) {
        buf->Unlock();
        buf->Release();
        return -8;
    }

    size_t out_len = (size_t)w * (size_t)height * 4;
    uint8_t *rgba = (uint8_t *)malloc(out_len);
    if (!rgba) {
        buf->Unlock();
        buf->Release();
        return -9;
    }

    for (UINT32 y = 0; y < height; y++) {
        UINT32 src_y = bottom_up ? (height - 1 - y) : y;
        const uint8_t *src = data + (size_t)src_y * abs_stride;
        uint8_t *dst = rgba + (size_t)y * (size_t)w * 4;
        for (UINT32 x = 0; x < w; x++) {
            // RGB32 (BGRA) -> RGBA
            dst[x * 4 + 0] = src[x * 4 + 2];
            dst[x * 4 + 1] = src[x * 4 + 1];
            dst[x * 4 + 2] = src[x * 4 + 0];
            dst[x * 4 + 3] = 255;
        }
    }

    buf->Unlock();
    buf->Release();

    *out_rgba = rgba;
    *out_w = w;
    *out_h = height;
    return 0;
}

void xq_win_camera_free_buf(uint8_t *buf) {
    if (buf) free(buf);
}

void xq_win_camera_close(void *ptr) {
    if (!ptr) return;
    ComGuard com;
    auto *h = static_cast<XqWinCameraHandle *>(ptr);
    if (h->reader) h->reader->Release();
    if (h->source) {
        h->source->Shutdown();
        h->source->Release();
    }
    if (h->mf_started) MFShutdown();
    delete h;
}

} // extern "C"
