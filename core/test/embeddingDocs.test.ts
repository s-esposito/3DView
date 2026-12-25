// docs/embedding.md is the embedding API's reference: everything the API offers must be in it.
// The lists are read from the sources (messages.ts, embed/items.ts, embed/sdk.ts), so a message,
// config field, URL parameter or SDK method added without its documentation fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { CONFIG_SHORTHANDS } from "../src/embed/items";

const CORE = resolve(__dirname, "..", ".."); // out/test -> core
const read = (p: string) => readFileSync(resolve(CORE, p), "utf8");
const DOC = read("../docs/embedding.md");
const MESSAGES = read("src/shared/messages.ts");

/** The source between `start` and the first line after it that is exactly `end`. */
function block(src: string, start: string, end = "}"): string {
  const from = src.indexOf(start);
  assert.ok(from >= 0, `${start} not found`);
  const lines = src.slice(from).split("\n");
  return lines.slice(0, lines.findIndex((l, i) => i > 0 && l === end) + 1).join("\n");
}
const all = (src: string, re: RegExp) => [...new Set([...src.matchAll(re)].map((m) => m[1]))];
const missing = (names: string[], documented: (n: string) => boolean) => names.filter((n) => !documented(n));
const coded = (n: string) => DOC.includes(`\`${n}\``);

/** The markdown section starting with `heading`, up to the next heading of the same or higher level. */
function section(doc: string, heading: string): string {
  const level = /^(#+)\s/.exec(heading)?.[1].length ?? 2;
  const from = doc.indexOf(heading);
  assert.ok(from >= 0, `${heading} not found`);
  const rest = doc.slice(from + heading.length);
  const next = new RegExp(`^#{1,${level}} `, "m").exec(rest);
  return doc.slice(from, next ? from + heading.length + next.index : doc.length);
}

/** First-column backticked names from markdown table rows `| \`name\` |`. */
const tableKeys = (md: string) => all(md, /^\|\s*`([^`]+)`\s*\|/gm);

/** Top-level and one-level-nested (`ui.x`, `interaction.x`) field names of `ViewerConfig`. */
function configFields(src: string): string[] {
  const lines = block(src, "export interface ViewerConfig {").split("\n");
  const fields: string[] = [];
  let group: string | null = null;
  for (const line of lines) {
    if (group && /^ {2}\};/.test(line)) {
      group = null;
      continue;
    }
    const nested = /^ {2}(\w+)\?:\s*\{$/.exec(line);
    if (nested) {
      group = nested[1];
      continue;
    }
    const prop = (group ? /^ {4}(\w+)\?:/ : /^ {2}(\w+)\?:/).exec(line);
    if (prop) {
      fields.push(group ? `${group}.${prop[1]}` : prop[1]);
    }
  }
  return fields;
}

test("every message and event type is documented", () => {
  const types = all(MESSAGES, /type:\s*"(\w+)"/g);
  assert.ok(types.length > 25, `only ${types.length} types read`);
  assert.deepEqual(missing(types, coded), []);
});

test("every configuration field and display switch matches the Configuration table", () => {
  const cfgSection = section(DOC, "## Configuration");
  const documented = tableKeys(cfgSection);
  const fields = configFields(MESSAGES);
  assert.ok(fields.includes("ui.themeSwitcher") && fields.includes("interaction.physics"), "nested fields read");
  // Every code field is a table row in ## Configuration, and no stale row remains.
  assert.deepEqual(missing(fields, (f) => documented.includes(f)), []);
  assert.deepEqual(missing(documented, (d) => fields.includes(d)), []);

  // Every ShowName appears inside the `show` row itself, and no stale switch remains.
  const showRow = cfgSection.split("\n").find((l) => l.startsWith("| `show` |")) ?? "";
  assert.ok(showRow.length > 0, "`show` row not found");
  const shows = all(block(MESSAGES, "export type ShowName", ""), /"(\w+)"/g);
  const docShows = all(showRow.match(/\{([^}]+)\}/)?.[1] ?? "", /(\w+)/g);
  assert.deepEqual(missing(shows, (s) => docShows.includes(s)), []);
  assert.deepEqual(missing(docShows, (s) => shows.includes(s)), []);
});

test("the parameters of an item match the table of the message that takes them", () => {
  const tables: [params: string, message: string, ownFields: string[]][] = [
    ["LightParams", "addLight", ["position", "rotation"]],
    ["EnvironmentParams", "addEnvironment", []],
    ["MaterialParams", "setMaterial", []],
    ["AppearanceParams", "setAppearance", []],
    ["PhysicsParams", "setPhysics", []],
    ["LightStringParams", "addLightString", []],
    ["TextParams", "addText", ["position"]],
    ["CameraParams", "addCamera", ["position", "target", "photo"]],
  ];
  for (const [params, message, own] of tables) {
    const documented = tableKeys(section(DOC, `#### \`${message}\``)).filter((k) => !own.includes(k));
    const fields = all(block(MESSAGES, `export interface ${params} {`), /^ {2}(\w+)\??:/gm);
    assert.ok(fields.length > 0, `${params} fields read`);
    assert.deepEqual(documented.sort(), fields.sort(), message);
  }
});

test("every property, ease and pattern field of a timeline is documented", () => {
  const doc = section(DOC, "#### `setTimeline`");
  for (const type of ["TimelineProperty", "TIMELINE_EASES"]) {
    const names = all(new RegExp(`export (?:type|const) ${type} =[^;]*;`).exec(MESSAGES)![0], /"(\w+)"/g);
    assert.ok(names.length >= 5, `${type} read`);
    assert.deepEqual(missing(names, (n) => doc.includes(`\`${n}\``) || doc.includes(`\`"${n}"\``)), [], type);
  }
  const pattern = all(block(MESSAGES, "export interface TimelinePattern {"), /^ {2}(\w+)\??:/gm);
  assert.deepEqual(missing(pattern, (f) => tableKeys(doc).includes(f)), []);
});

test("every message's own fields are mentioned in its Messages section", () => {
  const decls = [
    ...MESSAGES.matchAll(/export interface (\w+Msg) \{\n[\s\S]*?\n\}/g),
    ...MESSAGES.matchAll(/export type (\w+Msg) = \{\n[\s\S]*?\n\}[^;\n]*;/g),
  ];
  assert.ok(decls.length >= 12, `only ${decls.length} *Msg declarations read`);
  for (const [body] of decls) {
    const typeMatch = /type:\s*"(\w+)"/.exec(body);
    if (!typeMatch) continue;
    const msgType = typeMatch[1];
    const msgSection = section(DOC, `#### \`${msgType}\``);
    const fields = all(body, /^ {2}(\w+)\??:/gm).filter((f) => f !== "type");
    assert.deepEqual(
      missing(fields, (f) => msgSection.includes(`\`${f}\``) || msgSection.includes(`"${f}"`)),
      [],
      `undocumented fields in ${msgType}`
    );
  }
});

test("every embed.html URL parameter and item field is documented", () => {
  const items = read("src/embed/items.ts");
  const params = [...all(items, /(?:key === |params\.get\()"(\w+)"/g), ...CONFIG_SHORTHANDS];
  assert.ok(params.includes("asset") && params.includes("background"), `params read: ${params}`);
  assert.deepEqual(missing(params, (p) => DOC.includes(`| \`${p}\` |`)), []);
  const fields = all(block(items, "export type EmbedItem ="), /(\w+)\??:/g);
  assert.deepEqual(missing(fields, (f) => DOC.includes(`${f}?:`) || DOC.includes(`${f}:`)), []);
});

test("every SDK mount option and public method is documented", () => {
  const sdk = read("src/embed/sdk.ts");
  const options = all(block(sdk, "export interface MountOptions {"), /^\s+(\w+)\?:/gm);
  assert.deepEqual(missing(options, (o) => DOC.includes(`| \`${o}\` |`)), []);
  const methods = all(block(sdk, "export class EmbeddedViewer {"), /^ {2}(?!private |constructor)(\w+)(?:<[^>]*>)?\(/gm);
  assert.ok(methods.includes("add") && methods.includes("capture"), `methods read: ${methods}`);
  assert.deepEqual(missing(methods, (m) => DOC.includes(`\`${m}(`)), []);
});

test("every link inside the page lands on a heading", () => {
  const slug = (h: string) => h.trim().toLowerCase().replace(/[^\w\- ]/g, "").replace(/ /g, "-");
  const anchors = new Set(all(DOC, /^#{1,6} (.+)$/gm).map(slug));
  const links = all(DOC, /\]\(#([\w-]+)\)/g);
  assert.deepEqual(links.filter((l) => !anchors.has(l)), []);
});
