"""Label each ink pixel of a plan photo by role: wall, opening symbol, fixture, or text and dimensions.

The wall and opening steps see only line geometry, so a toilet tank's outline or a stair stringer can pass
as a wall, and a toilet bowl inside it as a window. This model looks at shapes in context instead. It is
trained on synthetic sheets whose role maps come from the generator (synthplan.py --roles), and runs on
the half-resolution ink image.

    python roleseg.py tiles OUT.npz SHEET_DIR...        cut training tiles
    python roleseg.py train TILES.npz VAL.npz OUT.npz   train, report per-role scores (INIT=MODEL.npz to
                                                        start from earlier weights, STEPS=N)
    python roleseg.py eval MODEL.npz VAL.npz            per-role scores
    python roleseg.py export MODEL.npz OUT.onnx         ONNX, for the app (model registry, decision 20)
    python roleseg.py predict MODEL.npz IMG OUT.png     colored role overlay
    python roleseg.py clean MODEL.npz IMG OUT.pgm ...   photo with fixture and text ink removed

Plain JAX (CPU or GPU, whichever jax finds), NCHW layout throughout so the ONNX export is one node per
operation with the weights as they are.
"""

import math
import os
import sys
import time

import cv2
import numpy as np

ROLES = ["none", "wall", "opening", "fixture", "text"]
SCALE = 0.5  # the model sees the photo at half size: lines stay one or two pixels wide
TILE = 192
WIDTHS = (12, 24, 48, 64)


def ink_image(gray):
    """Ink in [0, 1] from a photo: how much darker than the local paper each pixel is."""
    g = cv2.resize(gray, None, fx=SCALE, fy=SCALE, interpolation=cv2.INTER_AREA).astype(np.float32)
    paper = cv2.dilate(g, np.ones((15, 15), np.uint8))
    paper = cv2.GaussianBlur(paper, (0, 0), 5)
    return np.clip((paper - g) / np.maximum(paper, 1.0) * 3.0, 0.0, 1.0)


def role_image(roles):
    """Half-size role map: a pixel takes a role if enough of its block had it; rarer roles win ties."""
    out = np.zeros((round(roles.shape[0] * SCALE), round(roles.shape[1] * SCALE)), np.uint8)
    for r in (4, 1, 3, 2):  # text, wall, fixture, opening: later ones overwrite
        m = cv2.resize((roles == r).astype(np.float32), (out.shape[1], out.shape[0]), interpolation=cv2.INTER_AREA)
        out[m > 0.2] = r
    return out


def cut_tiles(dirs, per_sheet=120, seed=0):
    rng = np.random.default_rng(seed)
    xs, ys = [], []
    for d in dirs:
        for f in sorted(os.listdir(d)):
            if not f.endswith("_roles.png"):
                continue
            gray = cv2.imread(os.path.join(d, f.replace("_roles.png", ".jpg")), cv2.IMREAD_GRAYSCALE)
            ink = ink_image(gray)
            lab = role_image(cv2.imread(os.path.join(d, f), cv2.IMREAD_GRAYSCALE))
            # centre tiles on labelled ink, rare roles more often
            ys_, xs_ = np.nonzero(lab)
            w = np.array([0, 1.0, 6.0, 4.0, 0.7])[lab[ys_, xs_]]
            pick = rng.choice(len(ys_), size=per_sheet, p=w / w.sum())
            H, W = ink.shape
            for k in pick:
                y0 = int(np.clip(ys_[k] - TILE // 2 + rng.integers(-40, 41), 0, H - TILE))
                x0 = int(np.clip(xs_[k] - TILE // 2 + rng.integers(-40, 41), 0, W - TILE))
                xs.append(ink[y0:y0 + TILE, x0:x0 + TILE])
                ys.append(lab[y0:y0 + TILE, x0:x0 + TILE])
    return np.stack(xs).astype(np.float16), np.stack(ys)


# ---- model: a small U-Net, three downsamplings, two 3x3 convolutions per level ----

def init(key):
    import jax

    params = {}
    keys = iter(jax.random.split(key, 64))

    def conv(name, cin, cout, k=3):
        std = math.sqrt(2.0 / (cin * k * k))
        params[name + ".w"] = jax.random.normal(next(keys), (cout, cin, k, k)) * std
        params[name + ".b"] = jax.numpy.zeros((cout,))

    c = 1
    for i, w in enumerate(WIDTHS):
        conv(f"d{i}a", c, w)
        conv(f"d{i}b", w, w)
        c = w
    for i in reversed(range(len(WIDTHS) - 1)):
        w = WIDTHS[i]
        conv(f"u{i}a", c + w, w)
        conv(f"u{i}b", w, w)
        c = w
    conv("head", c, len(ROLES), 1)
    return params


def apply(params, x):
    """x: (N, 1, H, W) ink; returns (N, roles, H, W) logits. H and W must divide by 8."""
    import jax
    import jax.numpy as jnp

    def conv(name, h):
        w = params[name + ".w"]
        y = jax.lax.conv_general_dilated(h, w, (1, 1), "SAME", dimension_numbers=("NCHW", "OIHW", "NCHW"))
        return y + params[name + ".b"][None, :, None, None]

    relu = jax.nn.relu
    skips = []
    h = x
    for i in range(len(WIDTHS)):
        h = relu(conv(f"d{i}b", relu(conv(f"d{i}a", h))))
        if i < len(WIDTHS) - 1:
            skips.append(h)
            h = jax.lax.reduce_window(h, -jnp.inf, jax.lax.max, (1, 1, 2, 2), (1, 1, 2, 2), "VALID")
    for i in reversed(range(len(WIDTHS) - 1)):
        h = jnp.repeat(jnp.repeat(h, 2, axis=2), 2, axis=3)
        h = jnp.concatenate([h, skips[i]], axis=1)
        h = relu(conv(f"u{i}b", relu(conv(f"u{i}a", h))))
    return conv("head", h)


def loss_fn(params, x, y, mask):
    import jax
    import jax.numpy as jnp

    logits = apply(params, x)
    logp = jax.nn.log_softmax(logits, axis=1)
    nll = -jnp.take_along_axis(logp, y[:, None], axis=1)[:, 0]
    return (nll * mask).sum() / jnp.maximum(mask.sum(), 1.0)


def weights_for(y, rng):
    """Loss on every labelled pixel, rare roles weighted up, and a sample of the paper."""
    w = np.array([0.0, 1.0, 4.0, 3.0, 1.0], np.float32)[y]
    w[(y == 0) & (rng.random(y.shape) < 0.03)] = 1.0
    return w


def train(tiles, val, out, steps=3000, batch=8, lr=2e-3, seed=0):
    import jax
    import jax.numpy as jnp
    import optax

    d = np.load(tiles)
    X, Y = d["x"], d["y"]
    rng = np.random.default_rng(seed)
    params = load(os.environ["INIT"]) if os.environ.get("INIT") else init(jax.random.PRNGKey(seed))
    sched = optax.cosine_decay_schedule(lr, steps)
    opt = optax.adam(sched)
    state = opt.init(params)

    @jax.jit
    def step(params, state, x, y, m):
        l, g = jax.value_and_grad(loss_fn)(params, x, y, m)
        upd, state = opt.update(g, state, params)
        return optax.apply_updates(params, upd), state, l

    t0 = time.time()
    run = 0.0
    for i in range(steps):
        idx = rng.integers(0, len(X), batch)
        x = X[idx].astype(np.float32)
        y = Y[idx]
        k = rng.integers(0, 4)  # rotations and flips: plans have no up
        x, y = np.rot90(x, k, axes=(1, 2)), np.rot90(y, k, axes=(1, 2))
        if rng.random() < 0.5:
            x, y = x[:, :, ::-1], y[:, :, ::-1]
        x = x * rng.uniform(0.6, 1.4) + rng.normal(0, 0.03, x.shape)  # fainter, darker, noisier ink
        m = weights_for(y, rng)
        params, state, l = step(params, state, jnp.asarray(x[:, None], jnp.float32), jnp.asarray(y.astype(np.int32)), jnp.asarray(m))
        run = 0.98 * run + 0.02 * float(l) if i else float(l)
        if i % 200 == 0 or i == steps - 1:
            print(f"step {i} loss {run:.3f} {time.time() - t0:.0f}s", flush=True)
            # a checkpoint of the weights so far, so a stopped run still leaves a usable model
            np.savez(out, **{k: np.asarray(v) for k, v in params.items()})
    np.savez(out, **{k: np.asarray(v) for k, v in params.items()})
    print(evaluate(out, val))


def load(path):
    import jax.numpy as jnp

    d = np.load(path)
    return {k: jnp.asarray(d[k]) for k in d.files}


def predict_ink(params, ink):
    import jax

    H, W = ink.shape
    ph, pw = (-H) % 8, (-W) % 8
    x = np.pad(ink, ((0, ph), (0, pw)))[None, None].astype(np.float32)
    f = jax.jit(apply)
    return np.asarray(f(params, x))[0, :, :H, :W]


def evaluate(model, val):
    """Per-role IoU and recall over ink pixels of the validation tiles."""
    params = load(model)
    d = np.load(val)
    X, Y = d["x"], d["y"]
    conf = np.zeros((5, 5), np.int64)
    import jax

    f = jax.jit(apply)
    for i in range(0, len(X), 16):
        logits = np.asarray(f(params, X[i:i + 16, None].astype(np.float32)))
        p = logits.argmax(1)
        y = Y[i:i + 16]
        m = y > 0
        np.add.at(conf, (y[m], p[m]), 1)
    out = {}
    for r in range(1, 5):
        tp = conf[r, r]
        out[ROLES[r]] = {"recall": round(tp / max(1, conf[r].sum()), 3),
                         "iou": round(tp / max(1, conf[r].sum() + conf[1:, r].sum() - tp), 3)}
    out["confusion_rows_true_cols_pred"] = conf[1:, :].tolist()
    return out


def export(model, out):
    """Write the U-Net as ONNX by hand: Conv, Relu, MaxPool, Resize, Concat, one node per operation."""
    import onnx
    from onnx import TensorProto, helper, numpy_helper

    p = {k: np.asarray(v, np.float32) for k, v in np.load(model).items()}
    nodes, inits = [], []
    for k, v in p.items():
        inits.append(numpy_helper.from_array(v, k))
    inits.append(numpy_helper.from_array(np.array([1, 1, 2, 2], np.float32), "up.scales"))
    n = 0

    def node(op, ins, **kw):
        nonlocal n
        n += 1
        o = f"t{n}"
        nodes.append(helper.make_node(op, ins, [o], **kw))
        return o

    def conv(name, h, k=3):
        return node("Conv", [h, name + ".w", name + ".b"], kernel_shape=[k, k], pads=[k // 2] * 4)

    h = "ink"
    skips = []
    for i in range(len(WIDTHS)):
        h = node("Relu", [conv(f"d{i}b", node("Relu", [conv(f"d{i}a", h)]))])
        if i < len(WIDTHS) - 1:
            skips.append(h)
            h = node("MaxPool", [h], kernel_shape=[2, 2], strides=[2, 2])
    for i in reversed(range(len(WIDTHS) - 1)):
        h = node("Resize", [h, "", "up.scales"], mode="nearest")
        h = node("Concat", [h, skips[i]], axis=1)
        h = node("Relu", [conv(f"u{i}b", node("Relu", [conv(f"u{i}a", h)]))])
    logits = conv("head", h, 1)
    nodes.append(helper.make_node("Identity", [logits], ["roles"]))
    g = helper.make_graph(
        nodes, "roleseg",
        [helper.make_tensor_value_info("ink", TensorProto.FLOAT, [1, 1, "H", "W"])],
        [helper.make_tensor_value_info("roles", TensorProto.FLOAT, [1, len(ROLES), "H", "W"])],
        inits,
    )
    # IR 8 is the oldest that carries opset 17; a newer onnx package would write a version ONNX Runtime Web
    # cannot read yet
    m = helper.make_model(g, opset_imports=[helper.make_opsetid("", 17)], producer_name="fort roleseg", ir_version=8)
    onnx.checker.check_model(m)
    onnx.save(m, out)


COLORS = np.array([[0, 0, 0], [80, 80, 80], [0, 0, 255], [0, 170, 0], [255, 120, 0]], np.uint8)


def clean(model, img, out, drop=(3, 4)):
    """Write a grayscale copy of the photo with ink the model calls fixture or text painted over as paper,
    for the wall step to read. Pixels are judged at half size and the mask grown by a pixel at full size."""
    gray = cv2.imread(img, cv2.IMREAD_GRAYSCALE)
    ink = ink_image(gray)
    p = predict_ink(load(model), ink).argmax(0)
    m = np.isin(p, drop) & (ink > 0.1)
    m = cv2.resize(m.astype(np.uint8), (gray.shape[1], gray.shape[0]), interpolation=cv2.INTER_NEAREST)
    m = cv2.dilate(m, np.ones((3, 3), np.uint8)) > 0
    paper = cv2.dilate(gray, np.ones((15, 15), np.uint8))
    outimg = gray.copy()
    outimg[m] = paper[m]
    cv2.imwrite(out, outimg)


def predict(model, img, out):
    gray = cv2.imread(img, cv2.IMREAD_GRAYSCALE)
    ink = ink_image(gray)
    logits = predict_ink(load(model), ink)
    p = logits.argmax(0)
    vis = np.full(ink.shape + (3,), 255, np.uint8)
    on = ink > 0.25
    vis[on] = COLORS[p[on]]
    cv2.imwrite(out, vis)


if __name__ == "__main__":
    cmd, args = sys.argv[1], sys.argv[2:]
    if cmd == "tiles":
        x, y = cut_tiles(args[1:])
        np.savez_compressed(args[0], x=x, y=y)
        print(x.shape, np.bincount(y.ravel(), minlength=5))
    elif cmd == "train":
        train(args[0], args[1], args[2], steps=int(os.environ.get("STEPS", 3000)))
    elif cmd == "eval":
        print(evaluate(args[0], args[1]))
    elif cmd == "export":
        export(args[0], args[1])
    elif cmd == "predict":
        predict(args[0], args[1], args[2])
    elif cmd == "clean":
        for i in range(1, len(args) - 1, 2):
            clean(args[0], args[i], args[i + 1])
