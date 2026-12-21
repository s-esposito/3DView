# GNM expression decoder

`expression_decoder_model.npz` is GNM's semantic expression sampler (a conditional VAE's decoder: a
64-number latent plus 20 expression classes in, the 383 expression coefficients of GNM Head out),
copied unchanged from [google/GNM](https://github.com/google/GNM)
`gnm/shape/data/semantic_sampler/expression_decoder_model.npz` at commit
`3d1b7758a734cf21a2fc654d8238fce5df9e8f68` (2026-12-21). Copyright Google LLC, Apache License 2.0
(the same as GNM's code and model weights).

`src/webview/gnm/decoder.ts` evaluates it, as GNM's `semantic_sampler._MlpDecoder.predict` does.
