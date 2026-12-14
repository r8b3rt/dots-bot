"""Export the fully convolutional Dots policy/value model to ONNX."""

import argparse
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F


class ResidualBlock(nn.Module):
    def __init__(self, channels):
        super().__init__()
        self.branch = nn.Sequential(
            nn.Conv2d(channels, channels, 3, padding=1, bias=False),
            nn.BatchNorm2d(channels),
            nn.ReLU(),
            nn.Conv2d(channels, channels, 3, padding=1, bias=False),
            nn.BatchNorm2d(channels),
        )

    def forward(self, features):
        return torch.relu(features + self.branch(features))


class DotsResNet(nn.Module):
    def __init__(self):
        super().__init__()
        channels = 192
        self.trunk = nn.Sequential(
            nn.Conv2d(5, channels, 3, stride=2, padding=1, bias=False),
            nn.BatchNorm2d(channels),
            nn.ReLU(),
            *(ResidualBlock(channels) for _ in range(16)),
        )
        self.policy = nn.Conv2d(channels, 4, 1)
        self.local_policy = nn.Sequential(nn.Conv2d(5, 16, 3, padding=1), nn.ReLU(), nn.Conv2d(16, 1, 1))
        self.value = nn.Sequential(nn.Linear(channels, 192), nn.ReLU(), nn.Linear(192, 1), nn.Tanh())

    def forward(self, board):
        features = self.trunk(board)
        # Give each cell in a 2×2 block its own logit, including odd board sizes.
        height, width = board.shape[-2:]
        context = F.pixel_shuffle(self.policy(features), 2)[:, :, :height, :width]
        policy = context + self.local_policy(board)
        return policy.squeeze(1), self.value(features.mean(dim=(2, 3)))


def create_model():
    torch.manual_seed(5161)
    return DotsResNet()


def export_model(model, output):
    model.eval()
    output.parent.mkdir(parents=True, exist_ok=True)
    with torch.inference_mode():
        torch.onnx.export(
            model, (torch.zeros(1, 5, 15, 15),), str(output),
            input_names=["board"], output_names=["policy", "value"],
            dynamic_axes={
                "board": {0: "batch", 2: "height", 3: "width"},
                "policy": {0: "batch", 1: "height", 2: "width"},
                "value": {0: "batch"},
            },
            opset_version=17, dynamo=False,
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--checkpoint", type=Path)
    args = parser.parse_args()
    model = create_model()
    if args.checkpoint:
        model.load_state_dict(torch.load(args.checkpoint, map_location="cpu", weights_only=True))
    export_model(model, args.output)
    params = sum(parameter.numel() for parameter in model.parameters())
    print(f"{params:,} trainable parameters | {args.output}")


if __name__ == "__main__":
    main()
