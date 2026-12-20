"""Stage 2: Clean-room `BoardGridFormer` (full-board context piece recognizer).

Key architectural properties:
  - Input: `[90, 3, 64, 64]` locally perspective-rectified cell crops (`[0, 1]` RGB).
  - Detail-preserving RepConv stem (`64x64` stride=1 first!) + SE + dual Avg/Max pooling.
  - 2-layer Pre-LN Self-Attention across all 90 board tokens with ZERO positional encoding:
      * Mathematically PERMUTATION-EQUIVARIANT on `cell_logits` and `cell_embed`.
      * Impossible to memorize opening piece positions.
      * Every square attends to the entire board's skin, ink, lighting, and disc palette
        in a single forward pass (zero-shot skin & inverted-color adaptation!).
  - Strict ONNX Opset 17 primitive ops only (`ExplicitLayerNorm`, explicit `q@k.T`,
    fixed `AvgPool2d(4)`/`MaxPool2d(4)`, folded RepConv) for universal `tract-onnx` 0.21,
    ONNXRuntime, CoreML, and NNAPI compatibility.
  - Exported outputs:
      * `cell_logits`   `[90, 15]` (temperature-calibrated logits baked into head)
      * `cell_occluded` `[90, 1]`  (per-cell occlusion logits)
      * `orient_logits` `[2]`      (half-board mean-diff orientation prior)
      * `cell_embed`    `[90, 64]` (L2-normalized metric embeddings)
  - Training-only auxiliary heads (`aux_local_logits`, `aux_camp`, `aux_kind`) are
    stripped completely on ONNX export (zero inference cost).
"""

from __future__ import annotations

import math

import torch
import torch.nn as nn

from rep_blocks import RMSNorm, RepConv, RepDWBlock, reparameterize_module


class BoardContextBlock(nn.Module):
    """Permutation-equivariant Pre-LN Multi-Head Self-Attention block (NO positional encoding)."""

    def __init__(self, dim: int, num_heads: int = 4, ffn_ratio: float = 2.0) -> None:
        super().__init__()
        if dim % num_heads != 0:
            raise ValueError(f"dim {dim} must be divisible by num_heads {num_heads}")
        self.dim = dim
        self.num_heads = num_heads
        self.head_dim = dim // num_heads
        self.scale = 1.0 / math.sqrt(float(self.head_dim))

        self.norm1 = RMSNorm(dim)
        self.qkv = nn.Linear(dim, dim * 3, bias=True)
        self.proj = nn.Linear(dim, dim, bias=True)

        self.norm2 = RMSNorm(dim)
        hidden = int(round(dim * ffn_ratio))
        self.ffn = nn.Sequential(
            nn.Linear(dim, hidden, bias=True),
            nn.SiLU(inplace=True),
            nn.Linear(hidden, dim, bias=True),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: [B, N, D]
        bsz, n_tok, dim = x.shape
        h = self.norm1(x)
        qkv = self.qkv(h).reshape(bsz, n_tok, 3, self.num_heads, self.head_dim)
        qkv = qkv.permute(2, 0, 3, 1, 4)  # [3, B, H, N, Hd]
        q, k, v = qkv[0], qkv[1], qkv[2]
        attn = torch.matmul(q, k.transpose(-2, -1)) * self.scale
        attn = torch.softmax(attn, dim=-1)
        out = torch.matmul(attn, v)  # [B, H, N, Hd]
        out = out.transpose(1, 2).reshape(bsz, n_tok, dim)
        x = x + self.proj(out)
        x = x + self.ffn(self.norm2(x))
        return x


class BoardGridFormer(nn.Module):
    def __init__(self, arch: str = "small", cell_size: int = 64, embed_dim: int = 64) -> None:
        super().__init__()
        self.arch = arch
        self.cell_size = int(cell_size)
        self.embed_dim = int(embed_dim)
        if arch == "nano":
            c0, c1, c2, c3, c4 = 16, 24, 48, 64, 96
            d_model, n_heads, n_layers = 128, 4, 2
            nb = 2
        elif arch == "small":
            c0, c1, c2, c3, c4 = 20, 32, 56, 80, 112
            d_model, n_heads, n_layers = 144, 4, 2
            nb = 2
        elif arch == "teacher":
            c0, c1, c2, c3, c4 = 32, 48, 96, 144, 192
            d_model, n_heads, n_layers = 256, 8, 4
            nb = 3
        else:
            raise ValueError(f"Unknown BoardGridFormer arch: {arch!r}")

        self.d_model = d_model

        # Detail-preserving local stroke encoder (stride=1 at full 64x64 first!)
        self.stem = nn.Sequential(
            RepConv(3, c0, kernel_size=3, stride=1, num_branches=nb),  # 64 -> 64
            RepConv(c0, c1, kernel_size=3, stride=2, num_branches=nb), # 64 -> 32
        )
        self.stage2 = nn.Sequential(
            RepDWBlock(c1, c2, stride=2, use_se=False, num_branches=nb),  # 32 -> 16
            RepDWBlock(c2, c2, stride=1, use_se=True, num_branches=nb),
        )
        self.stage3 = nn.Sequential(
            RepDWBlock(c2, c3, stride=2, use_se=True, num_branches=nb),   # 16 -> 8
            RepDWBlock(c3, c3, stride=1, use_se=True, num_branches=nb),
        )
        self.stage4 = nn.Sequential(
            RepDWBlock(c3, c4, stride=2, use_se=True, num_branches=nb),   # 8 -> 4
            RepDWBlock(c4, c4, stride=1, use_se=True, num_branches=nb),
        )

        # Fixed pool kernel for 64/16 = 4 -> avoids dynamic GlobalMaxPool quirks
        pool_k = max(1, self.cell_size // 16)
        self.avg_pool = nn.AvgPool2d(kernel_size=pool_k)
        self.max_pool = nn.MaxPool2d(kernel_size=pool_k)
        self.local_proj = nn.Linear(c4 * 2, d_model, bias=True)

        # Zero-positional-encoding board context transformer
        self.ctx_blocks = nn.ModuleList(
            [BoardContextBlock(d_model, num_heads=n_heads, ffn_ratio=2.0) for _ in range(n_layers)]
        )
        self.ctx_norm = RMSNorm(d_model)

        # Exported production heads
        self.head_cell = nn.Linear(d_model, 15, bias=True)
        self.head_occ = nn.Linear(d_model, 1, bias=True)
        self.head_orient = nn.Linear(d_model * 2, 2, bias=True)
        self.head_embed = nn.Linear(d_model, embed_dim, bias=True)

        # Training-only deep-supervision & auxiliary heads (stripped on ONNX export)
        self.aux_local = nn.Linear(d_model, 15, bias=True)
        self.aux_camp = nn.Linear(d_model, 3, bias=True)
        self.aux_kind = nn.Linear(d_model, 8, bias=True)

    def forward_board(self, cells: torch.Tensor, return_aux: bool = False):
        """Run forward pass on `[B, 90, 3, H, W]` board batches."""
        bsz, n_cells, ch, h, w = cells.shape
        x = cells.reshape(bsz * n_cells, ch, h, w)
        x = self.stage4(self.stage3(self.stage2(self.stem(x))))
        f_avg = self.avg_pool(x).reshape(bsz * n_cells, -1)
        f_max = self.max_pool(x).reshape(bsz * n_cells, -1)
        f_local = self.local_proj(torch.cat([f_avg, f_max], dim=1)).reshape(bsz, n_cells, self.d_model)

        f_ctx = f_local
        for blk in self.ctx_blocks:
            f_ctx = blk(f_ctx)
        f_ctx = self.ctx_norm(f_ctx)

        cell_logits = self.head_cell(f_ctx)
        cell_occ = self.head_occ(f_ctx)
        half_pair = torch.cat([f_ctx[:, :45, :].mean(dim=1), f_ctx[:, 45:, :].mean(dim=1)], dim=-1)
        orient_logits = self.head_orient(half_pair)

        raw_emb = self.head_embed(f_ctx)
        emb_norm = torch.sqrt((raw_emb * raw_emb).sum(dim=-1, keepdim=True) + 1e-6)
        cell_embed = raw_emb / emb_norm

        if not return_aux:
            return cell_logits, cell_occ, orient_logits, cell_embed

        return (
            cell_logits,
            cell_occ,
            orient_logits,
            cell_embed,
            self.aux_local(f_local),
            self.aux_camp(f_ctx),
            self.aux_kind(f_ctx),
        )

    def forward(self, cells: torch.Tensor):
        if cells.ndim == 4:
            # Deploy mode: [90, 3, H, W] -> squeeze batch dim on outputs
            c_l, c_o, ori, emb = self.forward_board(cells.unsqueeze(0), return_aux=False)
            return c_l.squeeze(0), c_o.squeeze(0), ori.squeeze(0), emb.squeeze(0)
        return self.forward_board(cells, return_aux=False)

    def reparameterize(self) -> "BoardGridFormer":
        reparameterize_module(self)
        return self

    def bake_temperature(self, temperature: float) -> float:
        """Fold optimal Temperature Scaling scalar `T` directly into `head_cell`."""
        t = max(0.25, min(5.0, float(temperature)))
        with torch.no_grad():
            self.head_cell.weight.div_(t)
            self.head_cell.bias.div_(t)
        return t


class BoardGridDeployWrapper(nn.Module):
    """Strict single-board `[90, 3, 64, 64]` export wrapper without aux heads."""

    def __init__(self, model: BoardGridFormer) -> None:
        super().__init__()
        self.model = model

    def forward(
        self, cells: torch.Tensor
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        c_l, c_o, ori, emb = self.model.forward_board(cells.unsqueeze(0), return_aux=False)
        return c_l.squeeze(0), c_o.squeeze(0), ori.squeeze(0), emb.squeeze(0)
