"""Calibrate inference normalization per field using completed self-play positions."""

import argparse
import json
from pathlib import Path
import random

import torch
from torch.nn import functional as F

from export_resnet import SizeBatchNorm, create_model, load_weights
from train_resnet_teacher import batch_from, learned_hash, load_replay


def metrics(model, batch):
    boards, colors, targets, values = batch
    sizes = boards.new_full((len(boards), 2), boards.shape[-1])
    policy, value = model(boards, colors, sizes)
    occupied = boards[:, :4].bool().any(dim=1).flatten(1)
    logits = policy.flatten(1).masked_fill(occupied, float("-inf"))
    log_prob = F.log_softmax(logits, dim=1).masked_fill(occupied, 0)
    return {"policyLoss": float(-(targets * log_prob).sum(dim=1).mean()),
            "valueLoss": float(F.mse_loss(value[:, 0], values))}


def calibrate(model, replay, rng):
    norms = [module for module in model.modules() if isinstance(module, SizeBatchNorm)]
    results = []
    model.eval()
    with torch.no_grad():
        for bucket, size in enumerate((10, 15, 20)):
            rows = [row for row in replay if row[0] == size and row[2] is not None]
            if len(rows) < 128:
                continue
            rng.shuffle(rows)
            validation = batch_from(rows[:96], rng)
            before = metrics(model, validation)
            old = [(norm.size_mean[bucket].clone(), norm.size_var[bucket].clone(), norm.size_batches[bucket].clone())
                   for norm in norms]
            for norm in norms:
                norm.size_mean[bucket].zero_()
                norm.size_var[bucket].fill_(1)
                norm.size_batches[bucket].zero_()
                norm.calibrating = True
            try:
                for _ in range(16):
                    boards, colors, _, _ = batch_from(rng.sample(rows[96:], min(16, len(rows) - 96)), rng)
                    model(boards, colors, boards.new_full((len(boards), 2), size))
            finally:
                for norm in norms:
                    norm.calibrating = False
            after = metrics(model, validation)
            accepted = after["policyLoss"] + after["valueLoss"] < before["policyLoss"] + before["valueLoss"]
            if not accepted:
                for norm, (mean, variance, count) in zip(norms, old):
                    norm.size_mean[bucket].copy_(mean)
                    norm.size_var[bucket].copy_(variance)
                    norm.size_batches[bucket].copy_(count)
            result = {"size": size, "before": before, "after": after, "accepted": accepted}
            results.append(result)
            print(json.dumps(result), flush=True)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("replay", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    torch.set_num_threads(4)
    model = create_model()
    optimizer = load_weights(model, args.checkpoint)
    before = learned_hash(model)
    replay, _, _, _ = load_replay(args.replay, 200_000)
    result = calibrate(model, replay, random.Random(5161))
    assert learned_hash(model) == before, "Calibration must not change learned parameters"
    temporary = args.output.with_suffix(".tmp")
    torch.save({"model": model.state_dict(), "optimizer": optimizer, "normalizationCalibration": result}, temporary)
    temporary.replace(args.output)
    print(json.dumps({"parameterHash": before, "checkpoint": str(args.output), "calibration": result}), flush=True)


if __name__ == "__main__":
    main()
