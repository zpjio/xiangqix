"""Stage 1: Clean-room `BoardCornerNet` (8-keypoint dual-half board locator).

Input:  `image`       `[B, 3, 320, 320]` float32 RGB in `[0, 1]` (letterboxed 114/255)
Outputs:
  - `corners_xy`      `[B, 8, 2]` normalized `[0, 1]` coordinates (DSNT 2D spatial soft-argmax)
  - `corner_vis`      `[B, 8]` visibility logits
  - `board_score`     `[B, 1]` board presence logit

Uses 2D DSNT (`Reshape -> Softmax -> MatMul(grid)`) over an `80x80` (stride-4) fused
FPN map (`P2`), giving joint (x, y) sub-pixel precision even on tall portrait
screenshots (`1640x2360`) and perspective captures with zero deconvolution overhead
and 100% primitive ONNX ops compatible with `tract-onnx` 0.21, `ort`, CoreML, and NNAPI.
"""

from __future__ import annotations

import torch
import torch.nn as nn
import torch.nn.functional as F

from rep_blocks import RepConv, RepDWBlock, reparameterize_module


def _build_coord_grid(h: int, w: int) -> torch.Tensor:
    """Return `[h * w, 2]` tensor of normalized `(x, y)` bin centers in `[0, 1]`."""
    xs = (torch.arange(w, dtype=torch.float32) + 0.5) / float(w)
    ys = (torch.arange(h, dtype=torch.float32) + 0.5) / float(h)
    yy, xx = torch.meshgrid(ys, xs, indexing="ij")
    return torch.stack([xx, yy], dim=-1).reshape(h * w, 2)


class BoardCornerNet(nn.Module):
    def __init__(self, arch: str = "small", input_size: int = 320) -> None:
        super().__init__()
        self.arch = arch
        self.input_size = int(input_size)
        if arch == "nano":
            c1, c2, c3, c4, c5, fp, fp_p2 = 16, 24, 48, 64, 96, 56, 36
            nb = 2
        elif arch == "small":
            c1, c2, c3, c4, c5, fp, fp_p2 = 20, 32, 64, 96, 128, 72, 48
            nb = 2
        else:
            raise ValueError(f"Unknown BoardCornerNet arch: {arch!r}")

        self.hm_size = self.input_size // 4  # 80 for 320 (stride-4 sub-pixel accuracy)

        # Backbone (stride 2 -> 4 -> 8 -> 16 -> 32)
        self.stem = RepConv(3, c1, kernel_size=3, stride=2, num_branches=nb)        # 160
        self.stage2 = nn.Sequential(
            RepDWBlock(c1, c2, stride=2, num_branches=nb),                          # 80 (C2)
            RepDWBlock(c2, c2, stride=1, num_branches=nb),
        )
        self.stage3 = nn.Sequential(
            RepDWBlock(c2, c3, stride=2, num_branches=nb),                          # 40 (C3)
            RepDWBlock(c3, c3, stride=1, use_se=True, num_branches=nb),
        )
        self.stage4 = nn.Sequential(
            RepDWBlock(c3, c4, stride=2, num_branches=nb),                          # 20 (C4)
            RepDWBlock(c4, c4, stride=1, use_se=True, num_branches=nb),
        )
        self.stage5 = nn.Sequential(
            RepDWBlock(c4, c5, stride=2, num_branches=nb),                          # 10 (C5)
            RepDWBlock(c5, c5, stride=1, use_se=True, num_branches=nb),
        )

        # Compact top-down FPN fusing C5 -> C4 -> C3 -> C2 into P2 [B, fp_p2, 80, 80]
        self.lat5 = nn.Conv2d(c5, fp, kernel_size=1, bias=True)
        self.lat4 = nn.Conv2d(c4, fp, kernel_size=1, bias=True)
        self.lat3 = nn.Conv2d(c3, fp, kernel_size=1, bias=True)
        self.fpn4 = RepDWBlock(fp, fp, stride=1, num_branches=nb)
        self.fpn3 = RepDWBlock(fp, fp, stride=1, use_se=True, num_branches=nb)

        self.lat2 = nn.Conv2d(c2, fp_p2, kernel_size=1, bias=True)
        self.p3_to_p2 = nn.Conv2d(fp, fp_p2, kernel_size=1, bias=True)
        self.fpn2 = RepDWBlock(fp_p2, fp_p2, stride=1, use_se=False, num_branches=nb)

        # DSNT 8-keypoint head on P2 (80x80)
        self.kp_conv = RepDWBlock(fp_p2, fp_p2, stride=1, num_branches=nb)
        self.kp_logits = nn.Conv2d(fp_p2, 8, kernel_size=1, bias=True)
        self.register_buffer("coord_grid", _build_coord_grid(self.hm_size, self.hm_size), persistent=True)

        # Presence & visibility heads from pooled C5 + P3
        self.vis_head = nn.Linear(c5 + fp, 8)
        self.pres_head = nn.Linear(c5 + fp, 1)

    def forward_with_heatmaps(
        self, x: torch.Tensor
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        c2 = self.stage2(self.stem(x))
        c3 = self.stage3(c2)
        c4 = self.stage4(c3)
        c5 = self.stage5(c4)

        p5 = self.lat5(c5)
        p4 = self.fpn4(self.lat4(c4) + F.interpolate(p5, scale_factor=2.0, mode="nearest"))
        p3 = self.fpn3(self.lat3(c3) + F.interpolate(p4, scale_factor=2.0, mode="nearest"))
        p2 = self.fpn2(self.lat2(c2) + F.interpolate(self.p3_to_p2(p3), scale_factor=2.0, mode="nearest"))

        hm_logits = self.kp_logits(self.kp_conv(p2))  # [B, 8, 80, 80]
        bsz = hm_logits.shape[0]
        hm_flat = hm_logits.reshape(bsz, 8, self.hm_size * self.hm_size)
        hm_probs = torch.softmax(hm_flat, dim=-1)
        corners_xy = torch.matmul(hm_probs, self.coord_grid)  # [B, 8, 2]

        g_c5 = c5.mean(dim=(2, 3))
        g_p3 = p3.mean(dim=(2, 3))
        g = torch.cat([g_c5, g_p3], dim=1)
        corner_vis = self.vis_head(g)
        board_score = self.pres_head(g)
        return corners_xy, corner_vis, board_score, hm_probs

    def forward(self, x: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        corners_xy, corner_vis, board_score, _ = self.forward_with_heatmaps(x)
        return corners_xy, corner_vis, board_score

    def reparameterize(self) -> "BoardCornerNet":
        reparameterize_module(self)
        return self
