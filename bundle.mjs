#!/usr/bin/env node
/*
 * Build hypr-monitor-ui.bundled.html from the readable CDN-based source.
 *
 * The source HTML keeps its readable app code, CSS and CDN script tags.
 * This script:
 *   - extracts the app script and CSS from hypr-monitor-ui.html,
 *   - bundles Alpine.js and a tree-shaken interact.js feature set with it,
 *   - minifies JS (esbuild + Terser), CSS (esbuild) and HTML,
 *   - inlines everything into one offline HTML file with the JS at the bottom.
 *
 * Run with: npm run bundle
 */
import { chmod, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import { build, transform } from "esbuild";
import { minify as minifyHtml } from "html-minifier-terser";
import { minify as minifyJs } from "terser";

const root = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.join(root, "hypr-monitor-ui.html");
const outputPath = path.join(root, "hypr-monitor-ui.bundled.html");
const releaseTemplatePath = path.join(root, "release-launcher.bash.in");
const releasePath = path.join(root, "hypr-monitor-ui.bash");
const embeddedMarker = "__HYPR_MONITOR_UI_EMBEDDED_HTML__";

const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

async function versionOf(packageName) {
  const packagePath = path.join(root, "node_modules", packageName, "package.json");
  return JSON.parse(await readFile(packagePath, "utf8")).version;
}

function byteCount(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

async function main() {
  const source = await readFile(sourcePath, "utf8");
  const cssMatch = source.match(/<style>([\s\S]*?)<\/style>/);
  if (!cssMatch) throw new Error("Could not find the <style> block in the source HTML.");

  const appScript = Array.from(source.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g))
    .map((match) => match[1])
    .find((script) => script.includes("window.hyprApp = function"));
  if (!appScript) throw new Error("Could not find the inline application script in the source HTML.");

  const entry = `
import Alpine from "alpinejs";
import interact from "@interactjs/interact";
import "@interactjs/auto-start";
import "@interactjs/actions/drag";
import "@interactjs/actions/drop";
import "@interactjs/pointer-events";

window.Alpine = Alpine;
window.interact = interact;
${appScript}
Alpine.start();
`;

  const esbuildResult = await build({
    stdin: { contents: entry, resolveDir: root, sourcefile: "bundle-entry.js", loader: "js" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2020",
    minify: true,
    legalComments: "none",
    charset: "utf8",
    logLevel: "warning"
  });

  const terserResult = await minifyJs(esbuildResult.outputFiles[0].text, {
    ecma: 2020,
    compress: { passes: 2 },
    mangle: { toplevel: true },
    format: { comments: false }
  });
  if (!terserResult.code) throw new Error("Terser produced no output.");
  if (/<\/script/i.test(terserResult.code)) throw new Error("Bundled JS contains a literal closing script tag.");

  const cssResult = await transform(cssMatch[1], {
    loader: "css",
    minify: true,
    charset: "utf8",
    legalComments: "none"
  });
  if (/<\/style/i.test(cssResult.code)) throw new Error("Minified CSS contains a literal closing style tag.");

  // Strip all script tags and the CDN-failure element. The single bundled script
  // is inserted at the very end of <body> after HTML minification.
  let html = source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>\s*/g, "")
    .replace(/<div id="boot-error"[^>]*>[\s\S]*?<\/div>\s*/, "")
    .replace(/<style>([\s\S]*?)<\/style>/, () => "<style>__HYPR_BUNDLED_CSS__</style>");

  html = await minifyHtml(html, {
    collapseWhitespace: true,
    removeComments: true,
    removeRedundantAttributes: true,
    useShortDoctype: true,
    removeAttributeQuotes: true,
    collapseBooleanAttributes: true,
    removeEmptyAttributes: true,
    sortAttributes: true,
    sortClassName: true,
    decodeEntities: true,
    minifyCSS: false,
    minifyJS: false,
    caseSensitive: true
  });
  if (!html.includes("__HYPR_BUNDLED_CSS__")) throw new Error("CSS placeholder disappeared during HTML minification.");
  html = html.split("__HYPR_BUNDLED_CSS__").join(cssResult.code);
  if (/<script\b/i.test(html)) throw new Error("Script stripping failed.");

  const [alpineVersion, vueReactivityVersion, vueSharedVersion, interactVersion] = await Promise.all([
    versionOf("alpinejs"),
    versionOf("@vue/reactivity"),
    versionOf("@vue/shared"),
    versionOf("@interactjs/interact")
  ]);

  const licenseBanner = `/*! Offline bundle generated by bundle.mjs — do not edit by hand.
 * Includes Alpine.js ${alpineVersion} (MIT; Copyright (c) 2019-2025 Caleb Porzio and contributors),
 * @vue/reactivity ${vueReactivityVersion} and @vue/shared ${vueSharedVersion} (MIT; Copyright (c) 2018-present Yuxi (Evan) You and Vue contributors),
 * and interact.js ${interactVersion}: drag, drop, auto-start and pointer-events plugins (MIT; Copyright (c) 2012-present Taye Adeyemi).
 * Embedded monitor icon: Font Awesome Solid by Dave Gandy (CC BY 4.0).
 *
${MIT_TEXT.replace(/^/gm, " * ")}
 */`;

  const script = `<script>${licenseBanner}${terserResult.code}</script>`;
  if (!html.includes("</body>")) throw new Error("Could not find </body> in the source HTML.");
  html = html.replace("</body>", () => `${script}</body>`);

  if (/<link\b[^>]*\bhref=["']?https?:/i.test(html)) throw new Error("Bundled file still contains an external stylesheet.");

  await writeFile(outputPath, html);
  const htmlBuffer = Buffer.from(html);
  const gzipBuffer = gzipSync(htmlBuffer, { level: 9 });
  const brotliBytes = brotliCompressSync(htmlBuffer, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 }
  }).length;

  // Also emit a self-extracting release launcher. Its payload is the gzip
  // stream above encoded as base64, so the release script is much smaller than
  // the already-minified HTML. The shell template reads its own file, extracts
  // the payload, injects the current Hyprland state and opens it in the browser.
  const launcherTemplate = await readFile(releaseTemplatePath, "utf8");
  if (!launcherTemplate.includes(`ui_marker='${embeddedMarker}'`)) {
    throw new Error("Release launcher template does not define the expected embedded-HTML marker.");
  }
  const templateLines = launcherTemplate.split(/\r?\n/);
  if (templateLines.includes(embeddedMarker) || templateLines.includes(`: <<'${embeddedMarker}'`)) {
    throw new Error("Release launcher template already contains a payload marker line.");
  }
  const base64 = gzipBuffer.toString("base64");
  const wrappedBase64 = base64.match(/.{1,76}/g)?.join("\n");
  if (!wrappedBase64) throw new Error("Could not encode the HTML payload.");
  const releaseScript = `${launcherTemplate.trimEnd()}\n\n: <<'${embeddedMarker}'\n${wrappedBase64}\n${embeddedMarker}\n`;
  await writeFile(releasePath, releaseScript);
  await chmod(releasePath, 0o755);

  const rawBytes = htmlBuffer.length;
  const gzipBytes = gzipBuffer.length;
  console.log(`Wrote ${path.basename(outputPath)}`);
  console.log(`  JS  ${byteCount(Buffer.byteLength(licenseBanner + terserResult.code))}  (tree-shaken, minified)`);
  console.log(`  CSS ${byteCount(Buffer.byteLength(cssResult.code))}`);
  console.log(`  raw ${byteCount(rawBytes)}  |  gzip -9 ${byteCount(gzipBytes)}  |  brotli -q 11 ${byteCount(brotliBytes)}`);
  console.log(`Wrote ${path.basename(releasePath)} (${byteCount(Buffer.byteLength(releaseScript))}; gzip+base64 payload embedded)`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
