#!/usr/bin/env python3
"""A video of one person's face → a GNM Head animation that 3DView plays beside it, frame for frame.

GNM's own prediction tool (github.com/google/GNM, Apache-2.0) does the tracking; this keeps what it finds:

  <out>.npz    expression, rotations, translation per frame, and one identity: `setHead`'s `animation`
  <out>.json   the camera it was found with (focal length and principal point in pixels, world to camera), and the
               video's size and frame rate: what places the video behind the head

Set up (Python 3.12, about 3.5 GB of models on the first run):
  git clone https://github.com/google/GNM.git && pip install -e "GNM[predict-all]"
Run:
  python scripts/track-gnm-head.py --gpu face.mp4 face      (without --gpu, over a minute per frame)
"""
import argparse
import json

import mediapy
import numpy as np
from gnm.prediction import gnm_loader
from gnm.prediction.fitter import collection, first_order_fitter, forward, parameters, sample_data_loader
from gnm.prediction.fitter.losses import face_losses
from gnm.prediction.fitter.processors import box, gmr as gmr_processor, intrinsics, landmark_weights
from gnm.prediction.fitter.processors import landmarks as landmarks_processor, pipeline, pnp_initializer
from gnm.prediction.fitter.scenarios import collection_builder, presets, scenario
from gnm.prediction.models import catalog
from gnm.prediction.predictors import gmr, landmarks
from gnm.prediction.predictors.detectors import sliding_window_detector
from gnm.prediction.predictors.trackers import landmark_tracker
from gnm.shape import gnm_jax, gnm_numpy


def fit(path, max_frames=None, accelerator="cpu"):
    """The fitted parameters of the person in a video: GNM's examples/fit_gnm_to_video.py, without its rendering."""
    head = dict(version=gnm_numpy.GNMMajorVersion.V4, variant=gnm_numpy.GNMVariant.HEAD)
    sample = sample_data_loader.load_sample(path, max_frames=max_frames)
    landmark_model = landmarks.LandmarkModel.from_remote(**head, preset=catalog.LandmarkModelPreset.VIT_LARGE, accelerator=accelerator)
    gmr_model = gmr.GMRModel.from_remote(
        **head, preset=catalog.GMRModelPreset.VIT_LARGE, signature="inference_with_camera_to_image", accelerator=accelerator)
    model = gnm_loader.load_gnm_from_remote(gnm_numpy.GNM, **head)
    model_jax = gnm_jax.GNM.from_gnm(model)
    tracker = landmark_tracker.LandmarkTracker(
        model=landmark_model, detector=sliding_window_detector.SlidingWindowDetector(model=landmark_model))
    first, *rest = collection_builder.CollectionBuilder.from_scenario(
        scenario.Scenario.SINGLE_PERSON_VIDEO, gnm_np=model, image_processor=sample.image_processor).processors
    fitter = first_order_fitter.FirstOrderFitter(
        stages=presets.video_preset(), losses=face_losses.build_face_loss(gnm_np=model),
        forward_fn=lambda parameters, collection: forward.landmark_fitting_forward(
            gnm_jnp=model_jax, parameters=parameters, collection=collection))
    _, fitted = pipeline.ProcessorPipeline(processors=(
        first,
        box.DetectorTrackerBoxProcessor(tracker=tracker),
        landmarks_processor.DenseLandmarksProcessor(model=landmark_model, refinement_steps=1),
        *rest,
        landmark_weights.OutOfFrameWeightsProcessor(),
        intrinsics.IntrinsicsFromImageSizeProcessor(),
        gmr_processor.GMRProcessor(model=gmr_model, gnm_np=model),
        pnp_initializer.GNMPnPInitializer(gnm_np=model),
        fitter,
    )).process(collection.Collection(), parameters.FittingParameters())
    return fitted


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("video")
    parser.add_argument("out", help="where to write, without an extension")
    parser.add_argument("--max-frames", type=int)
    parser.add_argument("--gpu", action="store_true")
    args = parser.parse_args()
    fitted = fit(args.video, args.max_frames, "gpu" if args.gpu else "cpu")

    gnm, camera = fitted.gnm, fitted.camera
    per_frame = {name: np.asarray(getattr(gnm, name).value, np.float32)[0, :, 0] for name in ("expression", "rotations", "translation")}
    np.savez_compressed(f"{args.out}.npz", identity=np.asarray(gnm.identity.value, np.float32)[0, 0, 0], **per_frame)

    camera = {"imageSize": camera.image_size.value, "focalLength": camera.focal_length.value,
              "principalPoint": camera.principal_point.value, "worldToCamera": camera.world_to_camera_matrix}
    for name, value in camera.items():
        views = np.asarray(value, np.float64).reshape(-1, *((4, 4) if name == "worldToCamera" else (2,)))
        assert np.allclose(views, views[0]), f"{name} changes over the video: its plane would have to move with the camera"
        camera[name] = views[0].tolist()
    fps = mediapy.read_video(args.video).metadata.fps
    with open(f"{args.out}.json", "w") as file:
        json.dump({"fps": fps, "frames": len(per_frame["expression"]), **camera}, file, indent=1)
    print({name: value.shape for name, value in per_frame.items()}, f"→ {args.out}.npz, {args.out}.json")


if __name__ == "__main__":
    main()
