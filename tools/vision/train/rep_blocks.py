"""Clean-room structural reparameterization building blocks (MobileOne/RepVGG style).

All deployed layers collapse cleanly into standard single-path `Conv2d(bias=True)`,
`SiLU`, `Sigmoid`, `AvgPool2d`, and `Add` — strictly within the `tract-onnx` 0.21 /
ONNXRuntime / CoreML / NNAPI fast operator whitelist.
"""

from __future__ import annotations

import copy
from typing import Sequence

import torch
import torch.nn as nn


def fuse_conv_bn(conv: nn.Conv2d, bn: nn.BatchNorm2d) -> tuple[torch.Tensor, torch.Tensor]:
    """Mathematically fold Conv2d + BatchNorm2d into `(weight, bias)`."""
    w = conv.weight
    b = conv.bias if conv.bias is not None else torch.zeros(conv.out_channels, device=w.device, dtype=w.dtype)
    mean = bn.running_mean
    var = bn.running_var
    gamma = bn.weight
    beta = bn.bias
    eps = bn.eps
    std = (var + eps).sqrt()
    t = (gamma / std).reshape(-1, 1, 1, 1)
    fused_w = w * t
    fused_b = (b - mean) * (gamma / std) + beta
    return fused_w, fused_b


def _bn_to_conv_weight(
    bn: nn.BatchNorm2d,
    channels: int,
    kernel_size: int,
    groups: int,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Represent a residual identity BatchNorm as an equivalent Conv2d kernel."""
    in_per_group = channels // groups
    k = torch.zeros((channels, in_per_group, kernel_size, kernel_size), device=bn.weight.device, dtype=bn.weight.dtype)
    c = kernel_size // 2
    for i in range(channels):
        k[i, i % in_per_group, c, c] = 1.0
    std = (bn.running_var + bn.eps).sqrt()
    t = (bn.weight / std).reshape(-1, 1, 1, 1)
    return k * t, bn.bias - bn.running_mean * (bn.weight / std)


def _pad_1x1_to_3x3(kernel: torch.Tensor) -> torch.Tensor:
    return torch.nn.functional.pad(kernel, [1, 1, 1, 1])


class RepConv(nn.Module):
    """Reparameterizable Conv2d block (training multi-branch -> deploy single Conv2d)."""

    def __init__(
        self,
        in_ch: int,
        out_ch: int,
        kernel_size: int = 3,
        stride: int = 1,
        groups: int = 1,
        num_branches: int = 2,
        act: bool = True,
    ) -> None:
        super().__init__()
        self.in_ch = in_ch
        self.out_ch = out_ch
        self.kernel_size = kernel_size
        self.stride = stride
        self.groups = groups
        self.padding = kernel_size // 2
        self.deployed = False
        self.act = nn.SiLU(inplace=True) if act else nn.Identity()

        self.branches = nn.ModuleList(
            [
                nn.Sequential(
                    nn.Conv2d(in_ch, out_ch, kernel_size, stride=stride, padding=self.padding, groups=groups, bias=False),
                    nn.BatchNorm2d(out_ch),
                )
                for _ in range(num_branches)
            ]
        )
        self.branch_1x1 = (
            nn.Sequential(
                nn.Conv2d(in_ch, out_ch, 1, stride=stride, padding=0, groups=groups, bias=False),
                nn.BatchNorm2d(out_ch),
            )
            if kernel_size == 3
            else None
        )
        self.branch_id = nn.BatchNorm2d(out_ch) if (in_ch == out_ch and stride == 1) else None
        self.rbr_reparam: nn.Conv2d | None = None

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        if self.deployed and self.rbr_reparam is not None:
            return self.act(self.rbr_reparam(x))
        out = self.branches[0](x)
        for b in self.branches[1:]:
            out = out + b(x)
        if self.branch_1x1 is not None:
            out = out + self.branch_1x1(x)
        if self.branch_id is not None:
            out = out + self.branch_id(x)
        return self.act(out)

    def reparameterize(self) -> None:
        if self.deployed:
            return
        w_sum: torch.Tensor | None = None
        b_sum: torch.Tensor | None = None
        for b in self.branches:
            fw, fb = fuse_conv_bn(b[0], b[1])
            w_sum = fw if w_sum is None else w_sum + fw
            b_sum = fb if b_sum is None else b_sum + fb
        if self.branch_1x1 is not None:
            fw, fb = fuse_conv_bn(self.branch_1x1[0], self.branch_1x1[1])
            fw = _pad_1x1_to_3x3(fw)
            w_sum = w_sum + fw
            b_sum = b_sum + fb
        if self.branch_id is not None:
            fw, fb = _bn_to_conv_weight(self.branch_id, self.out_ch, self.kernel_size, self.groups)
            w_sum = w_sum + fw
            b_sum = b_sum + fb

        assert w_sum is not None and b_sum is not None
        rep = nn.Conv2d(
            self.in_ch, self.out_ch, self.kernel_size, stride=self.stride,
            padding=self.padding, groups=self.groups, bias=True,
        ).to(device=w_sum.device, dtype=w_sum.dtype)
        rep.weight.data.copy_(w_sum)
        rep.bias.data.copy_(b_sum)
        self.rbr_reparam = rep
        del self.branches
        del self.branch_1x1
        del self.branch_id
        self.deployed = True


class SEBlock(nn.Module):
    """Lightweight Squeeze-and-Excitation channel attention using ONNX-safe ops."""

    def __init__(self, channels: int, reduction: int = 4) -> None:
        super().__init__()
        mid = max(8, channels // reduction)
        self.fc1 = nn.Conv2d(channels, mid, kernel_size=1, bias=True)
        self.act = nn.SiLU(inplace=True)
        self.fc2 = nn.Conv2d(mid, channels, kernel_size=1, bias=True)
        self.sig = nn.Sigmoid()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        w = x.mean(dim=(2, 3), keepdim=True)
        w = self.sig(self.fc2(self.act(self.fc1(w))))
        return x * w


class RepDWBlock(nn.Module):
    """MobileOne-style Depthwise-Separable Reparameterizable Block with optional SE."""

    def __init__(
        self,
        in_ch: int,
        out_ch: int,
        stride: int = 1,
        use_se: bool = False,
        num_branches: int = 2,
    ) -> None:
        super().__init__()
        self.use_res = stride == 1 and in_ch == out_ch
        self.dw = RepConv(in_ch, in_ch, kernel_size=3, stride=stride, groups=in_ch, num_branches=num_branches, act=True)
        self.se = SEBlock(in_ch) if use_se else nn.Identity()
        self.pw = RepConv(in_ch, out_ch, kernel_size=1, stride=1, groups=1, num_branches=num_branches, act=True)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out = self.pw(self.se(self.dw(x)))
        return out + x if self.use_res else out

    def reparameterize(self) -> None:
        self.dw.reparameterize()
        self.pw.reparameterize()


class RMSNorm(nn.Module):
    """Root Mean Square Layer Normalization using primitive ONNX ops (zero `Sub` ops).

    Strictly faster than LayerNorm on CPU and avoids `tract-linalg 0.21.20`
    ARM64 SIMD `arm64simd_unicast_sub_f32_16n` panic.
    """

    def __init__(self, dim: int, eps: float = 1e-5) -> None:
        super().__init__()
        self.eps = eps
        self.weight = nn.Parameter(torch.ones(dim))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        rms = torch.sqrt((x * x).mean(dim=-1, keepdim=True) + self.eps)
        return (x / rms) * self.weight


class ExplicitLayerNorm(nn.Module):
    """Primitive-op LayerNorm avoiding opset-17 `LayerNormalization` quirks in tract-onnx 0.21."""

    def __init__(self, dim: int, eps: float = 1e-5) -> None:
        super().__init__()
        self.eps = eps
        self.weight = nn.Parameter(torch.ones(dim))
        self.bias = nn.Parameter(torch.zeros(dim))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        mean = x.mean(dim=-1, keepdim=True)
        diff = x - mean
        var = (diff * diff).mean(dim=-1, keepdim=True)
        normed = diff / torch.sqrt(var + self.eps)
        return normed * self.weight + self.bias


def reparameterize_module(model: nn.Module) -> nn.Module:
    """In-place reparameterize all `RepConv` / `RepDWBlock` submodules for deployment."""
    for m in model.modules():
        if isinstance(m, RepConv):
            m.reparameterize()
    return model


def bake_input_norm_into_first_conv(
    conv: nn.Conv2d,
    mean: Sequence[float],
    std: Sequence[float],
) -> None:
    """Fold `(x - mean) / std` directly into the first Conv2d's weight and bias."""
    with torch.no_grad():
        m = torch.tensor(mean, device=conv.weight.device, dtype=conv.weight.dtype).reshape(1, -1, 1, 1)
        s = torch.tensor(std, device=conv.weight.device, dtype=conv.weight.dtype).reshape(1, -1, 1, 1)
        w = conv.weight.data
        bias_shift = (w * (m / s)).sum(dim=(1, 2, 3))
        conv.weight.data = w / s
        if conv.bias is None:
            conv.bias = nn.Parameter(-bias_shift)
        else:
            conv.bias.data = conv.bias.data - bias_shift


def split_weight_decay_params(model: nn.Module, weight_decay: float) -> list[dict]:
    """Disable weight decay on biases, BatchNorm, and LayerNorm parameters."""
    decay, no_decay = [], []
    for name, p in model.named_parameters():
        if not p.requires_grad:
            continue
        if p.ndim <= 1 or name.endswith(".bias") or "norm" in name.lower() or "bn" in name.lower():
            no_decay.append(p)
        else:
            decay.append(p)
    return [
        {"params": decay, "weight_decay": weight_decay},
        {"params": no_decay, "weight_decay": 0.0},
    ]


class ModelEMA:
    """Exponential Moving Average with warmup decay ramp for robust generalization."""

    def __init__(self, model: nn.Module, decay: float = 0.996) -> None:
        self.ema = copy.deepcopy(model).eval()
        for p in self.ema.parameters():
            p.requires_grad_(False)
        self.decay = float(decay)
        self.updates = 0

    @torch.no_grad()
    def update(self, model: nn.Module) -> None:
        self.updates += 1
        d = self.decay * (1.0 - torch.exp(torch.tensor(-self.updates / 200.0)).item())
        msd = model.state_dict()
        for k, v in self.ema.state_dict().items():
            if v.dtype.is_floating_point:
                v.mul_(d).add_(msd[k].detach(), alpha=1.0 - d)
            else:
                v.copy_(msd[k])
