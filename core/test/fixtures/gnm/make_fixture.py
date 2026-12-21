"""Writes the GNM Head test fixture: a few faces of the real model, cut down by GNM's own
`prune_vertices`, with reference outputs of GNM's NumPy implementation.

  python3.12 make_fixture.py <GNM repo> <gnm_head.npz> <out dir>

GNM: https://github.com/google/GNM (Apache-2.0); the model: huggingface.co/google/gnm-v3,
v3_0/gnm_head.npz (Apache-2.0). Needs the repo's Python dependencies (numpy, etils, absl-py,
immutabledict, importlib_resources, opt-einsum, jaxtyping, typeguard==2.13.3).
"""
import sys
import numpy as np

sys.path.insert(0, sys.argv[1])
from gnm.shape import gnm_numpy, gnm_udim, semantic_sampler  # noqa: E402

model = gnm_numpy.GNM.from_custom_file(sys.argv[2])
out = sys.argv[3]
weights = np.asarray(model.skinning_weights)  # (J, V)
groups = {str(n): np.asarray(g) > 0.5 for n, g in zip(model.vertex_group_names, model.vertex_groups)}


def faces_in(group, faces, count, prefer_blend=False):
  """`count` faces whose vertices are all in `group`; blended ones (two joints) first if asked."""
  inside = [f for f in np.asarray(faces) if groups[group][f].all()]
  if prefer_blend:
    inside.sort(key=lambda f: weights[:, f].max(axis=0).max())  # least dominated by one joint first
  return inside[:count]


keep = set()
for f in faces_in('skin', model.quads, 6, prefer_blend=True) + faces_in('skin', model.quads, 4):
  keep.update(int(v) for v in f)
for group in ('left_eye', 'right_eye', 'teeth', 'tongue'):
  for f in faces_in(group, model.quads, 2) + faces_in(group, model.triangles, 2):
    keep.update(int(v) for v in f)
keep = np.array(sorted(keep), np.int32)
model.prune_vertices(keep)
data = model.to_numpy_data_dict()
np.savez_compressed(f'{out}/gnm_tiny.npz', **data)

rng = np.random.default_rng(2142)
cases = {
    'neutral': {},
    'identity': dict(identity=rng.normal(size=model.identity_dim).astype('f4')),
    'expression': dict(expression=(rng.normal(size=model.expression_dim) * 0.7).astype('f4')),
    'posed': dict(identity=rng.normal(size=model.identity_dim).astype('f4'),
                  expression=(rng.normal(size=model.expression_dim) * 0.7).astype('f4'),
                  rotations=(rng.normal(size=(model.num_joints, 3)) * 0.3).astype('f4'),
                  translation=np.array([0.01, -0.02, 0.03], 'f4')),
}
ref = {}
for name, params in cases.items():
  ref[f'{name}_vertices'] = np.asarray(model(**params), 'f4')
  for key, value in params.items():
    ref[f'{name}_{key}'] = value

decoder = semantic_sampler._MlpDecoder(
    f'{sys.argv[1]}/gnm/shape/data/semantic_sampler/expression_decoder_model.npz')
latent = rng.normal(size=(1, decoder.latent_dim)).astype('f4')
label = np.zeros((1, decoder.condition_dim), 'f4')
label[0, 5], label[0, 13] = 0.7, 0.3  # HAPPY, WINK_LEFT
ref['decoder_latent'], ref['decoder_label'] = latent[0], label[0]
ref['decoder_expression'] = decoder.predict([latent, label])[0].astype('f4')

# An animation clip as GNM's own call takes it, batched over 3 frames (float64, as np.savez of a
# NumPy fit would write it), and the vertices GNM gives for each frame.
clip = dict(expression=rng.normal(size=(3, model.expression_dim)) * 0.7,
            rotations=rng.normal(size=(3, model.num_joints, 3)) * 0.3,
            translation=rng.normal(size=(3, 3)) * 0.02)
np.savez_compressed(f'{out}/gnm_tiny_clip.npz', **clip)
ref['clip_vertices'] = np.asarray(model(**{k: v.astype('f4') for k, v in clip.items()}), 'f4')
ref['triangle_tiles'] = gnm_udim.triangle_tiles(model)  # the UDIM tile of each triangle
np.savez_compressed(f'{out}/gnm_tiny_ref.npz', **ref)
print(f'{len(keep)} vertices, {len(data["quads"])} quads, {len(data["triangles"])} triangles')
