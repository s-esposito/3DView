// Injects the viewer's UI stylesheet once. The webview CSP allows inline styles
// ('unsafe-inline'), so a single <style> element keeps all presentation here and
// out of the imperative DOM code. Colors use VS Code theme variables.
// Frosted-glass + motion theme. Surfaces use color-mix to stay theme-aware while
// translucent (so backdrop-filter shows through); all blur/transition/accent work
// is host-agnostic CSS — every host (VS Code, demo, PyCharm) renders it identically.
// "Liquid glass" rim: panels/controls layer many inset box-shadows (bright top-left
// highlights, dark bottom-right shadows) into --glass-shadow / --glass-shadow-sm;
// --glass-reflex-light/dark scale every rim's intensity at once (one knob to tune).
const CSS = `
:root{--viewer-blur:blur(12px) saturate(1.3);--glass-rim-light:#fff;--glass-rim-dark:#000;--glass-reflex-light:.65;--glass-reflex-dark:1;--glass-shadow:inset 0 0 0 1px color-mix(in srgb,var(--glass-rim-light) calc(var(--glass-reflex-light)*10%),transparent),inset 1.8px 3px 0 -2px color-mix(in srgb,var(--glass-rim-light) calc(var(--glass-reflex-light)*90%),transparent),inset -2px -2px 0 -2px color-mix(in srgb,var(--glass-rim-light) calc(var(--glass-reflex-light)*80%),transparent),inset -3px -8px 1px -6px color-mix(in srgb,var(--glass-rim-light) calc(var(--glass-reflex-light)*60%),transparent),inset -0.3px -1px 4px 0 color-mix(in srgb,var(--glass-rim-dark) calc(var(--glass-reflex-dark)*12%),transparent),inset -1.5px 2.5px 0 -2px color-mix(in srgb,var(--glass-rim-dark) calc(var(--glass-reflex-dark)*20%),transparent),inset 0 3px 4px -2px color-mix(in srgb,var(--glass-rim-dark) calc(var(--glass-reflex-dark)*20%),transparent),inset 2px -6.5px 1px -4px color-mix(in srgb,var(--glass-rim-dark) calc(var(--glass-reflex-dark)*10%),transparent),0 1px 5px 0 color-mix(in srgb,var(--glass-rim-dark) calc(var(--glass-reflex-dark)*18%),transparent),0 8px 22px 0 color-mix(in srgb,var(--glass-rim-dark) calc(var(--glass-reflex-dark)*26%),transparent);--glass-shadow-sm:inset 0 0 0 1px color-mix(in srgb,var(--glass-rim-light) calc(var(--glass-reflex-light)*14%),transparent),inset 1px 1.5px 0 -1px color-mix(in srgb,var(--glass-rim-light) calc(var(--glass-reflex-light)*85%),transparent),inset -1px -1.5px 0 -1px color-mix(in srgb,var(--glass-rim-light) calc(var(--glass-reflex-light)*55%),transparent),inset 0 2px 3px -2px color-mix(in srgb,var(--glass-rim-dark) calc(var(--glass-reflex-dark)*22%),transparent),0 1px 2px 0 color-mix(in srgb,var(--glass-rim-dark) calc(var(--glass-reflex-dark)*14%),transparent)}
/* Theme color schemes: override the --vscode-* vars our UI reads (so every rule
   retones with no churn) + the glass-reflex knobs. The viewer also re-reads
   --vscode-editor-background for the 3D viewport on switch. Set on <body> by
   Viewer.setTheme via data-viewer-theme; default applied in the constructor. */
body[data-viewer-theme="light"]{--vscode-editor-background:#e8e8e9;--vscode-editorWidget-background:#ffffff;--vscode-foreground:#1e2436;--vscode-descriptionForeground:#5b6478;--vscode-widget-border:#9aa0ad;--vscode-focusBorder:#0052f5;--vscode-list-hoverBackground:#d6d8de;--vscode-toolbar-hoverBackground:rgba(0,0,0,.07);--vscode-input-background:#dcdde1;--vscode-input-foreground:#1e2436;--vscode-button-background:#0052f5;--vscode-button-foreground:#ffffff;--vscode-button-hoverBackground:#1a64ff;--vscode-button-secondaryBackground:#dcdde1;--vscode-button-secondaryHoverBackground:#cdced3;--vscode-menu-background:#ffffff;--vscode-menu-foreground:#1e2436;--vscode-menu-border:#c7c9cf;--vscode-menu-selectionBackground:#e7e8ec;--glass-reflex-light:.45;--glass-reflex-dark:.6}
body[data-viewer-theme="dark"]{--vscode-editor-background:#1b1b1d;--vscode-editorWidget-background:#242427;--vscode-foreground:#e1e1e1;--vscode-descriptionForeground:#9aa0aa;--vscode-widget-border:#ffffff;--vscode-focusBorder:#03d5ff;--vscode-list-hoverBackground:#ffffff;--vscode-toolbar-hoverBackground:rgba(255,255,255,.13);--vscode-input-background:rgba(255,255,255,.14);--vscode-input-foreground:#e1e1e1;--vscode-button-background:#03d5ff;--vscode-button-foreground:#06283b;--vscode-button-hoverBackground:#54e2ff;--vscode-button-secondaryBackground:#3a3d41;--vscode-button-secondaryHoverBackground:#4a4e54;--vscode-menu-background:#242427;--vscode-menu-foreground:#e1e1e1;--vscode-menu-border:rgba(255,255,255,.16);--vscode-menu-selectionBackground:rgba(255,255,255,.09);--glass-reflex-light:.5;--glass-reflex-dark:2}
body[data-viewer-theme="dim"]{--vscode-editor-background:#152433;--vscode-editorWidget-background:#1b3149;--vscode-foreground:#d5dbe2;--vscode-descriptionForeground:#8ea3bf;--vscode-widget-border:#99deff;--vscode-focusBorder:#ff48a9;--vscode-list-hoverBackground:#99deff;--vscode-toolbar-hoverBackground:rgba(153,222,255,.15);--vscode-input-background:rgba(153,222,255,.12);--vscode-input-foreground:#d5dbe2;--vscode-button-background:#ff48a9;--vscode-button-foreground:#2a0018;--vscode-button-hoverBackground:#ff6cbb;--vscode-button-secondaryBackground:#21384f;--vscode-button-secondaryHoverBackground:#2b4763;--vscode-menu-background:#1b3149;--vscode-menu-foreground:#d5dbe2;--vscode-menu-border:rgba(153,222,255,.25);--vscode-menu-selectionBackground:rgba(153,222,255,.12);--glass-rim-light:#99deff;--glass-rim-dark:#20001b;--glass-reflex-light:.7;--glass-reflex-dark:2}
/* The right-hand column: the dock (the open panel + the rail) over the footer, from the top
   to the bottom of the window, so the open panel can take its whole height. The column itself
   takes no clicks, only what is in it. */
.viewer-ui{position:fixed;top:12px;right:12px;bottom:12px;display:flex;flex-direction:column;align-items:flex-end;gap:8px;z-index:10;pointer-events:none}
.viewer-ui>*{pointer-events:auto}
.viewer-dock{flex:0 1 auto;min-height:0;display:flex;align-items:flex-start;gap:8px;max-height:100%}
.viewer-rail{flex:none;display:flex;flex-direction:column;gap:4px;padding:5px;background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 80%,transparent);backdrop-filter:var(--viewer-blur);-webkit-backdrop-filter:var(--viewer-blur);border:1px solid color-mix(in srgb,var(--vscode-widget-border,#ffffff) 55%,transparent);border-radius:12px;box-shadow:var(--glass-shadow)}
.viewer-rail-btn{display:grid;place-items:center;width:32px;height:32px;padding:0;border:none;border-radius:8px;background:transparent;color:var(--vscode-foreground,#ddd);opacity:.7;cursor:pointer;transition:background .15s ease,opacity .15s ease}
.viewer-rail-btn:hover{opacity:1;background:var(--vscode-toolbar-hoverBackground,rgba(255,255,255,.13))}
.viewer-rail-btn[aria-pressed="true"]{opacity:1;color:var(--vscode-focusBorder,#0e639c);background:color-mix(in srgb,var(--vscode-focusBorder,#0e639c) 18%,transparent)}
.viewer-rail-line{height:1px;margin:2px 6px;background:var(--vscode-foreground,#ddd);opacity:.2}
.viewer-rail-btn:focus-visible{outline:2px solid var(--vscode-focusBorder,#0e639c);outline-offset:1px}
.viewer-panel{display:flex;flex-direction:column;max-height:100%;width:272px;--viewer-label-w:116px;font:12px var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 80%,transparent);backdrop-filter:var(--viewer-blur);-webkit-backdrop-filter:var(--viewer-blur);border:1px solid color-mix(in srgb,var(--vscode-widget-border,#ffffff) 55%,transparent);border-radius:12px;box-shadow:var(--glass-shadow);user-select:none}
.viewer-header{flex:none;display:flex;align-items:center;gap:8px;padding:9px 12px}
.viewer-chevron{transition:transform .2s ease;opacity:.7;font-size:10px}
.viewer-titles{display:flex;flex-direction:column;line-height:1.3;flex:1;min-width:0}
.viewer-title{font-weight:600;letter-spacing:.2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.viewer-sub{color:var(--vscode-descriptionForeground,#999);font-size:11px}
/* The one place a panel scrolls (every host sets html,body{overflow:hidden}, which would put
   the overflow out of reach): the body, under a header that stays. Not .viewer-panel, which
   would clip the "+" menu. border-box or the padding sits on top of the height; overflow-x
   hidden or the knob/thumb animations raise a spurious horizontal bar. */
.viewer-body{flex:1 1 auto;min-height:0;padding:4px 12px 14px;box-sizing:border-box;overflow:hidden auto}
/* A section stacks its rows on one rhythm (the gap), so no row carries its own
   spacing; the reset at the end of the sheet zeroes the margins rows keep for use
   elsewhere (the modals). The first section sits close under the header. */
.viewer-section{margin-top:18px;display:flex;flex-direction:column;gap:10px}
.viewer-section:first-child{margin-top:6px}
.viewer-section-title{display:flex;align-items:center;gap:4px;text-transform:uppercase;font-size:10px;letter-spacing:.7px;color:var(--vscode-descriptionForeground,#999);margin-bottom:-2px}
/* A sub-menu: a section whose title folds its rows away (see components.subsection). */
.viewer-subsection-title{display:flex;align-items:center;gap:6px;width:100%;padding:0;background:none;border:none;border-radius:4px;cursor:pointer;font-family:inherit;text-align:left;transition:color .15s ease}
.viewer-subsection-title:hover{color:var(--vscode-foreground,#ddd)}
.viewer-subsection-title:focus-visible{outline:2px solid var(--vscode-focusBorder,#0e639c);outline-offset:2px}
.viewer-subsection.collapsed .viewer-subsection-title{margin-bottom:0}
.viewer-subsection.collapsed .viewer-chevron{transform:rotate(-90deg)}
.viewer-subsection-body{display:flex;flex-direction:column;gap:10px}
.viewer-subsection.collapsed .viewer-subsection-body{display:none}
.viewer-iconbtn{cursor:pointer;border:none;background:transparent;color:var(--vscode-foreground,#ddd);font:inherit;line-height:1;padding:4px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;transition:background .15s ease,transform .1s ease}
.viewer-iconbtn:hover{background:var(--vscode-toolbar-hoverBackground,rgba(255,255,255,0.12))}
.viewer-iconbtn:active{transform:scale(.88)}
.viewer-iconbtn svg{display:block}
.viewer-text,.viewer-select{box-sizing:border-box;width:100%;min-width:0;font:inherit;color:var(--vscode-input-foreground,inherit);background:var(--vscode-input-background,rgba(255,255,255,0.08));border:1px solid color-mix(in srgb,var(--vscode-widget-border,#fff) 35%,transparent);border-radius:6px;padding:5px 7px}
.viewer-text{display:block;resize:vertical}
.viewer-colormap{height:10px;border-radius:5px}
.viewer-select option{color:var(--vscode-dropdown-foreground,#ddd);background:var(--vscode-dropdown-background,#1e1e1e)}
:is(.viewer-text,.viewer-select):focus-visible{outline:none;border-color:var(--vscode-focusBorder,#0e639c)}
.viewer-rename{flex:1;min-width:0;font:inherit;color:var(--vscode-input-foreground,inherit);background:var(--vscode-input-background,rgba(255,255,255,0.08));border:1px solid var(--vscode-focusBorder,#0e639c);border-radius:5px;padding:2px 5px}
.viewer-menuwrap{position:relative}
/* Each panel's backdrop-filter makes it a stacking context, so the "+" menu's z-index
   only counts inside its own panel and the panels below would paint over it (and take
   its taps). Lift the panel that holds a menu above its siblings. */
.viewer-panel:has(.viewer-menuwrap){z-index:1}
.viewer-menu{position:absolute;right:0;top:100%;margin-top:6px;min-width:160px;background:color-mix(in srgb,var(--vscode-menu-background,var(--vscode-editorWidget-background,#252526)) 85%,transparent);backdrop-filter:var(--viewer-blur);-webkit-backdrop-filter:var(--viewer-blur);border:1px solid var(--vscode-menu-border,var(--vscode-widget-border,rgba(255,255,255,0.15)));border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,0.45);z-index:20;overflow:hidden auto;overscroll-behavior:contain;max-height:max(120px,calc(100vh - var(--viewer-bars,0px) - 124px));max-height:max(120px,calc(100dvh - var(--viewer-bars,0px) - 124px));transform-origin:top right;animation:viewer-pop .14s ease}
.viewer-menu-item{display:block;width:100%;text-align:left;padding:7px 12px;cursor:pointer;border:none;background:transparent;color:var(--vscode-menu-foreground,var(--vscode-foreground,#ddd));font:inherit;transition:background .12s ease}
.viewer-menu-key{float:right;margin-left:18px;opacity:.6}
.viewer-menu-item:hover{background:var(--vscode-menu-selectionBackground,var(--vscode-list-hoverBackground,rgba(255,255,255,0.08)))}
.viewer-scene-item{position:relative;display:flex;align-items:center;gap:6px;margin-top:2px;padding:3px 5px;border-radius:6px;transition:background .15s ease}
.viewer-scene-item{cursor:pointer;margin-left:calc(var(--depth,0)*14px)}
.viewer-scene-item.static{cursor:default}
.viewer-scene-item.static:hover{background:transparent}
.viewer-scene-item:hover{background:color-mix(in srgb,var(--vscode-list-hoverBackground,#ffffff) 45%,transparent)}
.viewer-scene-item.selected{background:color-mix(in srgb,var(--vscode-focusBorder,#0e639c) 20%,transparent)}
.viewer-scene-item .label:focus-visible{outline:2px solid var(--vscode-focusBorder,#0e639c);outline-offset:1px;border-radius:3px}
.viewer-scene-item .kind{touch-action:none}
.viewer-body.dragging,.viewer-body.dragging *{cursor:grabbing}
.viewer-scene-item.dragged{opacity:.45}
.viewer-scene-item.drop-in{outline:2px solid var(--vscode-focusBorder,#0e639c);outline-offset:-2px}
.viewer-scene-item:is(.drop-before,.drop-after,.drop-end)::after{content:"";position:absolute;left:0;right:0;height:2px;border-radius:1px;background:var(--vscode-focusBorder,#0e639c);pointer-events:none}
.viewer-scene-item.drop-before::after{top:-2px}
.viewer-scene-item:is(.drop-after,.drop-end)::after{bottom:-2px}
.viewer-scene-item.drop-end::after{left:calc(var(--depth,0)*-14px);bottom:-7px}
.viewer-fold{flex:none;width:14px;height:18px;padding:0;margin-right:-4px;font-size:10px}
/* A reconstruction's photos: photoRows.ts builds those in sight, by this height. */
.viewer-photos{position:relative;margin-left:calc(22px + var(--depth,0)*14px)}
.viewer-photo{position:absolute;left:0;right:0;height:22px;box-sizing:border-box;padding:0 6px;border:none;border-radius:5px;background:none;color:inherit;font:inherit;line-height:22px;text-align:left;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.8}
.viewer-photo:hover{background:color-mix(in srgb,var(--vscode-list-hoverBackground,#ffffff) 45%,transparent)}
.viewer-photo[aria-pressed="true"]{opacity:1;background:color-mix(in srgb,var(--vscode-focusBorder,#0e639c) 20%,transparent)}
.viewer-photo:focus-visible{outline:2px solid var(--vscode-focusBorder,#0e639c);outline-offset:-2px}
/* The Inspector: the selected item's settings, under the list. */
.viewer-inspector{margin-top:12px;padding-top:10px;border-top:1px solid color-mix(in srgb,var(--vscode-widget-border,#ffffff) 25%,transparent)}
.viewer-inspector-name{font-weight:600;overflow-wrap:anywhere}
.viewer-inspector-type{color:var(--vscode-descriptionForeground,#999);font-size:11px}
.viewer-inspector-problem{color:var(--vscode-editorWarning-foreground,#cca700);font-size:11px}
.viewer-scene-item .label{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* Row actions (move / rename / remove) appear on hover or keyboard focus, and stay
   while the item's transform fields are open; always shown where nothing hovers. */
.viewer-scene-actions{display:flex;align-items:center;opacity:0;transition:opacity .15s ease}
.viewer-scene-item:hover .viewer-scene-actions,.viewer-scene-item:focus-within .viewer-scene-actions,.viewer-scene-item.selected .viewer-scene-actions{opacity:1}
@media (hover:none){.viewer-scene-actions{opacity:1}}
.viewer-scene-item .kind{display:inline-flex;opacity:.55;font-size:10px;letter-spacing:.4px}
/* Which panes of a split view show the item. */
.viewer-chips{display:inline-flex;flex:none;gap:2px}
.viewer-chip{width:16px;height:16px;padding:0;border:none;border-radius:4px;cursor:pointer;font:10px/16px var(--vscode-font-family,sans-serif);color:var(--vscode-descriptionForeground,#999);background:color-mix(in srgb,var(--vscode-input-background,rgba(255,255,255,0.14)) 55%,transparent);transition:background .12s ease}
.viewer-chip:hover{background:var(--vscode-toolbar-hoverBackground,rgba(255,255,255,0.16))}
.viewer-chip[aria-pressed="true"]{background:var(--vscode-button-background,#0e639c);color:var(--vscode-button-foreground,#fff)}
.viewer-chip:focus-visible{outline:2px solid var(--vscode-focusBorder,#0e639c);outline-offset:1px}
.viewer-scene-item.nowhere .label,.viewer-scene-item.nowhere .kind{opacity:.45}
/* The split view's lines and numbers: split.ts's layout(), in CSS. */
.viewer-pane-row{display:flex;align-items:center;gap:8px;min-height:24px}
.viewer-pane-row b{flex:none;width:18px;height:18px;border-radius:5px;text-align:center;font:600 11px/18px var(--vscode-font-family,sans-serif);background:color-mix(in srgb,var(--vscode-foreground,#ddd) 14%,transparent)}
.viewer-pane-row span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.viewer-panes{--pane-foot:10px;position:fixed;inset:0;z-index:1;display:grid;gap:2px;overflow:hidden;pointer-events:none;grid-auto-flow:row;grid-auto-rows:minmax(0,1fr)}
#viewer-shot{position:fixed;inset:0;z-index:1;overflow:hidden;pointer-events:none}
.viewer-shot-pane{position:absolute;overflow:hidden}
.viewer-shot-pane>div{position:absolute;box-sizing:border-box;outline:1px solid color-mix(in srgb,var(--vscode-foreground,#ddd) 70%,transparent);box-shadow:0 0 0 9999px color-mix(in srgb,var(--vscode-editor-background,#1e1e1e) 55%,transparent)}
.held .viewer-shot-pane>div::before{content:"";position:absolute;inset:0;background:var(--shot-photo,none) center/100% 100% no-repeat;opacity:var(--shot-photo-over,0)}
.viewer-shot-bar{position:absolute;box-sizing:border-box;width:max-content;max-width:calc(100vw - 16px);transform:translateX(-50%);display:flex;align-items:center;gap:6px;height:30px;padding:0 6px 0 10px;border-radius:8px;white-space:nowrap;pointer-events:auto;color:var(--vscode-foreground,#ddd);font:600 11px/20px var(--vscode-font-family,sans-serif);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 85%,transparent)}
.viewer-shot-bar span{flex:0 1 auto;min-width:3ch;max-width:22ch;overflow:hidden;text-overflow:ellipsis}
.viewer-shot-bar .viewer-btn{flex:none;width:auto;margin:0;padding:2px 8px;font-size:11px}
.viewer-panes[data-count="4"]{grid-template-columns:1fr 1fr}
@media (min-aspect-ratio:1/1){.viewer-panes:not([data-count="4"]){grid-auto-flow:column;grid-auto-columns:minmax(0,1fr)}}
.viewer-panes[data-count="1"]>div{outline:none}
.viewer-legend{position:absolute;left:10px;bottom:calc(var(--pane-foot) + 26px);box-sizing:border-box;width:180px;max-width:calc(100% - 20px);padding:7px 9px;border-radius:8px;font:11px/1.4 var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 70%,transparent)}
.viewer-legend b{display:block;margin-bottom:4px;overflow-wrap:anywhere}
.viewer-legend :is(.viewer-legend-ends,.viewer-legend-classes)+b{margin-top:8px}
.viewer-panes .viewer-legend span{position:static;height:auto;padding:0;background:none;font:inherit}
.viewer-legend-ends{display:flex;justify-content:space-between;margin-top:2px;font-variant-numeric:tabular-nums}
.viewer-legend-classes{display:flex;flex-wrap:wrap;gap:2px 9px}
.viewer-legend-classes span::before{content:"";width:9px;height:9px;margin-right:4px;border-radius:2px;background:var(--class)}
.viewer-panes>div{position:relative;outline:1px solid color-mix(in srgb,var(--vscode-widget-border,#ffffff) 35%,var(--vscode-editor-background,#1e1e1e))}
/* A line between two slices, to drag: a wide strip to grab, a grip to see. */
.viewer-panes>i{position:absolute;display:grid;place-items:center;width:16px;height:100%;margin-left:-8px;cursor:col-resize;pointer-events:auto;touch-action:none}
.viewer-panes>i.level{width:100%;height:16px;margin:-8px 0 0;cursor:row-resize}
.viewer-panes>i::after{content:"";width:6px;height:38px;border-radius:99em;background:var(--vscode-editorWidget-background,#1e1e1e);border:1px solid var(--vscode-foreground,#ddd);opacity:.75;transition:opacity .15s ease}
.viewer-panes>i.level::after{width:38px;height:6px}
.viewer-panes>i:hover::after,.viewer-panes>i:active::after{opacity:1;border-color:var(--vscode-focusBorder,#0e639c)}
.viewer-panes span{position:absolute;left:10px;bottom:var(--pane-foot);display:flex;align-items:center;gap:1px;height:20px;padding-left:7px;border-radius:5px;pointer-events:auto;font:600 11px/20px var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 70%,transparent)}
.viewer-panes span:not(:has(button)){padding-right:7px}
.viewer-panes .viewer-iconbtn{width:20px;height:20px;padding:0;justify-content:center;font-size:10px;opacity:.55}
.viewer-panes .viewer-iconbtn:hover,.viewer-panes .viewer-iconbtn:focus-visible{opacity:1}
/* Above the playback bar, which would cover the number of a pane in the middle. */
@media (max-width:1000px){body:has(.viewer-foot) .viewer-panes{--pane-foot:46px}} /* nor the footer */
body:has(.viewer-transport) .viewer-panes{--pane-foot:calc(var(--viewer-bars) + 6px + env(safe-area-inset-bottom,0px))}
.viewer-scene-empty{color:var(--vscode-descriptionForeground,#999);font-style:italic;margin-top:6px}
/* In the corner, straight on the view: a halo in the theme's background keeps it readable on any scene. */
.viewer-foot{flex:none;align-self:flex-end;margin-top:auto;display:flex;align-items:center;gap:6px;color:var(--vscode-foreground,#ddd);filter:drop-shadow(0 0 .8px var(--vscode-editor-background,#1e1e1e)) drop-shadow(0 0 .8px var(--vscode-editor-background,#1e1e1e)) drop-shadow(0 0 .8px var(--vscode-editor-background,#1e1e1e))}
.viewer-foot :is(.viewer-fps,.viewer-backend,.viewer-version,.viewer-help){color:inherit}
.viewer-fps{font:11px var(--vscode-font-family,sans-serif);color:var(--vscode-descriptionForeground,#999);font-variant-numeric:tabular-nums;min-width:3.6em;text-align:right;cursor:default}
.viewer-help{width:22px;height:22px;padding:0;border:none;border-radius:50%;cursor:pointer;font:600 12px var(--vscode-font-family,sans-serif);color:var(--vscode-descriptionForeground,#999);background:color-mix(in srgb,var(--vscode-input-background,rgba(255,255,255,0.14)) 55%,transparent)}
.viewer-help:hover{color:var(--vscode-foreground,#ddd)}
.viewer-shortcuts{display:flex;flex-direction:column;gap:6px;padding:4px 14px 14px}
.viewer-shortcuts .viewer-section-title{margin-top:8px}
.viewer-foot .viewer-seg{width:84px;padding:2px}
.viewer-foot .viewer-seg-thumb{top:2px;bottom:2px;left:2px;width:calc((100% - 4px)/3)}
.viewer-foot .viewer-seg-opt{height:20px}
.viewer-foot .viewer-seg-opt svg{width:13px;height:13px}
/* Bottom centre: the scene's timeline, and under it the simulation's playback bar. What else is down there goes
   above them, by --viewer-bars. */
.viewer-bars{position:fixed;left:50%;bottom:calc(12px + var(--foot,0px) + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:10;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none}
body:has(.viewer-transport){--viewer-bars:calc(52px + var(--foot,0px))}
body:has(.viewer-transport+.viewer-transport){--viewer-bars:calc(100px + var(--foot,0px))}
.viewer-transport{pointer-events:auto;display:flex;align-items:center;gap:6px;max-width:calc(100vw - 24px);box-sizing:border-box;padding:5px 6px 5px 8px;font:12px var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 80%,transparent);backdrop-filter:var(--viewer-blur);-webkit-backdrop-filter:var(--viewer-blur);border:1px solid color-mix(in srgb,var(--vscode-widget-border,#ffffff) 55%,transparent);border-radius:99em;box-shadow:var(--glass-shadow);user-select:none;touch-action:manipulation}
.viewer-transport .viewer-iconbtn{width:28px;height:28px;justify-content:center}
.viewer-transport .viewer-iconbtn svg{width:15px;height:15px}
.viewer-transport .viewer-iconbtn:disabled{opacity:.4;cursor:default}
.viewer-transport-lines{flex:0 1 auto;min-width:0;width:16em;padding:0 4px;display:flex;flex-direction:column;line-height:1.3}
.viewer-transport-line,.viewer-transport-hint{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.viewer-transport-line{font-size:11px;color:var(--vscode-descriptionForeground,#999)}
/* A setting the timeline can animate: its diamond in the panel's margin, so no row is moved by one. */
.viewer-keyable{position:relative}
.viewer-keyable:has(>.viewer-colorrow){margin-top:12px}
.viewer-keyable>.viewer-colorrow{margin-top:0}
.viewer-key{position:absolute;left:-14px;top:0;bottom:0;margin:auto 0;width:14px;height:20px;padding:0;display:flex;align-items:center;justify-content:center;border:none;background:none;cursor:pointer;color:var(--vscode-descriptionForeground,#999);opacity:.75}
.viewer-xform .viewer-key{left:-20px}
.viewer-key svg{width:9px;height:9px}
.viewer-key path{fill:none}
.viewer-key.on path{fill:currentColor}
.viewer-key.animated{color:var(--vscode-focusBorder,#0e639c);opacity:1}
.viewer-key:hover,.viewer-key:focus-visible{opacity:1;color:var(--vscode-foreground,#ddd)}
/* The timeline's bar unfolded (timelineEditor.ts): over the whole width, so what is beside it goes above, at any width.
   Rows of a name and a lane, 8px in from its ends, in one box that scrolls; the playhead, over all lanes, at --at. */
body{--tl-h:min(300px,45vh)}
.viewer-bars:has(.viewer-editor){left:calc(12px + env(safe-area-inset-left,0px));right:calc(12px + env(safe-area-inset-right,0px));transform:none}
/* The footer goes under what takes the whole width. */
body:has(.viewer-editor):has(.viewer-foot){--foot:32px}
body:has(.viewer-editor) .viewer-foot{position:fixed;right:calc(12px + env(safe-area-inset-right,0px));bottom:calc(12px + env(safe-area-inset-bottom,0px))}
body:has(.viewer-editor){--viewer-bars:calc(var(--tl-h) + 8px + var(--foot,0px))}
body:has(.viewer-editor+.viewer-transport){--viewer-bars:calc(var(--tl-h) + 60px + var(--foot,0px))}
body:has(.viewer-editor) :is(.viewer-ui,.viewer-popup){bottom:calc(var(--viewer-bars) + 12px + env(safe-area-inset-bottom,0px))}
body:has(.viewer-editor) .viewer-panes{--pane-foot:calc(var(--viewer-bars) + 6px + env(safe-area-inset-bottom,0px))}
:is(.viewer-editor,.viewer-tl-help){--line:color-mix(in srgb,var(--vscode-foreground,#ddd) 10%,transparent);--dim:var(--vscode-descriptionForeground,#999);--accent:var(--vscode-focusBorder,#0e639c)}
.viewer-editor{--names:196px;pointer-events:auto;align-self:stretch;height:var(--tl-h);box-sizing:border-box;display:flex;flex-direction:column;font:12px var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 92%,transparent);backdrop-filter:var(--viewer-blur);-webkit-backdrop-filter:var(--viewer-blur);border:1px solid color-mix(in srgb,var(--vscode-widget-border,#ffffff) 55%,transparent);border-radius:12px;box-shadow:var(--glass-shadow);user-select:none;-webkit-user-select:none;touch-action:manipulation}
.viewer-tl-top{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:6px 8px;border-bottom:1px solid var(--line)}
.viewer-tl-top .viewer-iconbtn{min-width:28px;height:28px}
.viewer-tl-clock{min-width:9.5em;padding:0 4px;font-variant-numeric:tabular-nums}
.viewer-tl-clock span,.viewer-tl-label small,.viewer-tl-caption{color:var(--dim)}
.viewer-tl-spacer{flex:1}
.viewer-tl-animate>.viewer-iconbtn{padding:0 12px;border-radius:99em;background:color-mix(in srgb,var(--vscode-foreground,#ddd) 10%,transparent);white-space:nowrap}
.viewer-tl-animate>.viewer-menu{left:0;right:auto;top:auto;bottom:100%;margin:0 0 6px;max-height:min(420px,calc(100vh - var(--viewer-bars) - 36px));overflow-y:auto}
.viewer-tl-main{flex:1;min-height:0;display:flex}
.viewer-tl-scroll{scroll-padding-top:26px;flex:1;min-width:0;overflow:hidden auto;overscroll-behavior:contain}
.viewer-tl-rows{position:relative;min-height:100%}
.viewer-tl-row{display:grid;grid-template-columns:var(--names) minmax(0,1fr);height:24px;border-bottom:1px solid color-mix(in srgb,var(--line) 50%,transparent)}
.viewer-tl-row.selected{background:color-mix(in srgb,var(--accent) 16%,transparent)}
.viewer-tl-row.ruler{position:sticky;top:0;z-index:2;background:var(--vscode-editorWidget-background,#1e1e1e);border-color:var(--line)}
.viewer-tl-row.ruler .viewer-tl-lane{cursor:ew-resize;touch-action:none}
.viewer-tl-name{display:flex;align-items:center;gap:4px;min-width:0;padding:0 6px 0 10px;border-right:1px solid var(--line)}
.viewer-tl-row.sub .viewer-tl-name{padding-left:26px}
.viewer-tl-label{flex:1;min-width:0;height:100%;padding:0;border:none;background:none;color:inherit;font:inherit;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.viewer-tl-label small{margin-left:6px;font-size:11px}
.viewer-tl-name em{font-style:normal;font-size:11px;color:#e8963c}
.viewer-tl-here{flex:none;padding:4px;color:var(--accent)}
.viewer-tl-here path{fill:none}
.viewer-tl-here.on path{fill:currentColor}
.viewer-tl-lane{position:relative;overflow:hidden}
.viewer-tl-in{position:absolute;inset:0 12px}
.viewer-tl-row.ruler span{position:absolute;bottom:0;height:14px;padding-left:4px;border-left:1px solid var(--dim);white-space:nowrap;font-size:10px;line-height:14px;color:var(--dim)}
.viewer-tl-row.ruler span.end{padding:0 4px 0 0;border:solid var(--dim);border-width:0 1px 0 0;translate:-100%}
.viewer-tl-in svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.viewer-tl-in polyline{fill:none;stroke:color-mix(in srgb,var(--vscode-foreground,#ddd) 45%,transparent);stroke-width:1.3;vector-effect:non-scaling-stroke}
.viewer-tl-in polyline.keys{stroke-dasharray:3 3}
.viewer-tl-in polyline.pattern{stroke:#e8963c}
.viewer-tl-strip{position:absolute;inset:7px 0;border-radius:4px}
.viewer-tl-spans div{position:absolute;top:50%;height:2px;margin-top:-1px;background:color-mix(in srgb,var(--vscode-foreground,#ddd) 45%,transparent)}
.viewer-tl-spans .holds{background:repeating-linear-gradient(90deg,color-mix(in srgb,var(--vscode-foreground,#ddd) 45%,transparent) 0 3px,transparent 3px 7px)}
.viewer-tl-spans .event{top:0;bottom:0;height:auto;margin:0;padding-left:10px;display:flex;align-items:center;overflow:hidden;white-space:nowrap;font-size:10px;background:none}
.viewer-tl-spans .on{height:10px;margin-top:-5px;border-radius:3px;background:color-mix(in srgb,var(--accent) 45%,transparent)}
.viewer-tl-spans .shot{top:2px;bottom:2px;height:auto;margin:0;box-sizing:border-box;padding:0 12px;overflow:hidden;border-radius:4px;border-left:2px solid var(--vscode-editorWidget-background,#1e1e1e);background:color-mix(in srgb,var(--accent) 38%,transparent);font-size:11px;line-height:20px;white-space:nowrap;text-overflow:ellipsis;cursor:pointer}
.viewer-tl-dot{position:absolute;top:0;width:14px;height:100%;margin-left:-7px;padding:0;border:none;background:none;cursor:grab;touch-action:none}
.viewer-tl-dot::before{content:"";position:absolute;inset:0;margin:auto;width:6px;height:6px;rotate:45deg;background:var(--dim)}
.viewer-tl-dot:is(:hover,:focus-visible)::before{background:var(--vscode-foreground,#ddd);scale:1.3}
.viewer-tl-band{position:absolute;z-index:3;border:1px solid var(--accent);background:color-mix(in srgb,var(--accent) 16%,transparent);pointer-events:none}
/* A key: a hit area with its shape in it. A diamond eases, a square holds, a circle goes through; two at one time are halves. */
.viewer-tl-key{position:absolute;top:0;width:18px;height:100%;margin-left:-9px;padding:0;border:none;background:none;cursor:grab;touch-action:none;outline:none}
.viewer-tl-key:active{cursor:grabbing}
.viewer-tl-key::before{content:"";position:absolute;inset:0;margin:auto;width:9px;height:9px;rotate:45deg;background:var(--vscode-foreground,#ddd);box-shadow:0 0 0 1.5px var(--vscode-editorWidget-background,#1e1e1e)}
.viewer-tl-key.hold::before{rotate:none}
.viewer-tl-key.through::before{border-radius:50%}
.viewer-tl-key.from{clip-path:inset(0 calc(50% + .5px) 0 0)}
.viewer-tl-key.to{clip-path:inset(0 0 0 calc(50% + .5px))}
.viewer-tl-key:hover::before{scale:1.2}
.viewer-tl-block{position:absolute;top:3px;bottom:3px;box-sizing:border-box;min-width:6px;overflow:hidden;border-radius:5px;cursor:grab;touch-action:none;background:color-mix(in srgb,var(--accent) 45%,transparent);border:solid color-mix(in srgb,var(--accent) 80%,var(--vscode-foreground,#ddd));border-width:0 3px}
.viewer-tl-block::before,.viewer-tl-block::after{content:"";position:absolute;top:0;bottom:0;width:8px;cursor:ew-resize}
.viewer-tl-block::before{left:-3px}
.viewer-tl-block::after{right:-3px}
.viewer-tl-block:active{cursor:grabbing}
.viewer-tl-row.selected .viewer-tl-block{background:color-mix(in srgb,var(--accent) 75%,transparent)}
.viewer-tl-seam{position:absolute;top:0;bottom:0;width:1px;background:var(--vscode-editorWidget-background,#1e1e1e)}
.viewer-tl-items{display:flex;flex-wrap:wrap;align-items:center;gap:4px}
.viewer-tl-item{display:inline-flex;align-items:center;gap:2px;max-width:100%;padding:2px 4px 2px 8px;border-radius:99em;background:color-mix(in srgb,var(--vscode-foreground,#ddd) 10%,transparent)}
.viewer-tl-item .viewer-iconbtn{min-width:16px;min-height:16px;padding:2px;font-size:9px}
.viewer-btn.viewer-tl-back{display:inline-flex;align-items:center;gap:5px}
:is(.viewer-tl-top,.viewer-transport)>.viewer-btn{width:auto;flex:none;margin:0;padding:4px 12px;white-space:nowrap}
.viewer-tl-key.selected{z-index:1}
.viewer-tl-key.selected::before{background:var(--accent);box-shadow:0 0 0 1.5px var(--vscode-editorWidget-background,#1e1e1e),0 0 0 3px var(--accent)}
.viewer-tl-key:focus-visible::before{outline:2px solid var(--vscode-foreground,#ddd);outline-offset:3px}
.viewer-tl-playhead{position:absolute;z-index:2;top:0;bottom:0;width:0;left:calc(var(--names) + 13px + var(--at,0)*(100% - var(--names) - 25px));border-left:1.5px solid var(--accent);translate:-.75px;pointer-events:none}
.viewer-tl-playhead::before{content:"";position:sticky;top:0;display:block;width:11px;height:10px;margin-left:-6.25px;border-radius:3px 3px 6px 6px;background:var(--accent)}
.viewer-tl-playhead.guide{border-left:1px dashed var(--vscode-foreground,#ddd)}
.viewer-tl-playhead.guide::before{display:none}
.viewer-tl-playhead[hidden]{display:none}
.viewer-tl-empty{margin-left:var(--names);padding:14px 26px}
.viewer-tl-side{position:relative;flex:none;width:236px;box-sizing:border-box;padding:10px 12px;display:flex;flex-direction:column;gap:9px;overflow:hidden auto;border-left:1px solid var(--line)}
.viewer-tl-side>*{flex:none;margin:0}
.viewer-tl-side .viewer-xform-row{grid-template-columns:repeat(3,1fr)}
.viewer-tl-side .viewer-xform-label{display:none}
/* The side cuts off what is wider than it: its menu has its width. */
.viewer-tl-side .viewer-menuwrap{position:static}
.viewer-tl-side .viewer-menu{left:12px;right:12px;top:auto}
.viewer-tl-title{font-weight:600;overflow-wrap:anywhere}
.viewer-tl-curve{position:relative;height:116px;margin:0 6px;touch-action:none}
.viewer-tl-curve svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.viewer-tl-curve path{fill:none;stroke-width:1.2;vector-effect:non-scaling-stroke;stroke:var(--dim)}
.viewer-tl-curve .ends{stroke:var(--line)}
.viewer-tl-curve .line{stroke:var(--accent);stroke-width:2}
.viewer-tl-curve button{position:absolute;width:12px;height:12px;margin:-6px;padding:0;border:2px solid var(--accent);border-radius:50%;background:var(--vscode-editorWidget-background,#1e1e1e);cursor:grab;touch-action:none}
.viewer-tl-settings,.viewer-tl-side>.viewer-tl-close{display:none}
.viewer-tl-eases{display:flex;gap:4px}
.viewer-tl-eases .viewer-iconbtn{flex:1;min-width:0;padding:0;height:26px;border-radius:6px;background:color-mix(in srgb,var(--vscode-foreground,#ddd) 8%,transparent)}
.viewer-tl-eases [aria-pressed="true"]{color:var(--accent);background:color-mix(in srgb,var(--accent) 20%,transparent)}
.viewer-tl-side>.viewer-tl-actions{display:flex;gap:6px;margin-top:auto;padding-top:2px}
.viewer-tl-side>.viewer-btn,.viewer-tl-actions .viewer-btn{margin-top:0}
.viewer-tl-actions .viewer-btn{flex:1}
.viewer-number{display:flex;align-items:center;justify-content:space-between;gap:8px}
.viewer-number .viewer-xform-field{width:96px}
@media (max-width:760px){.viewer-editor{--names:128px}.viewer-tl-side{width:180px}}
/* The help: each sign is the timeline's own, in a small lane, and only a picture there. */
.viewer-tl-sign{flex:none;display:grid;grid-template-columns:56px 1fr;align-items:center;gap:12px;min-height:26px;line-height:1.4}
.viewer-tl-sample{position:relative;height:24px;display:flex;align-items:center;justify-content:center;pointer-events:none;color:var(--vscode-foreground,#ddd)}
.viewer-tl-sample :is(.viewer-tl-key,.viewer-tl-dot){left:50%}
.viewer-tl-sample .viewer-tl-block{left:0;right:0}
/* A phone: the side is a sheet under the rows, for what is selected. */
@media (max-width:600px){
body{--tl-h:min(440px,55vh)}
.viewer-tl-main{flex-direction:column}
.viewer-tl-animate>.viewer-menu{left:auto;right:0}
.viewer-tl-settings{display:inline-flex}
.viewer-tl-side{display:none;width:auto;max-height:60%;border:none;border-top:1px solid var(--line)}
.viewer-editor.sheet .viewer-tl-side{display:flex}
.viewer-tl-side>.viewer-tl-close{display:inline-flex;position:absolute;top:4px;right:6px}
}
@media (pointer:coarse){.viewer-tl-row{height:34px}.viewer-tl-key,.viewer-tl-dot{width:26px;margin-left:-13px}}
/* What a click in the view did: the box and name of what it selected, or the hit and its reach. */
.viewer-click-mark{position:fixed;z-index:2;pointer-events:none;box-sizing:border-box;border:2px solid var(--vscode-focusBorder,#0e639c);animation:viewer-mark 1.1s ease-out forwards}
.viewer-click-mark.select{border-radius:8px}
.viewer-click-mark span{position:absolute;left:-2px;bottom:100%;margin-bottom:4px;max-width:20em;padding:2px 7px;border-radius:5px;font:600 11px/16px var(--vscode-font-family,sans-serif);width:max-content;overflow-wrap:anywhere;color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 85%,transparent)}
.viewer-click-mark.focus{border-radius:50%}
.viewer-click-mark.shoot,.viewer-click-mark.blast{border-radius:50%;border-color:#ff8a1f;animation:viewer-burst .45s ease-out forwards}
.viewer-click-mark.blast{background:radial-gradient(circle,rgba(255,190,90,.55),rgba(255,120,20,.12) 70%);animation-duration:.6s}
@keyframes viewer-mark{0%,60%{opacity:1}100%{opacity:0}}
@keyframes viewer-burst{0%{transform:scale(.15);opacity:1}100%{transform:scale(1);opacity:0}}
.viewer-transport .viewer-scale-row{flex:none;width:auto}
.viewer-transport .viewer-scale-btn{flex:none;padding:4px 7px;border-radius:99em}
.viewer-transport-speed{min-width:3.6em}
.viewer-backend{display:inline-flex;align-items:center;gap:4px;font:11px var(--vscode-font-family,sans-serif);color:var(--vscode-descriptionForeground,#999);cursor:default}
.viewer-backend::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--vscode-descriptionForeground,#999)}
.viewer-backend[data-backend="WebGPU"]::before{background:var(--vscode-focusBorder,#03d5ff)}
.viewer-version{padding:0 4px;font:11px var(--vscode-font-family,sans-serif);color:var(--vscode-descriptionForeground,#999);font-variant-numeric:tabular-nums;user-select:text;text-decoration:none}
.viewer-version:hover{color:var(--vscode-foreground,#ddd);text-decoration:underline}
.viewer-xform{display:flex;flex-direction:column;gap:4px;padding:6px 6px 7px;border-radius:7px;background:color-mix(in srgb,var(--vscode-input-background,rgba(255,255,255,.14)) 45%,transparent);box-shadow:var(--glass-shadow-sm)}
.viewer-scene-item .kind.temporal{opacity:.7;letter-spacing:0}
.viewer-timeline{display:flex;align-items:center;gap:6px;margin:2px 0 6px calc(22px + var(--depth,0)*14px)}
.viewer-timeline.viewer-transport{width:min(520px,calc(100vw - 24px));margin:0;gap:10px;padding-right:16px}
.viewer-timeline.viewer-transport .viewer-timeline-at{font-size:11px}
/* A scrubber: a slim track, filled as far as it is (--at), with the switches' knob. */
.viewer-timeline input[type=range]{--thumb:12px;--fill:calc(var(--at,0)*(100% - var(--thumb)) + var(--thumb)/2);flex:1;min-width:0;height:20px;margin:0;appearance:none;-webkit-appearance:none;background:none;border-radius:99em;cursor:pointer}
.viewer-timeline input[type=range]::-webkit-slider-runnable-track{height:4px;border-radius:99em;background:linear-gradient(90deg,var(--vscode-focusBorder,#0e639c) var(--fill),color-mix(in srgb,var(--vscode-foreground,#ddd) 18%,transparent) var(--fill))}
.viewer-timeline input[type=range]::-moz-range-track{height:4px;border-radius:99em;background:linear-gradient(90deg,var(--vscode-focusBorder,#0e639c) var(--fill),color-mix(in srgb,var(--vscode-foreground,#ddd) 18%,transparent) var(--fill))}
.viewer-timeline input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:var(--thumb);height:var(--thumb);margin-top:-4px;border:none;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.45);transition:scale .12s ease}
.viewer-timeline input[type=range]::-moz-range-thumb{width:var(--thumb);height:var(--thumb);border:none;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.45);transition:scale .12s ease}
.viewer-timeline input[type=range]:hover::-webkit-slider-thumb,.viewer-timeline input[type=range]:active::-webkit-slider-thumb{scale:1.25}
.viewer-timeline input[type=range]:hover::-moz-range-thumb,.viewer-timeline input[type=range]:active::-moz-range-thumb{scale:1.25}
.viewer-timeline input[type=range]:focus-visible{outline:2px solid var(--vscode-focusBorder,#0e639c);outline-offset:1px}
.viewer-timeline-at{flex:none;text-align:right;white-space:nowrap;color:var(--vscode-descriptionForeground,#999);font-size:10px;font-variant-numeric:tabular-nums}
.viewer-xform-row{display:grid;grid-template-columns:64px repeat(3,1fr);align-items:center;gap:4px}
.viewer-xform-label{color:var(--vscode-descriptionForeground,#999);font-size:10px;text-transform:uppercase;letter-spacing:.4px}
.viewer-xform-field{position:relative;display:block;min-width:0}
.viewer-xform-num{box-sizing:border-box;width:100%;min-width:0;appearance:textfield;-moz-appearance:textfield;font:inherit;font-variant-numeric:tabular-nums;color:var(--vscode-input-foreground,inherit);background:var(--vscode-input-background,rgba(255,255,255,.08));border:1px solid transparent;border-radius:4px;padding:2px 15px 2px 4px}
.viewer-xform-num::-webkit-inner-spin-button,.viewer-xform-num::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.viewer-xform-num:focus{outline:none;border-color:var(--vscode-focusBorder,#0e639c)}
.viewer-xform-step{position:absolute;top:1px;right:1px;bottom:1px;width:14px;display:flex;flex-direction:column}
.viewer-xform-step button{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:0;border:none;border-radius:3px;background:none;color:var(--vscode-descriptionForeground,#999);cursor:pointer;touch-action:none;transition:color .15s ease,background .15s ease}
.viewer-xform-step button:hover{color:var(--vscode-focusBorder,#0e639c);background:var(--vscode-toolbar-hoverBackground,rgba(255,255,255,.13))}
.viewer-xform-step button:active{color:var(--vscode-button-foreground,#fff);background:var(--vscode-button-background,#0e639c)}
.viewer-xform-step svg{width:8px;height:5px}
.viewer-xform-reset{align-self:flex-end;margin-top:2px;padding:3px 9px;cursor:pointer;color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-button-secondaryBackground,#3a3d41) 70%,transparent);border:none;border-radius:6px;font:inherit;font-size:11px;transition:background .15s ease}
.viewer-xform-reset:hover{background:var(--vscode-button-secondaryHoverBackground,rgba(255,255,255,.16))}
.viewer-toggles{display:grid;grid-template-columns:1fr 1fr;gap:9px 10px}
.viewer-toggles-stack{display:flex;flex-direction:column;gap:9px}
.viewer-row{display:flex;align-items:center;gap:6px;min-width:0;cursor:pointer}
.viewer-row-label{min-width:0;overflow-wrap:break-word;line-height:1.25}
.viewer-row input[type=checkbox]{appearance:none;-webkit-appearance:none;margin:0;position:relative;flex:none;width:26px;height:15px;border-radius:8px;background:var(--vscode-input-background,rgba(255,255,255,0.14));box-shadow:var(--glass-shadow-sm);cursor:pointer;transition:background .18s ease}
.viewer-row input[type=checkbox]::before{content:"";position:absolute;top:1px;left:1px;width:11px;height:11px;border-radius:50%;background:var(--vscode-foreground,#ddd);box-shadow:0 1px 2px color-mix(in srgb,var(--glass-rim-dark) 40%,transparent),inset 0 1px 0 color-mix(in srgb,var(--glass-rim-light) 55%,transparent);translate:0;transition:translate .2s cubic-bezier(.5,0,0,1)}
.viewer-row input[type=checkbox]:checked{background:var(--vscode-focusBorder,#0e639c)}
.viewer-row input[type=checkbox]:checked::before{translate:11px 0;background:#fff;animation:viewer-squish .42s ease}
.viewer-seg{position:relative;display:grid;grid-template-columns:repeat(3,1fr);padding:3px;border-radius:99em;background:color-mix(in srgb,var(--vscode-input-background,rgba(255,255,255,0.14)) 55%,transparent);box-shadow:var(--glass-shadow-sm)}
.viewer-seg-thumb{position:absolute;top:3px;bottom:3px;left:3px;width:calc((100% - 6px)/3);border-radius:99em;background:color-mix(in srgb,var(--vscode-foreground,#ddd) 16%,transparent);box-shadow:var(--glass-shadow-sm);transition:translate .4s cubic-bezier(1,0,.4,1);z-index:0}
.viewer-seg[data-active="light"] .viewer-seg-thumb{translate:0}
.viewer-seg[data-active="dark"] .viewer-seg-thumb{translate:100%}
.viewer-seg[data-active="dim"] .viewer-seg-thumb{translate:200%}
.viewer-seg-thumb.squish{animation:viewer-seg-squish .42s ease}
.viewer-seg-opt{position:relative;z-index:1;display:flex;align-items:center;justify-content:center;height:26px;padding:0;border:none;background:transparent;color:var(--vscode-foreground,#ddd);cursor:pointer;border-radius:99em;transition:color .16s ease}
.viewer-seg-opt svg{width:16px;height:16px;display:block;transition:scale .2s cubic-bezier(.5,0,0,1)}
.viewer-seg-opt:hover{color:var(--vscode-focusBorder,#0e639c)}
.viewer-seg-opt:hover svg{scale:1.18}
.viewer-seg-opt[aria-checked="true"]{color:var(--vscode-focusBorder,#0e639c)}
.viewer-seg-opt[aria-checked="true"] svg{scale:1}
/* One row per slider: caption · track · readout. The caption column is shared with
   .viewer-action, so labels and their controls line up down a section. */
.viewer-slider{display:grid;grid-template-columns:var(--viewer-label-w) minmax(0,1fr) minmax(30px,max-content);align-items:center;gap:8px}
.viewer-slider-label{display:inline-flex;align-items:center;gap:2px;min-width:0;cursor:default}
.viewer-slider-label-text{min-width:0;overflow-wrap:break-word;line-height:1.25}
.viewer-slider-edit{width:5.5em;box-sizing:border-box;font:inherit;font-variant-numeric:tabular-nums;text-align:right;color:var(--vscode-input-foreground,inherit);background:var(--vscode-input-background,rgba(255,255,255,.08));border:1px solid var(--vscode-focusBorder,#0e639c);border-radius:4px;padding:1px 4px;outline:none}
.viewer-slider-val{text-align:right;color:var(--vscode-descriptionForeground,#999);font-variant-numeric:tabular-nums;cursor:text}
.viewer-slider input{width:100%;min-width:0;margin:0;accent-color:var(--vscode-focusBorder,#0e639c);cursor:pointer}
.viewer-slider.disabled{opacity:.45}
.viewer-slider.disabled input,.viewer-slider.disabled .viewer-slider-val{cursor:default}
.viewer-colorrow{display:flex;align-items:center;justify-content:space-between;margin-top:12px;cursor:pointer}
.viewer-color{appearance:none;-webkit-appearance:none;flex:none;width:36px;height:20px;padding:0;background:none;border:1px solid color-mix(in srgb,var(--vscode-widget-border,#fff) 55%,transparent);border-radius:6px;box-shadow:var(--glass-shadow-sm);cursor:pointer}
.viewer-color::-webkit-color-swatch-wrapper{padding:2px}
.viewer-color::-webkit-color-swatch{border:none;border-radius:4px}
.viewer-color::-moz-color-swatch{border:none;border-radius:4px}
.viewer-btn{display:block;width:100%;margin-top:14px;padding:7px 8px;cursor:pointer;color:var(--vscode-button-foreground,#fff);background:var(--vscode-button-background,#0e639c);border:none;border-radius:6px;font:inherit;font-weight:500;transition:background .15s ease,transform .1s ease,box-shadow .15s ease}
.viewer-btn:hover{background:var(--vscode-button-hoverBackground,#1177bb);transform:translateY(-1px);box-shadow:0 3px 12px rgba(0,0,0,0.3)}
.viewer-btn:active{transform:translateY(0);box-shadow:none}
/* A secondary action (Reset view / camera): glass, not the accent fill. */
.viewer-btn.quiet{color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-button-secondaryBackground,#3a3d41) 70%,transparent);box-shadow:var(--glass-shadow-sm);font-weight:400}
.viewer-btn.quiet:hover{background:var(--vscode-button-secondaryHoverBackground,rgba(255,255,255,.16));box-shadow:var(--glass-shadow-sm)}
.viewer-scale-row{display:flex;flex-wrap:wrap;gap:6px}
.viewer-scale-row>.viewer-btn{flex:1 1 0;width:auto;margin-top:0;white-space:nowrap}
.viewer-scale-btn{flex:1 1 auto;min-width:0;max-width:100%;padding:6px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;border:none;color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-button-secondaryBackground,#3a3d41) 70%,transparent);box-shadow:var(--glass-shadow-sm);border-radius:8px;font:inherit;font-variant-numeric:tabular-nums;transition:background .15s ease,transform .1s ease}
.viewer-scale-btn:hover{background:var(--vscode-button-secondaryHoverBackground,var(--vscode-toolbar-hoverBackground,rgba(255,255,255,0.16)))}
.viewer-scale-btn:active{transform:scale(.96)}
.viewer-scale-btn:disabled{opacity:.5;cursor:default;transform:none}
.viewer-scale-btn.selected{background:var(--vscode-button-background,#0e639c);color:var(--vscode-button-foreground,#fff)}
/* A caption + the buttons it names ("Save PNG  1× 2× 4×"). */
.viewer-action{display:grid;grid-template-columns:var(--viewer-label-w) minmax(0,1fr);align-items:center;gap:8px}
.viewer-action-label{display:inline-flex;align-items:center;gap:2px;min-width:0}
.viewer-action .viewer-scale-btn{padding:4px}
/* Subtle inline ⓘ trigger and its shared viewport-clamped glassmorphic tooltip. */
.viewer-info{display:inline-flex;align-items:center;justify-content:center;flex:none;width:14px;height:14px;padding:0;margin-left:2px;border:none;border-radius:50%;background:transparent;color:var(--vscode-descriptionForeground,#999);opacity:.5;cursor:help;transition:opacity .15s ease,color .15s ease}
.viewer-info:hover,.viewer-info:focus-visible{opacity:1;color:var(--vscode-focusBorder,#0e639c);outline:none}
.viewer-info svg{display:block;width:12px;height:12px}
.viewer-tooltip{position:fixed;z-index:60;max-width:248px;padding:7px 10px;border-radius:8px;pointer-events:none;font:11.5px/1.45 var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 92%,transparent);backdrop-filter:var(--viewer-blur);-webkit-backdrop-filter:var(--viewer-blur);border:1px solid color-mix(in srgb,var(--vscode-widget-border,#ffffff) 55%,transparent);box-shadow:0 8px 24px rgba(0,0,0,0.45);opacity:0;transition:opacity .12s ease}
.viewer-tooltip.open{opacity:1}
.viewer-hint{margin-top:12px;color:var(--vscode-descriptionForeground,#999);font-style:italic;line-height:1.45}
.viewer-popup{position:fixed;left:12px;bottom:12px;width:300px;font:12px var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 82%,transparent);backdrop-filter:var(--viewer-blur);-webkit-backdrop-filter:var(--viewer-blur);border:1px solid color-mix(in srgb,var(--vscode-widget-border,#ffffff) 55%,transparent);border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,0.45);overflow:hidden;z-index:10}
.viewer-popup-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;background:color-mix(in srgb,var(--vscode-list-hoverBackground,#ffffff) 40%,transparent)}
.viewer-popup-title{font-weight:600;word-break:break-all}
.viewer-popup-close{cursor:pointer;border:none;background:transparent;color:inherit;font-size:14px;line-height:1;padding:0 4px;border-radius:4px;transition:background .15s ease}
.viewer-popup-close:hover{background:var(--vscode-toolbar-hoverBackground,rgba(255,255,255,0.12))}
.viewer-popup img{display:block;width:100%;max-height:50vh;object-fit:contain}
body:has(#viewer-shot.held) .viewer-popup img{display:none}
.viewer-popup-body{--viewer-label-w:88px;padding:8px 12px 12px}
.viewer-kv{display:flex;justify-content:space-between;gap:12px;margin-top:3px}
.viewer-kv .k{color:var(--vscode-descriptionForeground,#999)}
.viewer-kv .v{text-align:right;font-variant-numeric:tabular-nums}
.viewer-modal-backdrop{position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:24px;background:color-mix(in srgb,var(--vscode-editor-background,#1e1e1e) 55%,transparent);backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px);animation:viewer-fade .15s ease}
.viewer-modal{width:360px;max-width:100%;max-height:80vh;display:flex;flex-direction:column;font:12px var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 88%,transparent);backdrop-filter:var(--viewer-blur);-webkit-backdrop-filter:var(--viewer-blur);border:1px solid color-mix(in srgb,var(--vscode-widget-border,#ffffff) 55%,transparent);border-radius:12px;box-shadow:var(--glass-shadow);overflow:hidden;animation:viewer-pop .14s ease}
.viewer-modal-list{overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:2px}
/* Both of the UI's scrollers: a thin bar that tones with the theme, so it reads as
   part of the glass rather than as the host's default gutter. */
:is(.viewer-body,.viewer-tl-scroll,.viewer-tl-side)::-webkit-scrollbar,.viewer-modal-list::-webkit-scrollbar{width:8px}
:is(.viewer-body,.viewer-tl-scroll,.viewer-tl-side)::-webkit-scrollbar-track,.viewer-modal-list::-webkit-scrollbar-track{background:transparent}
:is(.viewer-body,.viewer-tl-scroll,.viewer-tl-side)::-webkit-scrollbar-thumb,.viewer-modal-list::-webkit-scrollbar-thumb{border:2px solid transparent;background:color-mix(in srgb,var(--vscode-foreground,#ddd) 22%,transparent);background-clip:content-box;border-radius:99em}
:is(.viewer-body,.viewer-tl-scroll,.viewer-tl-side)::-webkit-scrollbar-thumb:hover,.viewer-modal-list::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--vscode-foreground,#ddd) 38%,transparent);background-clip:content-box}
.viewer-modal-row{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;cursor:pointer;transition:background .12s ease}
.viewer-modal-row:hover{background:color-mix(in srgb,var(--vscode-list-hoverBackground,#ffffff) 45%,transparent)}
.viewer-modal-row input{flex:none;width:16px;height:16px;accent-color:var(--vscode-focusBorder,#0e639c);cursor:pointer}
.viewer-modal-rowtext{display:flex;flex-direction:column;min-width:0}
.viewer-modal-name{font-weight:600}
.viewer-modal-sub{color:var(--vscode-descriptionForeground,#999);font-size:11px;overflow-wrap:anywhere}
.viewer-modal-foot{padding:0 12px 12px}
.viewer-btn:disabled{opacity:.5;cursor:default;transform:none;box-shadow:none}
@keyframes viewer-pop{from{opacity:0;transform:scale(.96) translateY(-4px)}to{opacity:1;transform:none}}
@keyframes viewer-squish{0%{scale:1 1}45%{scale:1.32 1}100%{scale:1 1}}
@keyframes viewer-seg-squish{0%{scale:1 1}45%{scale:1.12 1}100%{scale:1 1}}
#status{z-index:20}
body:has(.viewer-transport,.viewer-editor) #status{translate:0 calc(-1*var(--viewer-bars))}
/* The host places #status; what it looks like is the message's own, as a panel's. */
#status:has(.viewer-status){padding:0;background:transparent;border:none;box-shadow:none;backdrop-filter:none;-webkit-backdrop-filter:none}
.viewer-status{display:inline-flex;flex-direction:column;align-items:stretch;gap:7px;max-width:min(480px,calc(100vw - 48px));box-sizing:border-box;padding:9px 14px;font:12px/1.45 var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 80%,transparent);backdrop-filter:var(--viewer-blur);-webkit-backdrop-filter:var(--viewer-blur);border:1px solid color-mix(in srgb,var(--vscode-widget-border,#ffffff) 55%,transparent);border-radius:12px;box-shadow:var(--glass-shadow)}
.viewer-status.busy{min-width:240px}
.viewer-status:not(.busy) .viewer-status-text{white-space:normal}
.viewer-status-row{display:flex;align-items:center;gap:9px;min-width:0}
.viewer-status-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}
.viewer-status .viewer-iconbtn{pointer-events:auto;flex:none;margin-right:-6px}
.viewer-starting{position:fixed;inset:0;z-index:2;display:flex;align-items:center;justify-content:center;gap:10px;pointer-events:none;font:13px var(--vscode-font-family,sans-serif);color:#8a8a8a;background:var(--vscode-editor-background,#1e1e1e);transition:opacity .2s ease}
.viewer-starting.done{opacity:0}
.viewer-spinner{flex:none;width:14px;height:14px;border-radius:50%;border:2px solid color-mix(in srgb,currentColor 25%,transparent);border-top-color:currentColor;animation:viewer-spin .8s linear infinite}
.viewer-progress{position:relative;height:4px;border-radius:99em;overflow:hidden;background:color-mix(in srgb,currentColor 18%,transparent)}
.viewer-progress-fill{display:block;height:100%;width:0%;border-radius:99em;background:var(--vscode-progressBar-background,var(--vscode-focusBorder,#3794ff));transition:width 80ms linear}
.viewer-progress-fill.indeterminate{position:absolute;top:0;left:0;width:38%;transition:none;animation:viewer-indeterminate 1.2s ease-in-out infinite}
@keyframes viewer-spin{to{transform:rotate(360deg)}}
@keyframes viewer-indeterminate{0%{transform:translateX(-110%)}100%{transform:translateX(310%)}}
.viewer-drop{position:fixed;inset:0;z-index:30;display:none;align-items:center;justify-content:center;padding:24px;pointer-events:none;background:color-mix(in srgb,var(--vscode-editor-background,#1e1e1e) 55%,transparent);backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px);animation:viewer-fade .15s ease}
.viewer-pie-backdrop{position:fixed;inset:0;z-index:35}
.viewer-pie{position:fixed;width:0;height:0;animation:viewer-pop .12s ease}
.viewer-pie-hub{position:absolute;width:12px;height:12px;transform:translate(-50%,-50%);border-radius:50%;background:color-mix(in srgb,var(--vscode-focusBorder,#03d5ff) 65%,transparent);border:1px solid color-mix(in srgb,var(--vscode-widget-border,#fff) 50%,transparent);pointer-events:none}
.viewer-pie-item{position:absolute;transform:translate(-50%,-50%);display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border-radius:99em;cursor:pointer;white-space:nowrap;font:12px var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#ddd);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 86%,transparent);backdrop-filter:var(--viewer-blur);-webkit-backdrop-filter:var(--viewer-blur);border:1px solid color-mix(in srgb,var(--vscode-widget-border,#fff) 45%,transparent);box-shadow:var(--glass-shadow-sm);transition:background .1s ease,border-color .1s ease,transform .1s ease}
.viewer-pie-item:hover{background:color-mix(in srgb,var(--vscode-focusBorder,#03d5ff) 24%,var(--vscode-editorWidget-background,#1e1e1e));border-color:var(--vscode-focusBorder,#03d5ff);transform:translate(-50%,-50%) scale(1.05)}
.viewer-pie-key{font-size:10px;opacity:.6;font-variant-numeric:tabular-nums}
.viewer-walk-hud{position:fixed;left:50%;bottom:calc(16px + var(--viewer-bars,0px) + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:25;padding:7px 14px;border-radius:18px;pointer-events:none;width:max-content;box-sizing:border-box;text-align:center;max-width:calc(100vw - 24px);font:12px var(--vscode-font-family,sans-serif);color:var(--vscode-foreground,#e6e6e6);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 84%,transparent);backdrop-filter:var(--viewer-blur);-webkit-backdrop-filter:var(--viewer-blur);border:1px solid color-mix(in srgb,var(--vscode-focusBorder,#03d5ff) 55%,transparent);box-shadow:var(--glass-shadow-sm)}
.viewer-drop.active{display:flex}
.viewer-drop-inner{padding:28px 40px;border-radius:14px;border:2px dashed color-mix(in srgb,var(--vscode-focusBorder,#0e639c) 80%,transparent);background:color-mix(in srgb,var(--vscode-editorWidget-background,#1e1e1e) 78%,transparent);color:var(--vscode-foreground,#ddd);font:600 14px var(--vscode-font-family,sans-serif);text-align:center;box-shadow:0 10px 40px rgba(0,0,0,0.45)}
@keyframes viewer-fade{from{opacity:0}to{opacity:1}}
/* Last, to win over each row's own margin-top: inside a section the gap spaces rows. */
:is(.viewer-section,.viewer-subsection-body)>*{margin-top:0}
/* --- Phones and tablets ------------------------------------------------------
   Mobile browsers' 100vh is the height with the toolbars hidden, so a vh cap lets the
   panels run under the address bar; dvh tracks what is actually visible. */
@supports (height:100dvh){.viewer-modal{max-height:80dvh}}
/* No double-tap zoom on the UI (it would eat quick taps on +/- style controls), and a
   panel scrolled to its end doesn't drag the page along. */
.viewer-ui,.viewer-popup,.viewer-modal-backdrop{touch-action:manipulation;-webkit-tap-highlight-color:transparent}
.viewer-body,.viewer-modal-list{overscroll-behavior:contain}
.viewer-popup{max-width:calc(100vw - 24px - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px));box-sizing:border-box}
/* The panel beside the rail (44px + the 8px gap). */
.viewer-panel{max-width:calc(100vw - 76px - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px));box-sizing:border-box}
/* Clear the notch / home indicator where the page runs edge to edge (an installed
   web app, viewport-fit=cover); env() is 0 everywhere else, so desktop is unchanged. */
.viewer-ui{top:calc(12px + env(safe-area-inset-top,0px));right:calc(12px + env(safe-area-inset-right,0px));bottom:calc(12px + env(safe-area-inset-bottom,0px))}
/* While the playback bar is up, the column ends above it (on a narrow window they would meet). */
@media (max-width:1240px){body:has(.viewer-transport):has(.viewer-foot){--foot:32px}
body:has(.viewer-transport) .viewer-foot{position:fixed;right:calc(12px + env(safe-area-inset-right,0px));bottom:calc(12px + env(safe-area-inset-bottom,0px))}
body:has(.viewer-transport) :is(.viewer-ui,.viewer-popup){bottom:calc(var(--viewer-bars) + 12px + env(safe-area-inset-bottom,0px))}} /* wider, the bars are beside the column */
.viewer-popup{left:calc(12px + env(safe-area-inset-left,0px));bottom:calc(12px + env(safe-area-inset-bottom,0px))}
.viewer-status-cancel{pointer-events:auto;flex:none;padding:5px 12px;cursor:pointer;color:inherit;background:color-mix(in srgb,currentColor 14%,transparent);border:1px solid color-mix(in srgb,currentColor 20%,transparent);border-radius:99em;font:inherit}
/* Touch browsers keep :hover on the last element tapped, which would leave a header
   or row lit up after the tap; only a real hover lights them. */
@media (hover:none){.viewer-scene-item:hover,.viewer-modal-row:hover,.viewer-menu-item:hover{background:transparent}}
@media (max-width:600px),(max-height:500px){.viewer-popup img{max-height:28vh}.viewer-modal-backdrop{padding:12px}}
/* Finger-sized targets where the pointer is a finger: ~32px+ hit areas, and 16px text
   in the text fields so iOS doesn't zoom the page when one is focused. */
@media (pointer:coarse){
.viewer-rail-btn{width:38px;height:38px}
body:has(.viewer-transport){--viewer-bars:calc(60px + var(--foot,0px))}
body:has(.viewer-transport+.viewer-transport){--viewer-bars:calc(116px + var(--foot,0px))}
.viewer-timeline input[type=range]{--thumb:18px;height:36px}
.viewer-timeline input[type=range]::-webkit-slider-thumb{margin-top:-7px}
.viewer-transport .viewer-iconbtn{width:36px;height:36px}
.viewer-iconbtn{min-width:32px;min-height:32px}
.viewer-menu-item{padding:12px 14px}
.viewer-chip{width:28px;height:28px}
.viewer-rename,.viewer-xform-num{font-size:16px;padding:4px 5px}
.viewer-xform-step{display:none}
.viewer-slider input{height:28px}
.viewer-seg-opt{height:34px}
.viewer-scale-btn,.viewer-action .viewer-scale-btn{padding:9px 4px}
.viewer-btn{padding:10px 8px}
.viewer-xform-reset{padding:7px 12px}
.viewer-popup-close{padding:6px 10px;font-size:16px}
.viewer-modal-row{padding:11px 10px}
.viewer-modal-row input{width:20px;height:20px}
.viewer-row{min-height:28px}
.viewer-color{width:44px;height:28px}
}
`;

export function ensureStyles(): void {
  if (document.getElementById("viewer-styles")) {
    return;
  }
  const style = document.createElement("style");
  style.id = "viewer-styles";
  style.textContent = CSS;
  document.head.appendChild(style);
}
