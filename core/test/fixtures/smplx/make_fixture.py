"""Writes a made-up model in SMPL-X's file layout (random numbers: nothing of the real, licensed model)
and what the published equations give for it, in float64.

  python3.12 make_fixture.py <out dir>
"""
import sys
import numpy as np

rng = np.random.default_rng(2142)
V, J = 8, 55
short = lambda a: np.round(a, 3)  # compresses
parents = np.array([-1] + [int(rng.integers(0, j)) for j in range(1, J)])
regressor = rng.random((J, V)) * (rng.random((J, V)) < 0.5) + np.eye(J, V)
weights = rng.random((V, J)) * (rng.random((V, J)) < 0.1)
weights[:, 3] += 0.1
model = dict(
    v_template=short(rng.normal(size=(V, 3)) * 0.5),
    shapedirs=short(rng.normal(size=(V, 3, 400)) * 0.01),
    posedirs=short(rng.normal(size=(V, 3, 9 * (J - 1))) * 0.01),
    J_regressor=regressor / regressor.sum(1, keepdims=True),
    weights=weights / weights.sum(1, keepdims=True),
    kintree_table=np.stack([parents.astype(np.uint32), np.arange(J, dtype=np.uint32)]),  # the root's: 2^32 - 1
    f=np.array([[0, 1, 2], [2, 3, 4], [5, 6, 7]], np.uint32),
    part2num=np.array({'a': 1}, dtype=object),
)
np.savez_compressed(f'{sys.argv[1]}/smplx_synthetic.npz', **model)


def rodrigues(r):
  angle = np.linalg.norm(r)
  if angle == 0:
    return np.eye(3)
  x, y, z = r / angle
  K = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
  return np.eye(3) + np.sin(angle) * K + (1 - np.cos(angle)) * K @ K


def evaluate(identity=np.zeros(300), expression=np.zeros(100), rotations=np.zeros((J, 3)), translation=np.zeros(3)):
  shaped = model['v_template'] + model['shapedirs'] @ np.concatenate([identity, expression])
  joints = model['J_regressor'] @ shaped
  R = np.array([rodrigues(r) for r in rotations])
  posed = shaped + model['posedirs'] @ (R[1:] - np.eye(3)).reshape(-1)
  G = []
  for j in range(J):
    local = np.eye(4)
    local[:3, :3] = R[j]
    local[:3, 3] = joints[j] - (joints[parents[j]] if j else 0)
    G.append(G[parents[j]] @ local if j else local)
  A = np.array(G)
  A[:, :3, 3] -= np.einsum('jab,jb->ja', A[:, :3, :3], joints)
  T = np.einsum('vj,jab->vab', model['weights'], A)
  return np.einsum('vab,vb->va', T[:, :3, :3], posed) + T[:, :3, 3] + translation


normal = lambda *shape: rng.normal(size=shape).astype('f4')
cases = {
    'neutral': {},
    'identity': dict(identity=normal(300)),
    'expression': dict(expression=normal(100)),
    'posed': dict(identity=normal(300), expression=normal(100), rotations=normal(J, 3) * np.float32(0.3),
                  translation=np.array([0.1, -0.2, 0.3], 'f4')),
}
ref = {}
for name, params in cases.items():
  ref[f'{name}_vertices'] = evaluate(**params).astype('f4')
  ref.update({f'{name}_{key}': value for key, value in params.items()})
np.savez_compressed(f'{sys.argv[1]}/smplx_synthetic_ref.npz', **ref)
