"""The language-model learners: LoRA fine-tuning and frozen embeddings.

Both start from a small pretrained causal language model (SmolLM2-135M-Instruct
in the experiment) read from a local folder in Hugging Face layout; nothing is
downloaded here. Fine-tuning adds a two-output classification head (fix,
change: one model answers both questions) and trains it together with LoRA
adapters on every attention and MLP projection, on the text of
samples.to_text. CPU only is fine: the experiment ran on four cores.

torch, transformers and peft are optional dependencies
(backend/requirements-ml.txt); importing this module without them fails with
a clear message.
"""
from __future__ import annotations

import math
import random
import time

try:
    import torch
    from peft import LoraConfig, PeftModel, get_peft_model
    from transformers import AutoModel, AutoModelForSequenceClassification, AutoTokenizer
except ImportError as error:  # pragma: no cover - exercised only without the optional deps
    raise ImportError(
        'failure_prediction.lm needs the optional ML dependencies: '
        'python -m pip install -r backend/requirements-ml.txt'
    ) from error

TARGETS = ('fix', 'change')
LORA_TARGETS = ['q_proj', 'k_proj', 'v_proj', 'o_proj', 'gate_proj', 'up_proj', 'down_proj']


def _tokenizer(base: str):
    tokenizer = AutoTokenizer.from_pretrained(base)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    tokenizer.padding_side = 'right'
    return tokenizer


def _batches(order, size):
    for start in range(0, len(order), size):
        yield order[start:start + size]


def fine_tune(
    base: str,
    texts: list[str],
    labels: list[list[float]],
    *,
    epochs: float = 1.0,
    batch_size: int = 16,
    micro_batch: int = 4,
    lr: float = 3e-4,
    rank: int = 16,
    max_length: int = 256,
    seed: int = 7,
    threads: int | None = None,
    log=print,
    log_every: int = 25,
):
    """Fine-tunes LoRA adapters + a 2-logit head. labels[i] = [fix, change] in {0, 1}.

    Returns (model, tokenizer, stats). Deterministic for a given seed and
    thread count (torch CPU kernels).
    """
    if threads:
        torch.set_num_threads(threads)
    torch.manual_seed(seed)
    random.seed(seed)
    tokenizer = _tokenizer(base)
    model = AutoModelForSequenceClassification.from_pretrained(base, num_labels=len(TARGETS), dtype=torch.float32)
    model.config.pad_token_id = tokenizer.pad_token_id
    model.config.problem_type = 'multi_label_classification'
    config = LoraConfig(r=rank, lora_alpha=2 * rank, lora_dropout=0.05, target_modules=LORA_TARGETS,
                        modules_to_save=['score'], task_type='SEQ_CLS')
    model = get_peft_model(model, config)
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    total = sum(p.numel() for p in model.parameters())
    encoded = tokenizer(texts, truncation=True, max_length=max_length)
    ids = encoded['input_ids']
    y = torch.tensor(labels, dtype=torch.float32)
    # Positive weight per target: the classes are imbalanced (fix base rate ~0.17).
    pos = y.mean(dim=0).clamp(min=1e-3)
    pos_weight = ((1 - pos) / pos).sqrt()
    loss_fn = torch.nn.BCEWithLogitsLoss(pos_weight=pos_weight)
    steps_per_epoch = math.ceil(len(texts) / batch_size)
    total_steps = max(1, int(steps_per_epoch * epochs))
    optimizer = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=lr, weight_decay=0.0)
    warmup = max(1, total_steps // 20)
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimizer, lambda step: min(1.0, (step + 1) / warmup) * max(0.0, (total_steps - step) / max(1, total_steps - warmup)))
    model.train()
    step = 0
    started = time.time()
    running = 0.0
    order = list(range(len(texts)))
    while step < total_steps:
        random.shuffle(order)
        for batch in _batches(order, batch_size):
            if step >= total_steps:
                break
            # Gradient accumulation over micro-batches: a 16 x 256-token batch needs ~14 GB of activations on CPU.
            loss_value = 0.0
            for micro in _batches(batch, micro_batch):
                padded = tokenizer.pad({'input_ids': [ids[i] for i in micro]}, return_tensors='pt')
                logits = model(input_ids=padded['input_ids'], attention_mask=padded['attention_mask']).logits
                loss = loss_fn(logits, y[micro]) * (len(micro) / len(batch))
                loss.backward()
                loss_value += loss.item()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            scheduler.step()
            optimizer.zero_grad()
            step += 1
            running = 0.98 * running + 0.02 * loss_value if step > 1 else loss_value
            if step % log_every == 0 or step == total_steps:
                elapsed = time.time() - started
                log(f'[lm] step {step}/{total_steps} loss {running:.4f} {elapsed / step:.2f}s/step eta {(total_steps - step) * elapsed / step / 60:.1f} min')
    stats = {'trainable_params': trainable, 'total_params': total, 'steps': total_steps, 'train_seconds': time.time() - started,
             'examples': len(texts), 'epochs': epochs, 'batch_size': batch_size, 'lr': lr, 'rank': rank, 'max_length': max_length,
             'pos_weight': pos_weight.tolist(), 'final_loss': running, 'seed': seed}
    model.eval()
    return model, tokenizer, stats


@torch.no_grad()
def predict(model, tokenizer, texts: list[str], *, batch_size: int = 32, max_length: int = 256) -> list[list[float]]:
    """Logits [fix, change] per text. Batches are length-sorted so padding stays small."""
    model.eval()
    encoded = tokenizer(texts, truncation=True, max_length=max_length)['input_ids']
    order = sorted(range(len(texts)), key=lambda i: len(encoded[i]))
    out: list[list[float]] = [[0.0, 0.0]] * len(texts)
    for batch in _batches(order, batch_size):
        padded = tokenizer.pad({'input_ids': [encoded[i] for i in batch]}, return_tensors='pt')
        logits = model(input_ids=padded['input_ids'], attention_mask=padded['attention_mask']).logits
        for row, i in enumerate(batch):
            out[i] = logits[row].tolist()
    return out


@torch.no_grad()
def embed(base: str, texts: list[str], *, batch_size: int = 32, max_length: int = 256, threads: int | None = None) -> list[list[float]]:
    """Mean-pooled last hidden states of the frozen base model (the 'embeddings + linear model' control)."""
    if threads:
        torch.set_num_threads(threads)
    tokenizer = _tokenizer(base)
    model = AutoModel.from_pretrained(base, dtype=torch.float32)
    model.eval()
    encoded = tokenizer(texts, truncation=True, max_length=max_length)['input_ids']
    order = sorted(range(len(texts)), key=lambda i: len(encoded[i]))
    out: list[list[float]] = [None] * len(texts)  # type: ignore[list-item]
    for batch in _batches(order, batch_size):
        padded = tokenizer.pad({'input_ids': [encoded[i] for i in batch]}, return_tensors='pt')
        hidden = model(input_ids=padded['input_ids'], attention_mask=padded['attention_mask']).last_hidden_state
        mask = padded['attention_mask'].unsqueeze(-1).float()
        pooled = (hidden * mask).sum(dim=1) / mask.sum(dim=1).clamp(min=1)
        for row, i in enumerate(batch):
            out[i] = pooled[row].tolist()
    return out


def save_adapter(model, tokenizer, folder: str) -> None:
    model.save_pretrained(folder)
    tokenizer.save_pretrained(folder)


def load_adapter(base: str, folder: str):
    tokenizer = _tokenizer(base)
    model = AutoModelForSequenceClassification.from_pretrained(base, num_labels=len(TARGETS), dtype=torch.float32)
    model.config.pad_token_id = tokenizer.pad_token_id
    model = PeftModel.from_pretrained(model, folder)
    model.eval()
    return model, tokenizer


# ---------------------------------------------------------------- hybrid: LoRA text encoder + the 20 features


class HybridClassifier(torch.nn.Module):
    """LoRA-adapted base model, mean-pooled, concatenated with the standardised
    process features, then one linear layer to the two logits. It asks whether
    the language model adds anything once the features are given to it directly
    rather than as numbers written in the text."""

    def __init__(self, encoder, hidden: int, features: int):
        super().__init__()
        self.encoder = encoder
        self.norm = torch.nn.LayerNorm(hidden)
        self.head = torch.nn.Linear(hidden + features, len(TARGETS))

    def forward(self, input_ids, attention_mask, features):
        hidden = self.encoder(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state
        mask = attention_mask.unsqueeze(-1).float()
        pooled = (hidden * mask).sum(dim=1) / mask.sum(dim=1).clamp(min=1)
        return self.head(torch.cat([self.norm(pooled), features], dim=1))


def _hybrid(base: str, features: int, rank: int):
    encoder = AutoModel.from_pretrained(base, dtype=torch.float32)
    config = LoraConfig(r=rank, lora_alpha=2 * rank, lora_dropout=0.05, target_modules=LORA_TARGETS)
    encoder = get_peft_model(encoder, config)
    return HybridClassifier(encoder, encoder.config.hidden_size, features)


def fine_tune_hybrid(
    base: str,
    texts: list[str],
    features: list[list[float]],
    labels: list[list[float]],
    *,
    epochs: float = 1.0,
    batch_size: int = 16,
    micro_batch: int = 4,
    lr: float = 3e-4,
    head_lr: float = 3e-3,
    rank: int = 16,
    max_length: int = 256,
    seed: int = 7,
    threads: int | None = None,
    log=print,
    log_every: int = 25,
):
    """Like fine_tune, for HybridClassifier. `features` must already be standardised."""
    if threads:
        torch.set_num_threads(threads)
    torch.manual_seed(seed)
    random.seed(seed)
    tokenizer = _tokenizer(base)
    model = _hybrid(base, len(features[0]), rank)
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    total = sum(p.numel() for p in model.parameters())
    ids = tokenizer(texts, truncation=True, max_length=max_length)['input_ids']
    x = torch.tensor(features, dtype=torch.float32)
    y = torch.tensor(labels, dtype=torch.float32)
    pos = y.mean(dim=0).clamp(min=1e-3)
    pos_weight = ((1 - pos) / pos).sqrt()
    loss_fn = torch.nn.BCEWithLogitsLoss(pos_weight=pos_weight)
    total_steps = max(1, int(math.ceil(len(texts) / batch_size) * epochs))
    head_params = list(model.norm.parameters()) + list(model.head.parameters())
    lora_params = [p for p in model.encoder.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW([{'params': lora_params, 'lr': lr}, {'params': head_params, 'lr': head_lr}], weight_decay=0.0)
    warmup = max(1, total_steps // 20)
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimizer, lambda step: min(1.0, (step + 1) / warmup) * max(0.0, (total_steps - step) / max(1, total_steps - warmup)))
    model.train()
    step, running, started = 0, 0.0, time.time()
    order = list(range(len(texts)))
    while step < total_steps:
        random.shuffle(order)
        for batch in _batches(order, batch_size):
            if step >= total_steps:
                break
            loss_value = 0.0
            for micro in _batches(batch, micro_batch):
                padded = tokenizer.pad({'input_ids': [ids[i] for i in micro]}, return_tensors='pt')
                logits = model(padded['input_ids'], padded['attention_mask'], x[micro])
                loss = loss_fn(logits, y[micro]) * (len(micro) / len(batch))
                loss.backward()
                loss_value += loss.item()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            scheduler.step()
            optimizer.zero_grad()
            step += 1
            running = 0.98 * running + 0.02 * loss_value if step > 1 else loss_value
            if step % log_every == 0 or step == total_steps:
                elapsed = time.time() - started
                log(f'[hybrid] step {step}/{total_steps} loss {running:.4f} {elapsed / step:.2f}s/step eta {(total_steps - step) * elapsed / step / 60:.1f} min')
    stats = {'trainable_params': trainable, 'total_params': total, 'steps': total_steps, 'train_seconds': time.time() - started,
             'examples': len(texts), 'epochs': epochs, 'batch_size': batch_size, 'lr': lr, 'head_lr': head_lr, 'rank': rank,
             'max_length': max_length, 'pos_weight': pos_weight.tolist(), 'final_loss': running, 'seed': seed, 'pooling': 'mean'}
    model.eval()
    return model, tokenizer, stats


@torch.no_grad()
def predict_hybrid(model, tokenizer, texts: list[str], features: list[list[float]], *, batch_size: int = 32, max_length: int = 256) -> list[list[float]]:
    model.eval()
    encoded = tokenizer(texts, truncation=True, max_length=max_length)['input_ids']
    x = torch.tensor(features, dtype=torch.float32)
    order = sorted(range(len(texts)), key=lambda i: len(encoded[i]))
    out: list[list[float]] = [[0.0, 0.0]] * len(texts)
    for batch in _batches(order, batch_size):
        padded = tokenizer.pad({'input_ids': [encoded[i] for i in batch]}, return_tensors='pt')
        logits = model(padded['input_ids'], padded['attention_mask'], x[batch])
        for row, i in enumerate(batch):
            out[i] = logits[row].tolist()
    return out


def save_hybrid(model, folder: str) -> None:
    model.encoder.save_pretrained(folder)
    torch.save({'norm': model.norm.state_dict(), 'head': model.head.state_dict()}, f'{folder}/hybrid_head.pt')


def load_hybrid(base: str, folder: str, features: int):
    tokenizer = _tokenizer(base)
    encoder = PeftModel.from_pretrained(AutoModel.from_pretrained(base, dtype=torch.float32), folder)
    model = HybridClassifier(encoder, encoder.config.hidden_size, features)
    state = torch.load(f'{folder}/hybrid_head.pt', weights_only=True)
    model.norm.load_state_dict(state['norm'])
    model.head.load_state_dict(state['head'])
    model.eval()
    return model, tokenizer
