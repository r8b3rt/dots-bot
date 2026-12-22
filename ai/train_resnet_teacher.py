"""Fit the Dots ResNet to teacher moves and outcomes from completed games."""

import argparse
from collections import deque
from hashlib import sha256
import json
from pathlib import Path
import random

import torch
from torch.nn import functional as F

from export_resnet import create_model, load_weights

def load_replay(path, capacity):
    replay = deque(maxlen=capacity)
    starts = set()
    latest_count = 0
    selfplay_only = True
    with path.open(encoding="utf-8") as source:
        for line in source:
            game = json.loads(line)
            size = game["size"]
            cells = size * size
            stride = game.get("stride", 1)
            assert game["version"] == 1 and size in (10, 15, 20, 50) and stride in (1, 5)
            learner = game["learner"]
            selfplay_only = selfplay_only and game.get("source") == "selfplay"
            key = (size, game["seed"], learner)
            assert learner in ("red", "blue") and key not in starts
            starts.add(key)
            positions = game["positions"]
            assert len(positions) == len(range(2, cells, stride))
            latest_count = len(positions)
            margin = game["margin"]
            result = (margin > 0) - (margin < 0)
            for ply, row in zip(range(2, cells, stride), positions):
                planes, target, value = row["features"], row["policy"], row["value"]
                assert len(planes) == 5
                assert row.get("ply", ply) == ply
                assert all(len(set(plane)) == len(plane) and all(0 <= i < cells for i in plane) for plane in planes)
                red_turn = ply % 2 == 0
                correction = row.get("correction", False)
                teacher_label = row.get("teacherLabel", False)
                assert value == (result if red_turn else -result)
                if game.get("source") == "selfplay":
                    assert isinstance(target, list) and target
                else:
                    learner_turn = red_turn == (learner == "red")
                    lesson = correction or teacher_label
                    assert not lesson or (learner_turn and target is not None)
                    assert (target is None) == (learner_turn and not lesson)
                occupied = set().union(*planes[:4])
                assert len(occupied) == ply and len(planes[4]) == 1 and planes[4][0] in occupied
                if isinstance(target, list):
                    assert len({index for index, _ in target}) == len(target)
                    assert all(0 <= index < cells and index not in occupied and visits > 0
                               for index, visits in target)
                else:
                    assert target is None or (0 <= target < cells and target not in occupied)
                replay.append((size, planes, target, value, int(not red_turn), 2 if correction else int(teacher_label)))
    if not replay or not any(row[2] is not None for row in replay):
        raise ValueError("Replay must contain completed games and teacher moves")
    return list(replay), len(starts), min(latest_count, len(replay)), selfplay_only


def phase_buckets(rows):
    phases = [[] for _ in range(4)]
    for row in rows:
        size, planes = row[:2]
        ply = len(planes[0]) + len(planes[1])
        phases[min(3, 4 * ply // (size * size))].append(row)
    return [phase for phase in phases if phase]


def sample_phases(phases, count, rng):
    offset = rng.randrange(len(phases))
    rows = [rng.choice(phases[(offset + index) % len(phases)]) for index in range(count)]
    rng.shuffle(rows)
    return rows


def batch_from(rows, rng):
    inputs = []
    targets = []
    values = []
    colors = []
    for size, features, target, value, color, _ in rows:
        planes = torch.zeros(6, size * size)
        for index, active in enumerate(features):
            planes[index, active] = 1
        if isinstance(target, list):
            total = sum(visits for _, visits in target)
            for index, visits in target:
                planes[5, index] = visits / total
        elif target is not None:
            planes[5, target] = 1
        board = torch.rot90(planes.view(6, size, size), rng.randrange(4), dims=(1, 2))
        if rng.randrange(2):
            board = board.flip((2,))
        inputs.append(board[:5])
        targets.append(board[5].flatten())
        values.append(value)
        colors.append(color)
    return torch.stack(inputs), torch.tensor(colors), torch.stack(targets), torch.tensor(values, dtype=torch.float32)


def learned_hash(model):
    digest = sha256()
    for parameter in model.parameters():
        digest.update(parameter.detach().cpu().contiguous().numpy().tobytes())
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("replay", type=Path)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("--steps", type=int, default=8)
    parser.add_argument("--batch", type=int, default=8)
    parser.add_argument("--capacity", type=int, default=200_000)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--init", type=Path, help="Initialize from an earlier weights checkpoint")
    parser.add_argument("--seed", type=int, default=5161)
    parser.add_argument("--first-size", type=int, choices=(10, 15, 20, 50))
    args = parser.parse_args()
    if min(args.steps, args.batch, args.capacity, args.threads) < 1:
        parser.error("steps, batch, capacity and threads must be positive")
    torch.set_num_threads(args.threads)
    rng = random.Random(args.seed)
    replay, games, latest_count, selfplay = load_replay(args.replay, args.capacity)
    fresh = [row for row in replay[-latest_count:] if row[2] is not None]
    latest_size = replay[-1][0]
    buckets = {}
    for row in replay:
        buckets.setdefault(row[0], []).append(row)
    policy_count = sum(row[2] is not None for row in replay)
    lessons = {
        size: [row for row in rows if row[-1] > 0]
        for size, rows in buckets.items()
    }
    policy_rows = {size: [row for row in rows if row[2] is not None] for size, rows in buckets.items()}
    sizes = sorted(buckets)
    phases = {size: phase_buckets(rows) for size, rows in buckets.items()} if selfplay else {}
    decisive_phases = {size: phase_buckets([row for row in rows if row[3] != 0])
                       for size, rows in buckets.items()} if selfplay else {}
    fresh_phases = phase_buckets(fresh) if selfplay else []
    size_offset = rng.randrange(len(sizes)) if selfplay else 0
    print(json.dumps({"games": games, "positions": len(replay), "policyTargets": policy_count,
                      "sizes": {size: len(rows) for size, rows in buckets.items()}}), flush=True)
    model = create_model().train()
    optimizer_state = load_weights(model, args.init) if args.init else None
    before = learned_hash(model)
    colors_before = model.color_embedding.weight.detach().clone()
    sizes_before = model.size_embedding[2].weight.detach().clone()
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-4)
    if optimizer_state is not None:
        optimizer.load_state_dict(optimizer_state)
        del optimizer_state
        print(json.dumps({"optimizerResumed": True}), flush=True)
    for step in range(1, args.steps + 1):
        size = args.first_size if step == 1 and args.first_size else (
            sizes[(size_offset + step - 2) % len(sizes)] if selfplay else rng.choice(sizes))
        batch_size = min(args.batch, 2) if size == 50 else args.batch
        rows = sample_phases(phases[size], batch_size, rng) if selfplay else rng.choices(buckets[size], k=batch_size)
        if selfplay and decisive_phases[size]:
            count = batch_size // 2
            rows[:count] = sample_phases(decisive_phases[size], count, rng)
            rng.shuffle(rows)
        fresh_count = min(batch_size // 2 if selfplay else 2, batch_size) if size == latest_size and fresh else 0
        if selfplay and fresh_count and fresh[0][3] == 0:
            fresh_count = min(fresh_count, 2)
        if fresh_count:
            rows[:fresh_count] = sample_phases(fresh_phases, fresh_count, rng) if selfplay else rng.choices(fresh, k=fresh_count)
        if lessons[size] and fresh_count < batch_size:
            pool = lessons[size]
            rows[fresh_count] = rng.choices(pool, weights=[row[-1] for row in pool], k=1)[0]
        missing_targets = max(0, (batch_size + 1) // 2 - sum(row[2] is not None for row in rows))
        if missing_targets and policy_rows[size]:
            unlabeled = [index for index, row in enumerate(rows) if row[2] is None]
            for index in rng.sample(unlabeled, missing_targets):
                rows[index] = rng.choice(policy_rows[size])
        boards, colors, targets, values = batch_from(rows, rng)
        board_sizes = boards.new_full((batch_size, 2), size)
        policy, value = model(boards, colors, board_sizes)
        occupied = boards[:, :4].bool().any(dim=1).flatten(1)
        logits = policy.flatten(1).masked_fill(occupied, float("-inf"))
        count = targets.any(dim=1).sum()
        log_prob = F.log_softmax(logits, dim=1).masked_fill(occupied, 0)
        policy_loss = -(targets * log_prob).sum() / count.clamp_min(1)
        value_loss = F.mse_loss(value.squeeze(1), values)
        loss = policy_loss + value_loss
        if not torch.isfinite(loss):
            raise RuntimeError("Non-finite training loss")
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        if selfplay:
            torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=5.0, error_if_nonfinite=True)
        optimizer.step()
        print(json.dumps({"step": step, "size": size, "policyLoss": policy_loss.item(), "valueLoss": value_loss.item(),
                          "policyTargets": count.item(), "lessons": sum(row[-1] > 0 for row in rows),
                          "freshPolicyTargets": fresh_count}), flush=True)
    after = learned_hash(model)
    if before == after:
        raise RuntimeError("Training did not update parameters")
    args.checkpoint.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.checkpoint.with_suffix(".tmp")
    torch.save({"model": model.state_dict(), "optimizer": optimizer.state_dict()}, temporary)
    temporary.replace(args.checkpoint)
    color_changes = (model.color_embedding.weight.detach() - colors_before).norm(dim=1).tolist()
    print(json.dumps({"before": before, "after": after, "colorChanges": dict(zip(("red", "blue"), color_changes)),
                      "sizeChange": (model.size_embedding[2].weight.detach() - sizes_before).norm().item(),
                      "checkpoint": str(args.checkpoint)}), flush=True)


if __name__ == "__main__":
    main()
