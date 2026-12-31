# astro-carve guide

## Background

An [Astro](https://astro.build) integration for the
[Carve](https://markup-carve.github.io/carve/) markup language. It lets you
author content in `.crv` files and render it to HTML at build time
with [carve-js](https://github.com/markup-carve/carve-js)
(`@markup-carve/carve`).

## Installation notes

`astro` is a peer dependency. Install `@markup-carve/astro-carve@^0.2` from npm alongside Astro. The integration installs the Carve 0.2 engine and grammar packages from npm. Node.js 20.19 or newer is required.

## Usage

Add the integration to your Astro config:

```js
// astro.config.mjs
import { defineConfig } from 'astro/config'
import carve from '@markup-carve/astro-carve'

export default defineConfig({
  integrations: [carve()],
})
```

Author a Carve document, for example `src/content/doc.crv`:

```
---
title: Carve in Astro
---

= Carve in Astro

A paragraph with *bold*, /emphasis/, and {_underline_}.

- one
- two
```

Import it into an `.astro` page and render the HTML:

```astro
---
import html, { frontmatterData } from '../content/doc.crv'
const title = frontmatterData.title ?? 'Carve page'
---

<html lang="en">
  <head><title>{title}</title></head>
  <body>
    <main set:html={html} />
  </body>
</html>
```

The build emits the carve-js-rendered HTML into your static output.

## What a `.crv` import exports

Each `.crv` module exports:

| Export            | Type                                       | Description                                              |
| ----------------- | ------------------------------------------ | -------------------------------------------------------- |
| `default`         | `string`                                   | The rendered HTML (same value as `html`).                |
| `html`            | `string`                                   | The carve-js-rendered HTML.                              |
| `source`          | `string`                                   | The raw Carve source.                                    |
| `frontmatter`     | `{ format, content } \| null`              | Raw frontmatter as Carve exposes it (verbatim, unparsed).|
| `frontmatterData` | `Record<string, unknown>`                  | YAML metadata, including nested values and dates.       |

Vite's own `./doc.crv?raw` and `./doc.crv?url` imports return the source text and
the file URL.

A file whose first line is `---` with no closing `---` line is frontmatter to
its end, so the page renders empty, or fails when that text is not a YAML
mapping. Write a thematic break as `***`.

Carve does not interpret frontmatter itself. This integration parses YAML
metadata for imports, page layouts, and collections. Non-YAML imports retain
the raw frontmatter and the existing simple scalar reader. Collections require
YAML. `parseFrontmatter: false` leaves metadata unparsed.

## Options

```js
carve({
  // Which module ids count as Carve. Default: /\.crv$/
  include: /\.crv$/,

  // Forwarded to the Carve 0.2 renderer. Raw HTML stays off by default.
  render: { rawHtml: false, headingIds: 'keep-case' },

  // Parse YAML frontmatter into frontmatterData. Default true.
  parseFrontmatter: true,

  // Resolve includes and contain them to Astro's project root. Default true.
  includes: true,

  // Override the include containment root. Must be an absolute path.
  includeRoot: '/absolute/path/to/content',

  // Register .crv as Astro page extensions. Default false. See below.
  pageExtensions: false,

  // Report carve-js lint findings as build warnings. Default false.
  lint: true, // or { rules: { 'non-descriptive-link-text': 'on' }, platforms: ['github'], hints: true }

  // Report what the Carve 0.1 to 0.2 upgrade finds. Default false. See below.
  upgradeHints: false,

  // Link :wiki[Page] targets. Default false. See "Wiki links" below.
  wikilinks: { collections: [{ base: './src/content/docs', url: '/docs/{id}/' }] },

  // Highlight fenced code with Shiki. Default false. See "Syntax highlighting" below.
  highlight: true,
})
```

Carve 0.2 render options, including `extensions`, `renderers`, `headingIds`, `rawHtml` and `urlPolicy`, pass through `render`. The secure default refuses raw HTML and denied URL schemes. `renderers` are trusted host code for registered 0.2 extensions. The old `asciiHeadingIds` and `lowercaseHeadingIds` keys are replaced by `headingIds`.

Include paths resolve relative to the `.crv` file. Included files are watched,
so editing one invalidates the importing module. Set `includes: false` to leave
all include directives literal. One document expands at most 1,000 includes; each
further directive stays as text and is reported as a warning.

Include paths may select part of a file: `{{ shared.crv @region:intro }}`
splices only the lines between `%% #region intro` and `%% #endregion`. A
missing or malformed region is reported as a warning.

A CSV or TSV file included as a table can select records with `@rows` and
columns with `@cols`. The header row is kept:

```
{table}
{{ data.csv @code:csv @rows:3-4 @cols:"Seats,Plan" }}
```

A render loss inside an included file, such as a blanked `javascript:` link,
names that file in its warning.

## Lint

`lint: true` runs the carve-js linter on every `.crv` module and collection
entry, including the files it includes. Each finding is a warning in the same
channel as include and render-loss warnings: the Vite/Astro log for imports and
pages, the content-layer log for collections. A finding reads
`message [rule-id] (line 3, column 1)` and names the included file when the
finding is inside one. `lint: { platforms: ['github'] }` adds the rules for text
that GitHub re-links, such as a bare `#12`. Lint never fails the build.

Advisory `Hint` findings, such as an inline attribute that attaches to nothing,
are left out. `lint: { hints: true }` reports them.

The `rules` map turns single rules `on` or `off` by their id. Opt-in rules,
such as `non-descriptive-link-text` and, from carve-js 0.2.3 on, the style
checks, run only when set to `on`; a default rule set to `off` stays quiet:

```js
carve({
  lint: {
    hints: true,
    rules: { 'non-descriptive-link-text': 'on', 'broken-fragment-link': 'off' },
  },
})
```

An unknown rule id stops the build with `option rules: invalid rule <id>`, so a
typo does not pass silently. The older `enabledRules: ['non-descriptive-link-text']`
list still works and sets each named rule to `on`, overriding the `rules` map.

A `%% carve-lint-disable-next-line <rule>` comment in the document silences the
finding on the next line.

## Carve 0.1 sources

A site moving from Carve 0.1 can set `upgradeHints: true`. Each `.crv` module
and collection entry then runs through the engine's 0.1 to 0.2 upgrade
(`@markup-carve/carve/upgrade`), and each distinct row of its report becomes a
warning in the same channel as lint findings:

```js
carve({ upgradeHints: true })
```

```text
Carve 0.1 source: bare underline put in braces [U-065] (line 4)
```

Rows such as `U-021` (a one-item loose list turns tight) need a person and
rewrite nothing; they are reported too. The page still renders as written. Run
`carve upgrade` on the sources to apply the rewrites, then turn the option off:
the upgrade reads every input as 0.1 and on a 0.2 document would, for example,
escape a `=` heading. With `wikilinks` on, the upgrade also reports the 0.1
`[[Page]]` spelling and its `:wiki[Page]` rewrite. Included files are not
checked: the upgrade reads one document at a time, and an include may be code or
CSV. `carve upgrade` over the source tree covers them.

## Wiki links

`wikilinks` registers the carve-js `:wiki` matcher (C2-X-057), so
`:wiki[Page]`, `:wiki[Page|label]`, `:wiki[Page#anchor]` and
`:wiki[folder/page]` become links, and resolves each target against content
collections. The 0.1 `[[Page]]` spelling is not Carve 0.2 syntax: the upgrade
tool reports it (U-423), and the target is written `:wiki[Page]` instead.
`upgradeHints` flags the old spelling during a build.

```js
carve({
  wikilinks: {
    collections: [
      { base: './src/content/docs', url: '/docs/{id}/' },
      { base: './src/content/blog', url: '/blog/{id}/', pattern: '**/*.crv' },
    ],
    // Optional, tried first. Return undefined to fall through to the collections.
    resolve: (page) => (page === 'Changelog' ? '/changelog/' : undefined),
    cssClass: 'wikilink',
    newWindow: false,
  },
})
```

A page name matches an entry id the way `carveLoader` assigns it (YAML `slug`,
else the path without `.crv`). Case and punctuation are ignored and letters of
every script count, so `:wiki[Getting Started]` finds `getting-started.crv`.
A name without a folder also matches a unique file name anywhere in the
collections, so `:wiki[Tigers]` finds `guides/tigers.crv`.
`{id}` in `url` is replaced by the entry id. A target that matches nothing, or
matches entries in several places, is reported as a warning and links to the
plain slug.
`wikilinks: true` turns the matcher on without collections and always uses that
slug. Without `wikilinks`, a `:wiki[Page]` target renders as its plain text.

Pass the same `wikilinks` option to `carveLoader` for collection entries. Ids
from a custom `generateId` are not seen by the resolver; use `resolve` for
those. In development, adding, removing or re-slugging an entry relinks the
loader's entries, and the loader watches every collection directory it links
into. A `.crv` import or page picks up a new target on its next edit.

## Syntax highlighting

`highlight: true` highlights fenced code in `.crv` imports, pages and
collection entries with Shiki, using the project's `markdown.shikiConfig`
(`theme` or `themes`, `defaultColor`, `langs`, `langAlias`, `wrap`,
`transformers`). Pass an object of the same shape to override it, for example
`highlight: { theme: 'nord' }`. The standalone Vite plugin has no Astro config,
so `true` there means Shiki's `github-dark`.

`carve` and `crv` fences use the Carve grammar from
`@markup-carve/carve-grammars`, with its theme colors for Carve-specific scopes
and the marks for strikethrough, sub/superscript and highlight. Import its
stylesheet once to render those marks:

```js
import '@markup-carve/carve-grammars/shiki/carve.css'
```

Highlighting runs through the engine's `codeBlockRenderer` hook (C2-H-206). A
`render.codeBlockRenderer` of your own still handles the fences Shiki does not
take.

A fence's `{#id .class key=value}` attributes and quoted title land on the
highlighted `<pre>` as the engine writes them on a plain one, so its attribute
rules, `urlPolicy` and `idPrefix` apply. An authored `style` is added after the
theme's. The `<pre>` also carries `data-language`. A fence without a
language, or in a language Shiki does not bundle, keeps the plain
`<pre><code class="language-x">` output.

## Extensions

The 0.2 extension interface is provisional. Named extension definitions and renderers can be passed through `render.extensions` and `render.renderers` where the engine supports them.

A bundle from `@markup-carve/carve/extensions` carries both keys, so it can be spread into `render`. This one draws a chart from each table with a `chart=bar`, `chart=line` or `chart=pie` attribute; your project needs `@markup-carve/carve` as a dependency for the import:

```js
import { tableChart } from '@markup-carve/carve/extensions'

carve({ render: { ...tableChart() } })
```

The HTML holds the Chart.js configuration as JSON in `<div class="chart">`, above the table. Drawing it is up to the page: load Chart.js, add a canvas and pass it the parsed JSON.

## Integration surfaces

- Verified and supported: importing a `.crv` file into an `.astro`
  page or component (`import html from './doc.crv'`). The example project
  builds this with a real `astro build` and the rendered Carve HTML appears in
  the static output.
- Direct `.crv` page routes: enable `carve({ pageExtensions: true })`. Files
  under `src/pages` compile to Astro components. Optional `layout` frontmatter
  names a component relative to the `.crv` file; that component receives the
  parsed metadata and a default slot containing the rendered document.
- Content collections: use `carveLoader` on Astro 5, 6, or 7. Collection YAML
  metadata is parsed before Astro validates it against the collection schema.

## Content collections

```ts
// src/content.config.ts
import { defineCollection, z } from 'astro:content'
import { carveLoader } from '@markup-carve/astro-carve'

export const collections = {
  docs: defineCollection({
    loader: carveLoader({ base: './src/content/docs' }),
    schema: z.object({ title: z.string(), tags: z.array(z.string()).optional() }),
  }),
}
```

Use Astro's `getCollection` and `render(entry)` to query and render these entries.
IDs default to the relative filename without `.crv`, or the YAML `slug` when
provided. `generateId` can override that policy. Duplicate IDs fail loading.
`pattern` defaults to `**/*.crv` and must stay within `base`.

YAML timestamps are dates, matching Astro's YAML frontmatter behavior. Non-YAML
collection frontmatter is rejected; imports still expose the raw format and text.

Local image paths are processed by Astro's asset pipeline. Keep public assets
as root-relative URLs. Missing local images fail the build. Includes use the project root as their containment root
and are watched for changes. The loader updates entries after source edits,
include edits, ID changes, and file removal. Malformed frontmatter and failed
schema validation stop the build; build and development errors identify the
affected source file.

Page routes, imports, and collections retain native Carve table rendering,
including merged cells and captions. Page routes remain opt-in. If an Astro
version lacks the page-extension hook, enabling them fails with an explanation
instead of creating an empty page. This release requires Astro 5.9 or newer.

## Vite plugin (standalone)

The transform is also exported as a standalone Vite plugin, so it works in any
Vite app, not only Astro:

```js
import { carveVitePlugin } from '@markup-carve/astro-carve'

export default {
  plugins: [carveVitePlugin()],
}
```

## TypeScript

Add an ambient declaration so `.crv` imports are typed:

```ts
// src/carve.d.ts
declare module '*.crv' {
  export const source: string
  export const html: string
  export const frontmatter: { format: string; content: string } | null
  export const frontmatterData: Record<string, unknown>
  const _default: string
  export default _default
}
```

Image paths in included files resolve relative to the entry that includes them. Collection image processing supports local JPEG, PNG, TIFF, WebP, GIF, SVG, and AVIF paths without URL query strings or fragments. Other image URLs retain their authored `src`; place those assets in `public/` and use root-relative URLs.
