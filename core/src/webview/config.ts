// The embedding configuration (messages.ts ViewerConfig): its presets, and what the viewer keeps
// of it — the chrome (UiConfig) and what a person may do (InteractionConfig). The look (theme,
// background, helpers, upright, splat mode) goes straight to the Viewer's own setters.
import * as THREE from "three";
import { COLOR_BY, COLOR_MAPS, MAX_PANES, type AppearanceParams, type BarState, type PanelName, type ViewerConfig } from "../shared/messages";
import type { Appearance } from "./sceneLayer";
import { valueOf } from "./values";

/** Every panel, in the rail's order. */
export const ALL_PANELS: readonly PanelName[] = ["scene", "display", "split", "physics", "capture"];

/** The chrome as configured (ViewerConfig.ui; `open` is an ask, not state: Viewer.onOpenPanel). */
export interface UiConfig {
  panels: PanelName[];
  footer: boolean;
  fps: boolean;
  themeSwitcher: boolean;
  help: boolean;
  keyboard: boolean;
  paneLabels: boolean;
  legend: boolean;
  timeline: BarState;
  simulation: BarState;
}

export interface InteractionConfig {
  select: boolean;
  edit: boolean;
  physics: boolean;
}

/** Everything, as in VS Code: what a viewer with no configuration has. */
export const FULL_UI: UiConfig = {
  panels: [...ALL_PANELS], footer: true, fps: true, themeSwitcher: true, help: true, keyboard: true,
  paneLabels: true, legend: true, timeline: true, simulation: true,
};
export const FULL_INTERACTION: InteractionConfig = { select: true, edit: true, physics: true };

/** What a number in the configuration (or setPhysics) may be, so a page cannot ask for a view that
 *  cannot be drawn; at least what the panel's sliders offer. */
const RANGES = {
  exposure: [-10, 10],
  split: [1, MAX_PANES],
  pointSize: [0.1, 50],
  frustumScale: [0, Infinity],
  frustumLineWidth: [0.5, 20],
  trackTrail: [2, Infinity],
  trackOpacity: [0, 1],
  trackDensity: [0.01, 1],
  trackLineWidth: [0.5, 20],
  trackSmoothing: [0, 50],
  "camera.fov": [5, 150],
  "camera.roll": [-180, 180],
  "physics.gravity": [0, 100],
  "physics.unit": [0.001, 1000],
  "physics.speed": [0.01, 10],
  strength: [0.1, 1000],
  shatterSpeed: [0.1, Infinity],
} as const;

/** ``value`` held to ``name``'s range; undefined when it is no number (the field is then ignored). */
export function inRange(name: keyof typeof RANGES, value: unknown): number | undefined {
  if (typeof value !== "number" || Number.isNaN(value)) return undefined;
  const [min, max] = RANGES[name];
  return Math.min(Math.max(value, min), max);
}

/** Give ``apply`` the number ``value``, held to ``name``'s range; nothing when it is no number. */
export function whenNumber(name: keyof typeof RANGES, value: unknown, apply: (value: number) => void): void {
  const held = inRange(name, value);
  if (held !== undefined) apply(held);
}

export const PRESETS: Record<NonNullable<ViewerConfig["preset"]>, ViewerConfig> = {
  full: { ui: FULL_UI, interaction: FULL_INTERACTION },
  /** A showcase: the Scene panel (the items, a sequence's timeline) and nothing to change. */
  presentation: {
    show: { grid: false, axes: false, box: false },
    ui: { panels: ["scene"], open: "scene", footer: false, timeline: false },
    interaction: { select: false, edit: false, physics: false },
  },
};

/** ``config`` laid over the preset it names (if any): the preset's fields, then its own. */
export function expand(config: ViewerConfig): ViewerConfig {
  const base: ViewerConfig = config.preset ? PRESETS[config.preset] : {};
  return {
    ...base,
    ...config,
    show: { ...base.show, ...config.show },
    ui: { ...base.ui, ...config.ui },
    interaction: { ...base.interaction, ...config.interaction },
  };
}

/** The fields of ``params`` that can be used, as the layers take them: numbers held to their range. */
export function readAppearance(params: AppearanceParams): Partial<Appearance> {
  const out: Partial<Appearance> = {};
  for (const key of ["pointSize", "frustumLineWidth", "trackOpacity", "trackDensity", "trackLineWidth", "trackSmoothing"] as const) {
    whenNumber(key, params[key], (v) => (out[key] = v));
  }
  if (params.frustumScale === null) out.frustumScale = null;
  else whenNumber("frustumScale", params.frustumScale, (v) => (out.frustumScale = v));
  if (params.trackTrail === null) out.trackTrail = Number.POSITIVE_INFINITY;
  else whenNumber("trackTrail", params.trackTrail, (v) => (out.trackTrail = v));
  if (typeof params.frustumColor === "string") out.frustumColor = new THREE.Color(params.frustumColor).getHex();
  const { colorBy, colorMap, colorRange } = params;
  if (colorBy === null || COLOR_BY.includes(colorBy as never)) out.colorBy = colorBy;
  else if (typeof valueOf(colorBy ?? null) === "string") out.colorBy = { value: valueOf(colorBy!)! };
  if (COLOR_MAPS.includes(colorMap!)) out.colorMap = colorMap;
  if (colorRange === null || colorRange === "shared") out.colorRange = colorRange;
  else if (Array.isArray(colorRange) && colorRange.length === 2 && colorRange.every(Number.isFinite) && colorRange[0] !== colorRange[1]) out.colorRange = [...colorRange];
  return out;
}

/** A CSS colour; undefined for what is none. */
export function cssColor(value: unknown): THREE.Color | undefined {
  const color = typeof value === "string" ? new THREE.Color(NaN, NaN, NaN).setStyle(value) : undefined;
  return color && !Number.isNaN(color.r) ? color : undefined;
}

export const isPoint = (p: unknown): p is [number, number, number] =>
  Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

/** 0xrrggbb as "#rrggbb". */
export function hexColor(color: number): string {
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
}

/** The other way: ``fields`` of ``look`` as the API gives them. */
export function writeAppearance(look: Appearance, fields: readonly (keyof Appearance)[]): AppearanceParams {
  return Object.fromEntries(fields.map((key) => {
    const value = look[key];
    if (key === "frustumColor") return [key, hexColor(look.frustumColor)];
    return [key, value === Number.POSITIVE_INFINITY ? null : value];
  }));
}
