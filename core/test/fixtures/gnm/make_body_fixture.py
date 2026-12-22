"""Writes the GNM Body test fixture, as make_fixture.py does the head's: vertices of the real model that
several joints move, and what GNM's NumPy implementation gives for them.

  python3.12 make_body_fixture.py <GNM repo> <gnm_body.npz> <out dir>

The model: huggingface.co/google/gnm-v4, v4_0/gnm_body.npz (Apache-2.0).
"""
import sys
import numpy as np

sys.path.insert(0, sys.argv[1])
from gnm.shape import gnm_numpy  # noqa: E402

model = gnm_numpy.GNM.from_custom_file(sys.argv[2])
weights = np.asarray(model.deformation_rig.skinning_weights)  # (D, V)
keep = set()
for row in weights[::2]:  # the triangle each of half the skinning joints (helpers too) moves most
  triangle = max(np.asarray(model.triangles), key=lambda f: row[f].min()) if row.any() else []
  keep.update(int(v) for v in triangle)
model.prune_vertices(np.array(sorted(keep), np.int32))
data = model.to_numpy_data_dict()
data.update(data.pop('deformation_rig').to_flat_dict())
np.savez_compressed(f'{sys.argv[3]}/gnm_body_tiny.npz', **data)

rng = np.random.default_rng(2142)
normal = lambda *shape: rng.normal(size=shape).astype('f4')
identity = normal(model.identity_dim)
identity[:61] = normal(61) @ model.skeletal_pca_mapping
twisted = np.zeros((model.num_joints, 3), 'f4')
for joint, angle in (('left_hand', 2.4), ('right_foot', -1.2), ('left_arm', 1.5), ('right_leg', 1.0)):
  twisted[list(model.joint_names).index(joint), 2] = angle  # about the bone
cases = {
    'neutral': {},
    'identity': dict(identity=identity),
    'expression': dict(expression=normal(model.expression_dim)),
    'twisted': dict(rotations=twisted),
    'posed': dict(identity=identity, expression=normal(model.expression_dim),
                  rotations=normal(model.num_joints, 3) * 0.4, translation=np.array([0.1, -0.2, 0.3], 'f4')),
}
ref = {}
for name, params in cases.items():
  ref[f'{name}_vertices'] = np.asarray(model(**params), 'f4')
  ref.update({f'{name}_{key}': value for key, value in params.items()})
np.savez_compressed(f'{sys.argv[3]}/gnm_body_tiny_ref.npz', **ref)
print(len(keep), 'vertices')
