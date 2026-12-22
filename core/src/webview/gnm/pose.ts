// A GNM Body's pose as the Inspector offers it: a slider per movement, each a turn of one joint (or shared
// by a few) about an axis of its bone's frame, and a few whole poses. GNM's left and right frames mirror
// each other, so the same numbers on both sides are a symmetric pose. Pure.
import type { JointAngles } from "../../shared/messages";

export interface PoseControl {
  label: string;
  /** What it turns, each by the slider's degrees over `along`, times `sign`. */
  joints: string[];
  /** How many of them follow one another along a limb, sharing the turn. */
  along: number;
  axis: 0 | 1 | 2;
  sign: 1 | -1;
  min: number;
  max: number;
}

const control = (label: string, joints: string[], axis: 0 | 1 | 2, sign: 1 | -1, min: number, max: number, along = 1): PoseControl =>
  ({ label, joints, along, axis, sign, min, max });

const SPINE = ["spine_1", "spine_2", "spine_3"];

export const TORSO_CONTROLS = [
  control("Bend forward", SPINE, 1, 1, -30, 90, 3),
  control("Lean right", SPINE, 0, 1, -45, 45, 3),
  control("Turn left", SPINE, 2, 1, -60, 60, 3),
];

/** The controls of one side, "left" or "right". From the rest pose, whose arms hang 45° out. */
export function limbControls(side: string): PoseControl[] {
  const fingers = ["index", "middle", "ring", "pinky"].flatMap((f) => [1, 2, 3].map((k) => `${side}_hand_${f}_${k}`));
  return [
    control("Raise arm", [`${side}_arm`], 0, -1, -45, 130),
    control("Arm forward", [`${side}_arm`], 1, 1, -45, 120),
    control("Twist arm", [`${side}_arm`], 2, 1, -90, 90), // up: the bent forearm points up
    control("Bend elbow", [`${side}_elbow`], 1, 1, 0, 140),
    control("Curl fingers", fingers, 1, 1, 0, 240, 3),
    control("Leg forward", [`${side}_leg`], 1, -1, -40, 110),
    control("Leg out", [`${side}_leg`], 0, 1, -20, 60),
    control("Bend knee", [`${side}_knee`], 1, 1, 0, 140),
  ];
}

export function controlValue(joints: JointAngles, { joints: names, along, axis, sign }: PoseControl): number {
  return Math.round((joints[names[0]]?.[axis] ?? 0) * sign * along);
}

/** `joints` with the control at `value` degrees; joints left unturned are dropped. */
export function withControl(joints: JointAngles, { joints: names, along, axis, sign }: PoseControl, value: number): JointAngles {
  const out = { ...joints };
  for (const name of names) {
    const angles: [number, number, number] = [...(out[name] ?? [0, 0, 0])];
    angles[axis] = value === 0 ? 0 : (sign * value) / along;
    if (angles.some((a) => a !== 0)) out[name] = angles;
    else delete out[name];
  }
  return out;
}

/** A pose from controls' labels: both sides alike, unless a label starts with "left " or "right ". */
function pose(values: Record<string, number>): JointAngles {
  let out: JointAngles = {};
  for (const [key, value] of Object.entries(values)) {
    const [, side, label] = /^(?:(left|right) )?(.+)$/.exec(key)!;
    for (const c of ["left", "right"].filter((s) => !side || s === side).flatMap(limbControls)) {
      if (c.label === label) out = withControl(out, c, value);
    }
  }
  return out;
}

export const BODY_POSES: Record<string, JointAngles> = {
  Rest: {},
  "T-pose": pose({ "Raise arm": 45 }),
  "Arms down": pose({ "Raise arm": -33, "Bend elbow": 8, "Curl fingers": 60 }),
  // The right arm out and rolled, so that its bent forearm points up.
  Wave: { ...pose({ "left Raise arm": -33, "left Bend elbow": 8, "left Curl fingers": 60 }), right_arm: [-31, 31, 86], right_elbow: [0, 100, 0] },
  Walk: pose({
    "Raise arm": -33, "Bend elbow": 25, "Curl fingers": 60, "left Arm forward": 25, "right Arm forward": -25,
    "right Leg forward": 25, "left Leg forward": -18, "left Bend knee": 25, "right Bend knee": 5,
  }),
};
