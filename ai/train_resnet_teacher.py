"""Fit the Dots ResNet to teacher moves and outcomes from completed games."""

import argparse
from collections import deque
from hashlib import sha256
import json
import math
from pathlib import Path
import random

import torch
from torch.nn import functional as F

from export_resnet import create_model, load_weights

def load_replay(path, capacity, score_targets=False):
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
                if score_targets and game.get("source") == "selfplay":
                    value = (0.8 * result + 0.2 * math.tanh(margin / size)) * (1 if red_turn else -1)
                    search_value = row.get("searchValue")
                    if search_value is not None and not correction:
                        assert math.isfinite(search_value) and -1 <= search_value <= 1
                        value = 0.85 * value + 0.15 * search_value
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
    parser.add_argument("--anchor", type=Path, help="Stable calibrated teacher for conservative self-play updates")
    parser.add_argument("--learning-rate", type=float)
    parser.add_argument("--reset-optimizer", action="store_true")
    args = parser.parse_args()
    if min(args.steps, args.batch, args.capacity, args.threads) < 1:
        parser.error("steps, batch, capacity and threads must be positive")
    torch.set_num_threads(args.threads)
    rng = random.Random(args.seed)
    replay, games, latest_count, selfplay = load_replay(args.replay, args.capacity, score_targets=bool(args.anchor))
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
    model = create_model()
    model.train(not bool(args.anchor))
    optimizer_state = load_weights(model, args.init) if args.init else None
    anchor = None
    if args.anchor:
        anchor = create_model().eval()
        load_weights(anchor, args.anchor)
    before = learned_hash(model)
    colors_before = model.color_embedding.weight.detach().clone()
    sizes_before = model.size_embedding[2].weight.detach().clone()
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.learning_rate or 1e-4)
    if optimizer_state is not None and not args.reset_optimizer:
        optimizer.load_state_dict(optimizer_state)
        print(json.dumps({"optimizerResumed": True}), flush=True)
    del optimizer_state
    if args.learning_rate is not None:
        if not math.isfinite(args.learning_rate) or args.learning_rate <= 0:
            parser.error("learning rate must be finite and positive")
        for group in optimizer.param_groups:
            group["lr"] = args.learning_rate
    size_schedule = [size for size in (20, 15, 20, 10, 20, 15, 20, 10) if size in buckets] if anchor is not None else sizes
    if not size_schedule:
        size_schedule = sizes
    for step in range(1, args.steps + 1):
        size = args.first_size if step == 1 and args.first_size else (
            size_schedule[(size_offset + step - 2) % len(size_schedule)] if selfplay else rng.choice(sizes))
        batch_size = min(args.batch, 2) if size == 50 else args.batch
        rows = sample_phases(phases[size], batch_size, rng) if selfplay else rng.choices(buckets[size], k=batch_size)
        if selfplay and decisive_phases[size]:
            count = batch_size // 2
            rows[:count] = sample_phases(decisive_phases[size], count, rng)
            rng.shuffle(rows)
        fresh_count = min(batch_size // 2 if selfplay else 2, batch_size) if size == latest_size and fresh else 0
        if anchor is not None:
            fresh_count = min(fresh_count, max(1, batch_size // 4))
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
        if anchor is not None:
            confidence = boards.new_tensor([1.5 if row[-1] > 0 else min(1.0, math.sqrt(sum(v for _, v in row[2]) / 64))
                                            if isinstance(row[2], list) else float(row[2] is not None) for row in rows])
            policy_loss = (-(targets * log_prob).sum(dim=1) * confidence).sum() / confidence.sum().clamp_min(1)
        else:
            policy_loss = -(targets * log_prob).sum() / count.clamp_min(1)
        value_loss = F.mse_loss(value.squeeze(1), values)
        loss = policy_loss + value_loss
        if anchor is not None:
            with torch.no_grad():
                anchor_policy, anchor_value = anchor(boards, colors, board_sizes)
                anchor_logits = anchor_policy.flatten(1).masked_fill(occupied, float("-inf")) / 2
                anchor_prob = F.softmax(anchor_logits, dim=1)
                anchor_log = F.log_softmax(anchor_logits, dim=1).masked_fill(occupied, 0)
            student_log = F.log_softmax(logits / 2, dim=1).masked_fill(occupied, 0)
            policy_kl = (anchor_prob * (anchor_log - student_log)).sum(dim=1).mean() * 4
            value_anchor = F.mse_loss(value, anchor_value)
            loss = policy_loss + 0.5 * value_loss + 0.35 * policy_kl + 0.2 * value_anchor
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
