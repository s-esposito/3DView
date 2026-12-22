"""Writes the gallery's GNM Body performance: an eight-second loop (a wave, a shrug, a surprise, a wink) as
GNM's own parameters per frame, ours, so free of any motion library's licence.

  python3.12 make-body-performance.py <GNM repo> <gnm_body.npz> <out.npz>

Needs the GNM repo's Python dependencies (core/test/fixtures/gnm/make_fixture.py lists them).
"""
import sys
import numpy as np

sys.path.insert(0, sys.argv[1])
from gnm.shape import gnm_numpy, semantic_sampler  # noqa: E402

FPS, SECONDS = 24, 8
T = FPS * SECONDS
model = gnm_numpy.GNM.from_custom_file(sys.argv[2])
names = list(model.joint_names)
frames = np.asarray(model.bone_aligned_template_joint_orientations)
decoder = semantic_sampler._MlpDecoder(
    f'{sys.argv[1]}/gnm/shape/data/semantic_sampler/expression_decoder_model.npz')
# messages.ts HEAD_EXPRESSIONS: the decoder's classes, in its order.
EXPRESSIONS = ['surprise', 'disgust', 'suck', 'compress_face', 'stretch_face', 'happy', 'squint', 'platysma', 'blow',
               'funneler', 'smile_wide', 'corners_down', 'pucker', 'wink_left', 'wink_right', 'mouth_left',
               'mouth_right', 'lips_roll_in', 'snarl', 'tongue_center']

# What the performance moves, each at rest unless a key says otherwise: (seconds, value) keys, eased
# between, the first and last the same so that it loops. Degrees; right side `r_`, left `l_`.
REST = dict(raise_=-34, forward=6, twist=0, elbow=14, palm=0, curl=70, shoulder=0)
TRACKS = {
    # A wave: the right arm out and rolled, its bent forearm up, swung by WAVE below.
    'r_raise_': [(0.7, -34), (1.4, 42), (3.0, 42), (3.7, -34), (4.0, -34), (4.5, -26), (5.2, -26), (5.7, -30), (6.0, 0), (6.7, 0), (7.4, -34)],
    'r_twist': [(0.7, 0), (1.4, 88), (3.0, 88), (3.7, 0)],
    'r_elbow': [(0.7, 14), (1.4, 95), (3.0, 95), (3.7, 14), (4.0, 14), (4.5, 88), (5.2, 88), (5.7, 60), (6.0, 125), (6.7, 125), (7.4, 14)],
    'r_curl': [(0.7, 70), (1.3, 5), (3.1, 5), (3.8, 70), (4.0, 70), (4.5, 20), (6.8, 20), (7.4, 70)],
    # The shrug takes both arms, and the surprise after it.
    'l_raise_': [(4.0, -34), (4.5, -26), (5.2, -26), (5.7, -30), (6.0, 0), (6.7, 0), (7.4, -34)],
    'l_elbow': [(4.0, 14), (4.5, 88), (5.2, 88), (5.7, 60), (6.0, 125), (6.7, 125), (7.4, 14)],
    'l_curl': [(4.0, 70), (4.5, 20), (6.8, 20), (7.4, 70)],
    'palm': [(4.0, 0), (4.5, 75), (5.2, 75), (5.8, 0)],
    'open': [(4.0, 0), (4.5, 35), (5.2, 35), (5.8, 0)],
    'shoulder': [(4.0, 0), (4.5, 14), (5.2, 14), (5.7, 0), (6.0, 7), (6.7, 7), (7.3, 0)],
    # The head, in the model's axes: nod down, turn and tilt toward its left / right shoulder.
    'nod': [(0.4, 0), (0.9, 4), (1.5, -4), (3.0, -4), (4.0, 0), (4.6, 5), (5.3, 5), (6.0, -7), (6.7, -6), (7.3, 3), (7.8, 0)],
    'turn': [(0.0, 0), (0.6, 14), (1.4, -10), (3.0, -10), (3.8, 0), (4.6, 8), (5.3, 8), (6.0, 0), (7.0, -8), (7.8, 0)],
    'tilt': [(1.0, 0), (1.6, 8), (3.0, 8), (3.8, 0), (4.5, -11), (5.3, -11), (6.0, 0), (6.9, 0), (7.2, 7), (7.8, 0)],
    # The torso and the weight: the hips' shift (m, toward its left) and drop, the feet staying put.
    'bend': [(4.0, 0), (4.6, 5), (5.3, 5), (6.0, -6), (6.7, -5), (7.4, 0)],
    'side': [(0.0, 0), (1.3, 0.035), (3.0, 0.035), (4.2, -0.02), (5.3, -0.02), (6.2, 0), (8.0, 0)],
    'knees': [(0.8, 4), (1.4, 8), (3.0, 8), (3.8, 4), (4.5, 12), (5.3, 12), (5.75, 24), (6.05, 3), (6.7, 6), (7.4, 4)],
    # The face.
    'smile_wide': [(0.8, 0.12), (1.5, 0.85), (3.0, 0.85), (3.8, 0.1), (4.2, 0), (6.8, 0), (7.1, 0.5), (7.5, 0.4), (8.0, 0.12)],
    'happy': [(1.0, 0), (1.6, 0.15), (3.0, 0.15), (3.6, 0)],
    'corners_down': [(4.0, 0), (4.5, 0.85), (5.2, 0.85), (5.6, 0)],
    'surprise': [(5.7, 0), (5.95, 1), (6.6, 1), (6.95, 0)],
    'wink_left': [(7.0, 0), (7.15, 0.6), (7.35, 0.6), (7.55, 0)],
}


def track(name, rest=0.0):
  """Its value at every frame: eased (cosine) between keys, held outside them."""
  keys = TRACKS.get(name)
  if not keys:
    return np.full(T, float(rest))
  at, value = np.array(keys).T
  t = np.arange(T) / FPS
  k = np.clip(np.searchsorted(at, t, side='right') - 1, 0, len(at) - 2)
  f = np.clip((t - at[k]) / (at[k + 1] - at[k]), 0, 1)
  return value[k] + (value[k + 1] - value[k]) * (0.5 - 0.5 * np.cos(np.pi * f))


def rotation(v):
  angle = np.linalg.norm(v)
  if angle < 1e-9:
    return np.eye(3)
  x, y, z = v / angle
  K = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
  return np.eye(3) + np.sin(angle) * K + (1 - np.cos(angle)) * K @ K


def vector(R):
  angle = np.arccos(np.clip((np.trace(R) - 1) / 2, -1, 1))
  if angle < 1e-9:
    return np.zeros(3)
  return angle / (2 * np.sin(angle)) * np.array([R[2, 1] - R[1, 2], R[0, 2] - R[2, 0], R[1, 0] - R[0, 1]])


def turns(*axis_degrees):
  """Rotations about single axes, the last applied first, as one axis-angle vector."""
  R = np.eye(3)
  for axis, degrees in axis_degrees:
    R = R @ rotation(np.eye(3)[axis] * np.radians(degrees))
  return vector(R)


t = np.arange(T) / FPS
loop = lambda cycles, phase=0.0: np.sin(2 * np.pi * (cycles * t / SECONDS + phase))
breath = loop(2)
wave = np.where((t > 1.3) & (t < 3.1), np.sin(2 * np.pi * (t - 1.3) / 0.6), 0) * np.clip(np.minimum(t - 1.3, 3.1 - t) / 0.3, 0, 1)

rotations = np.zeros((T, len(names), 3))
own = lambda joint, i, v: rotations[i].__setitem__(names.index(joint), v)  # in its bone's frame
along = lambda joint, i, v: own(joint, i, frames[names.index(joint)].T @ v)  # along the model's axes
translation = np.zeros((T, 3))
side, knees = track('side'), track('knees', 4) + breath
joints = np.asarray(model.template_joint_positions)
leg = {s: [joints[names.index(f'{s}_{j}')] for j in ('leg', 'knee', 'foot')] for s in ('left', 'right')}
nod, turn, tilt, bend = (track(n) for n in ('nod', 'turn', 'tilt', 'bend'))
for i in range(T):
  for s in ('left', 'right'):
    p = s[0] + '_'
    k = {name: track(p + name, rest)[i] for name, rest in REST.items()}
    swing = 20 * wave[i] if s == 'right' else 0
    own(f'{s}_shoulder', i, turns((0, -track('shoulder')[i] - 1.5 * breath[i])))
    own(f'{s}_arm', i, turns((0, -k['raise_']), (1, k['forward']), (2, k['twist'] + track('open')[i])))
    own(f'{s}_elbow', i, turns((1, k['elbow'] + swing)))
    own(f'{s}_hand', i, turns((2, track('palm')[i]), (0, 0.5 * swing)))
    for n, finger in enumerate(('index', 'middle', 'ring', 'pinky')):
      for j in (1, 2, 3):
        own(f'{s}_hand_{finger}_{j}', i, turns((1, k['curl'] / 3 * (0.8 + 0.13 * n))))
    own(f'{s}_hand_thumb_2', i, turns((1, k['curl'] / 6)))
  for j in ('spine_1', 'spine_2', 'spine_3'):
    along(j, i, turns((0, bend[i] / 3 - 0.5 * breath[i]), (1, turn[i] / 12), (2, 100 * side[i] / 3)))
  along('neck', i, turns((1, turn[i] * 0.35), (0, nod[i] * 0.35), (2, -tilt[i] * 0.35)))
  along('head', i, turns((1, turn[i] * 0.55), (0, nod[i] * 0.65), (2, -tilt[i] * 0.65)))
  for eye in ('left_eye', 'right_eye'):  # they keep looking ahead, mostly
    along(eye, i, turns((1, -turn[i] * 0.6), (0, -nod[i] * 0.6)))
  # The legs: knees bent by `knees`, the hips lowered and shifted so that both ankles stay where they are.
  bent = np.radians(knees[i])
  down = 0.0
  for _ in range(20):  # the drop at which the straight legs' reach fits the bent ones'
    hip, knee, foot = leg['left']
    reach = np.linalg.norm((knee - hip) + rotation(np.array([bent, 0, 0])) @ (foot - knee))
    want = foot - hip - np.array([side[i], -down, 0])
    down += np.linalg.norm(want) - reach
  translation[i] = [side[i], -down, 0]
  for s in ('left', 'right'):
    hip, knee, foot = leg[s]
    chain = (knee - hip) + rotation(np.array([bent, 0, 0])) @ (foot - knee)
    want = foot - hip - translation[i]
    a, b = chain / np.linalg.norm(chain), want / np.linalg.norm(want)
    axis = np.cross(a, b)
    R = rotation(axis / max(np.linalg.norm(axis), 1e-12) * np.arctan2(np.linalg.norm(axis), a @ b))
    along(f'{s}_leg', i, vector(R))
    along(f'{s}_knee', i, np.array([bent, 0, 0]))
    along(f'{s}_foot', i, vector((R @ rotation(np.array([bent, 0, 0]))).T))

weights = np.stack([track(name) for name in EXPRESSIONS], 1)
total = weights.sum(1, keepdims=True)
latent = np.zeros((T, decoder.latent_dim), 'f4')
expression = decoder.predict([latent, (weights / np.maximum(total, 1e-6)).astype('f4')]) * np.minimum(total, 1)

clip = dict(expression=np.round(expression, 4).astype('f4'), rotations=np.round(rotations, 5).astype('f4'),
            translation=np.round(translation, 5).astype('f4'))
np.savez_compressed(sys.argv[3], **clip)
soles = np.argsort(np.asarray(model.template_vertex_positions)[:, 1])[:400]
v = np.stack([np.asarray(model(**{k: c[i] for k, c in clip.items()}))[soles] for i in range(0, T, 8)])
print(f'{T} frames; the soles move by at most {np.abs(v - v[0]).max() * 1000:.1f} mm, lowest point {v[..., 1].min() * 1000:.1f} mm')
