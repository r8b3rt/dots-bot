"""Export the fully convolutional Dots policy/value model to ONNX."""

import argparse
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F


class SizeBatchNorm(nn.BatchNorm2d):
    """Shared affine parameters with independent inference statistics by board size."""

    def __init__(self, channels):
        super().__init__(channels)
        self.register_buffer("size_mean", torch.zeros(4, channels))
        self.register_buffer("size_var", torch.ones(4, channels))
        self.register_buffer("size_batches", torch.zeros(4, dtype=torch.long))
        self.calibrating = False
        self.fixed_bucket = None

    def forward(self, features, buckets):
        if self.training or self.calibrating:
            bucket = int(buckets[0])
            self.size_batches[bucket] += 1
            momentum = 1.0 / int(self.size_batches[bucket]) if self.calibrating else self.momentum
            return F.batch_norm(features, self.size_mean[bucket], self.size_var[bucket],
                                self.weight, self.bias, True, momentum, self.eps)
        if self.fixed_bucket is not None:
            return F.batch_norm(features, self.size_mean[self.fixed_bucket], self.size_var[self.fixed_bucket],
                                self.weight, self.bias, False, 0.0, self.eps)
        mean = self.size_mean.index_select(0, buckets)
        variance = self.size_var.index_select(0, buckets)
        scale = torch.rsqrt(variance + self.eps) * self.weight
        offset = self.bias - mean * scale
        return features * scale[:, :, None, None] + offset[:, :, None, None]


class ResidualBlock(nn.Module):
    def __init__(self, channels):
        super().__init__()
        self.branch = nn.Sequential(
            nn.Conv2d(channels, channels, 3, padding=1, bias=False),
            SizeBatchNorm(channels),
            nn.ReLU(),
            nn.Conv2d(channels, channels, 3, padding=1, bias=False),
            SizeBatchNorm(channels),
        )

    def forward(self, features, buckets):
        branch = self.branch[2](self.branch[1](self.branch[0](features), buckets))
        branch = self.branch[4](self.branch[3](branch), buckets)
        return torch.relu(features + branch)


class DotsResNet(nn.Module):
    def __init__(self):
        super().__init__()
        channels = 192
        self.trunk = nn.Sequential(
            nn.Conv2d(5, channels, 3, stride=2, padding=1, bias=False),
            SizeBatchNorm(channels),
            nn.ReLU(),
            *(ResidualBlock(channels) for _ in range(16)),
        )
        self.policy = nn.Conv2d(channels, 4, 1)
        self.local_policy = nn.Sequential(nn.Conv2d(5, 16, 3, padding=1), nn.ReLU(), nn.Conv2d(16, 1, 1))
        self.value = nn.Sequential(nn.Linear(channels, 192), nn.ReLU(), nn.Linear(192, 1), nn.Tanh())
        self.color_embedding = nn.Embedding(2, channels)
        nn.init.zeros_(self.color_embedding.weight)
        self.size_embedding = nn.Sequential(nn.Linear(2, 32), nn.ReLU(), nn.Linear(32, channels))

    def forward(self, board, color, board_size):
        scale = torch.log(board_size / 15.0)
        context = self.color_embedding(color) + self.size_embedding(scale)
        edge = board_size.amax(dim=1)
        buckets = (edge > 12.5).long() + (edge > 17.5).long() + (edge > 25).long()
        features = self.trunk[2](self.trunk[1](self.trunk[0](board), buckets)) + context[:, :, None, None]
        for block in self.trunk[3:]:
            features = block(features, buckets)
        # Give each cell in a 2×2 block its own logit, including odd board sizes.
        height, width = board.shape[-2:]
        context = F.pixel_shuffle(self.policy(features), 2)[:, :, :height, :width]
        policy = context + self.local_policy(board)
        return policy.squeeze(1), self.value(features.mean(dim=(2, 3)))


def create_model():
    torch.manual_seed(5161)
    return DotsResNet()


def load_weights(model, path):
    checkpoint = torch.load(path, map_location="cpu", weights_only=True)
    weights = checkpoint.get("model", checkpoint)
    if "color_embedding.weight" not in weights:
        weights["color_embedding.weight"] = torch.zeros_like(model.color_embedding.weight)
    if "size_embedding.0.weight" not in weights:
        weights.update({f"size_embedding.{name}": tensor for name, tensor in model.size_embedding.state_dict().items()})
        weights["size_embedding.2.weight"] = torch.zeros_like(model.size_embedding[2].weight)
        weights["size_embedding.2.bias"] = torch.zeros_like(model.size_embedding[2].bias)
    for name, module in model.named_modules():
        if isinstance(module, SizeBatchNorm) and f"{name}.size_mean" not in weights:
            weights[f"{name}.size_mean"] = weights[f"{name}.running_mean"].repeat(4, 1)
            weights[f"{name}.size_var"] = weights[f"{name}.running_var"].repeat(4, 1)
            weights[f"{name}.size_batches"] = torch.zeros(4, dtype=torch.long)
    model.load_state_dict(weights)
    return checkpoint.get("optimizer")


def export_model(model, output, fixed_size=None):
    model.eval()
    output.parent.mkdir(parents=True, exist_ok=True)
    size = fixed_size or 15
    if fixed_size is not None:
        bucket = (10, 15, 20).index(fixed_size)
        for module in model.modules():
            if isinstance(module, SizeBatchNorm):
                module.fixed_bucket = bucket
    with torch.inference_mode():
        torch.onnx.export(
            model, (torch.zeros(1, 5, size, size), torch.zeros(1, dtype=torch.int64), torch.full((1, 2), float(size))),
            str(output), input_names=["board", "color", "board_size"], output_names=["policy", "value"],
            dynamic_axes={
                "board": {0: "batch", 2: "height", 3: "width"},
                "color": {0: "batch"},
                "board_size": {0: "batch"},
                "policy": {0: "batch", 1: "height", 2: "width"},
                "value": {0: "batch"},
            },
            opset_version=17, dynamo=False,
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--checkpoint", type=Path)
    parser.add_argument("--fresh-weights", type=Path)
    parser.add_argument("--fixed-size", type=int, choices=(10, 15, 20))
    args = parser.parse_args()
    model = create_model()
    if args.checkpoint:
        load_weights(model, args.checkpoint)
    if args.fresh_weights:
        if args.checkpoint:
            parser.error("--fresh-weights cannot be combined with --checkpoint")
        args.fresh_weights.parent.mkdir(parents=True, exist_ok=True)
        torch.save(model.state_dict(), args.fresh_weights)
    export_model(model, args.output, args.fixed_size)
    params = sum(parameter.numel() for parameter in model.parameters())
    print(f"{params:,} trainable parameters | {args.output}")


if __name__ == "__main__":
    main()
