# Changelog

Notable changes to `astro-carve`.

Rendering is done by the Carve engine (`@markup-carve/carve`), so an engine
change can alter output with no plugin diff. Engine bumps therefore get an
entry of their own.

## 0.2.5 - 2026-12-31

Astro now renders with Carve 0.2.4, and collections follow your edits.

### Breaking

- Carve 0.2.4 expands at most 1,000 includes per document. Split larger documents (#90).

### Fixes

- `"Note:"` ends in a closing quote; re-check pinned HTML (#90).
- `carveLoader({ highlight: true })` no longer stops `astro build` on Astro 5 (#92).
- Collection entries follow edits, moves and deletions, and keep their images on Astro 5 (#83).
- Wiki links match page names in every script, such as `:wiki[大阪]` (#84).
- Heading lists have the ids and texts of the page, including wiki links, snippets and cross-references (#84, #88, #89).
- `./doc.crv?raw` and `./doc.crv?url` return the source and the file URL, and `logo.svg?raw` images show again (#85).
- `frontmatterData` keeps `.inf`, `.nan` and `!!binary` values, and a `constructor` code block no longer stops the build (#85).
- Lint checks links against your `headingIds` and reports each finding once. YAML errors name the file (#84, #88, #92).
- Builds no longer print source map warnings for this package (#91).
- `parse5` 8.1.1 and `js-yaml` 4.3.3 fix denial-of-service issues. Node.js 20.19 or newer is required (#89, #90).

### Improvements

- `tableChart` turns tables into Chart.js data, and lint reports a pasted Markdown separator row (#90).
- Shiki uses carve-grammars 0.2.10, which colors table cell attributes (#90).
- Large pages and collections build faster (#83, #85, #88).

**Full Changelog**: https://github.com/markup-carve/astro-carve/compare/0.2.4...0.2.5

## 0.2.4 - 2026-12-27

Highlighted code blocks in Astro now follow the same attribute rules as the rest of the page.

### Fixes

- With highlighting on, a code block takes its attributes from the engine, which drops the ones it does not allow. `idPrefix` applies too, a written `title` wins over the fence title, and a written `style` is added to the theme's style (#81).

**Full Changelog**: https://github.com/markup-carve/astro-carve/compare/0.2.3...0.2.4

## 0.2.3 - 2026-12-19

Astro pages, imports and collections now use Carve 0.2.3 (#76).

### Fixes

- Carve 0.2.3 lint handles a leading byte order mark and unusual line separators, and flags comment-like emphasis only when literal stars appear at both ends (#76).

### Improvements

- Shiki uses carve-grammars 0.2.9, which colors fence and div attribute blocks and follows Carve 0.2.3 (#76, #78).
- `lint.rules` turns single lint rules `on` or `off` by id. Carve 0.2.3 makes the style checks opt-in; set them to `on` here to keep them (#75, #76).

**Full Changelog**: https://github.com/markup-carve/astro-carve/compare/0.2.2...0.2.3

## 0.2.2 - 2026-12-15

Astro pages, imports and collections now use Carve 0.2.2 (#74).

### Fixes

- With `upgradeHints` enabled, Astro now flags arrow and comparison sequences such as `<=>` that Carve 0.1 and 0.2 read differently (#74).

### Improvements

- Shiki now uses the Carve 0.2.5 grammar package, which tracks the published Carve 0.2.2 specification (#74).

**Full Changelog**: https://github.com/markup-carve/astro-carve/compare/0.2.1...0.2.2

## 0.2.1 - 2026-12-12

Astro pages, imports and collections now use the Carve 0.2.1 engine.

### Fixes

- Use Carve 0.2.1 for rendering, parsing, includes and diagnostics. The engine treats `<=>` as text and recognizes six new long-arrow punctuation forms (#71, #72).

### Improvements

- Follow the settled Carve 0.2.1 public API for extension bundles and typed results.

**Full Changelog**: https://github.com/markup-carve/astro-carve/compare/0.2.0...0.2.1

## 0.2.0 - 2026-12-04

### Breaking

- Require the Carve 0.2 engine, `@markup-carve/carve` 0.2 (#49, #51).
- `render` now takes Carve 0.2 options, including `headingIds`, `rawHtml`, `urlPolicy`, `extensions` and `renderers`.
- Wiki links are written `:wiki[Page]` (C2-X-057); the 0.1 `[[Page]]` spelling is not 0.2 syntax (U-408). Warnings name the `:wiki[...]` target.

### Fixes

- Give Shiki enough time to compile the first Carve code line, avoiding a `startIndex` error on slower builds (#67).
- Page frontmatter is read only from line 1; a later `---yaml` block stays page content (#62).

### Improvements

- Pages, imports and collections use the 0.2 tree, include resolver, render diagnostics and lint diagnostics.
- Raw HTML is disabled by default, and the default URL policy denies dangerous schemes.
- `wikilinks` resolves `:wiki[Page]` targets against content collections through the engine's standard `wikilinks` extension.
- `highlight` runs Shiki again, through the engine's `codeBlockRenderer` hook (#50).
- `upgradeHints: true` runs the carve-js 0.1 to 0.2 upgrade on each source and reports what it finds as build warnings, such as `Carve 0.1 source: <message> [<row>] (line N)` (#56).
- Shiki shows Carve code line options: line numbers, a start number and highlighted lines (#61).
- Pages render the late Carve 0.2 syntax: leaf extension lines (`::youtube[ID]`), glued div names (`:::note`) and snippets (#62).

## 0.1.5 - 2026-11-12

Requires the Carve engine 0.1.17. Lint gains hint and opt-in rule controls, and render losses name the file they come from.

### Breaking

- Require `@markup-carve/carve` 0.1.17 (#44, #45, #47).
- Lint rule `a11y/heading-jump` is no longer an alias; use `heading-level-skip`. The engine now reports the old `|=>` cell alignment as `deprecated-cell-alignment` (write `|={>}`).

### Improvements

- Lint hints (such as `thematic-break-spelling`) are skipped unless `lint: { hints: true }` (#44).
- `lint: { enabledRules: [...] }` turns on opt-in lint rules; the option type is exported as `CarveLintOptions` (#44).
- Render losses from an included file name that file (#44).
- Fenced code highlighting follows carve-grammars 0.1.23, and rendering is faster with carve-js 0.1.17 (#47).

**Full Changelog**: https://github.com/markup-carve/astro-carve/compare/0.1.4...0.1.5

## 0.1.4 - 2026-10-24

Fenced code highlighting uses the current Carve grammar. Rendering and Markdown loss reports follow the published Carve engine.

### Fixes

- Fenced code highlighting follows carve-grammars 0.1.20 scopes (#38, #40).
- Table spans, wrapped attributes, and continuation markers follow the Carve 0.1.12 rulings; Markdown export reports container, caption, attribute, and escaped HTML losses (#40).

**Full Changelog**: https://github.com/markup-carve/astro-carve/compare/0.1.3...0.1.4

## 0.1.3 - 2026-10-23

- Require `@markup-carve/carve` 0.1.13, which adds `@region:name` includes
  (#33).
- Add an opt-in `lint` option that reports carve-js lint findings, including
  those in included files, as build warnings (#33).
- Add a `wikilinks` option that resolves `[[Page]]` links against content
  collection entries, with a URL template, a custom resolver and warnings for
  missing or ambiguous targets (#33).
- Add a `highlight` option that highlights fenced code with Shiki and the Carve
  grammar from `@markup-carve/carve-grammars`, following Astro's
  `markdown.shikiConfig` (#34).

## 0.1.2 - 2026-10-08

- Render opt-in `.crv` page routes as Astro components, with layout support
  (#23).
- Add a schema-validated Carve content loader with YAML metadata, local image
  assets, include rebuilds, ID changes, and file deletion handling (#23).
- Bundle local images in `.crv` imports. Test real builds on Astro 5, 6, and 7
  (#23).
- Require Astro 5 or newer for the content-loader API (#23).
- A render loss the engine records joins `warnings`, carrying its code and source
  position, so the content loader logs it and the Vite plugin reports it. Both
  already surface that array; rendering went through `renderDocument` and
  `carveToHtml`, which return a string and drop the report, so a blanked
  `javascript:` destination, a flattened ruby annotation or a raw block for
  another format left no trace (#24).
- Tested against `@markup-carve/carve` 0.1.10. The declared range `^0.1.7`
  already resolved it, but the committed lockfile held 0.1.7, so CI had never
  run the engine a consumer installs. Three engine behaviors this transform
  reaches now have tests: a case-only cross-reference stays literal, an include
  renames every colliding id rather than only a heading id, and a denied
  destination scheme is reported (#24).

## 0.1.1 - 2026-09-21

### Added

- Include directives in `.crv` imports now expand, contained to Astro's project
  root by default. `includes: false` leaves them literal, and `includeRoot` sets
  an absolute containment root. Included files are watched in dev (#15).

### Changed

- Requires `@markup-carve/carve` 0.1.7 (`^0.1.7`), the first release carrying
  contained include expansion (#17).

## 0.1.0 - 2026-08-18

First release.

### Added

- Astro integration for the Carve markup language. `.crv` files work as pages
  and as imports, rendered to HTML at build time by carve-js.
- Astro 4, 5, 6 and 7 are accepted as a peer dependency (`>=4.0.0 <8.0.0`).
- `exports` names `./package.json`, so
  `require('@markup-carve/astro-carve/package.json')` reads the installed
  version back (markup-carve/carve#1484).

### Security

- Requires the Carve engine `@markup-carve/carve` >= 0.1.4 (`^0.1.4`). 0.1.4 is a
  security release: a list-valued URL attribute was only probed on its first
  entry, so `srcset="safe.png 1x, javascript:alert(1) 2x"` passed sanitization
  on the second one. Nothing published from this repo ever carried the older
  engine, so this is a floor rather than a fix for an installed version.
