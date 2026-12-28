import type { Loader } from 'astro/loaders'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { glob } from 'tinyglobby'
import { localImages, imageImportPath } from './assets.js'
import { codeCollector, highlighterFor, type CarveHighlightOptions } from './highlight.js'
import { renderCarve, type CarveTransformOptions } from './transform.js'
import { defaultEntryId, WikiIndex } from './wikilinks.js'

export interface CarveLoaderOptions extends CarveTransformOptions {
  base: string | URL
  pattern?: string | string[]
  generateId?: (entry: { entry: string; data: Record<string, unknown> }) => string
}

/** Load file-backed Carve entries into Astro 5+ content collections. */
export function carveLoader(options: CarveLoaderOptions): Loader {
  let cleanup: (() => void) | undefined
  // One sync at a time, so an older read of a file cannot finish after a newer one.
  let queue: Promise<unknown> = Promise.resolve()
  return {
    name: 'astro-carve:loader',
    async load(context) {
      cleanup?.()
      await queue
      const projectRoot = fileURLToPath(context.config.root)
      const base = options.base instanceof URL ? fileURLToPath(options.base) : resolve(projectRoot, options.base)
      const pattern = options.pattern ?? '**/*.crv'
      const patterns = Array.isArray(pattern) ? pattern : [pattern]
      if (patterns.some(p => isAbsolute(p) || p.split(/[\\/]/).includes('..'))) {
        throw new Error('Carve loader patterns must stay within base')
      }
      const collections = typeof options.wikilinks === 'object' ? options.wikilinks.collections ?? [] : []
      const wikiIndex = collections.length > 0 ? new WikiIndex(collections, projectRoot) : undefined
      const ids = new Set<string>()
      const owners = new Map<string, string>()
      const dependencies = new Map<string, Set<string>>()
      const sync = async (file: string): Promise<void> => {
        file = resolve(file)
        const source = await readFile(file, 'utf8')
        const highlighter = await highlighterFor(options.highlight, context.config.markdown?.shikiConfig as CarveHighlightOptions | undefined)
        const collector = highlighter ? codeCollector(highlighter, options.render?.codeBlockRenderer) : undefined
        const result = renderCarve(source, options, file, projectRoot, wikiIndex, [], collector?.codeBlockRenderer)
        if (collector) result.html = await collector.apply(result.html)
        const data = result.frontmatterData
        if (options.parseFrontmatter !== false && result.frontmatter && result.frontmatter.format !== 'yaml') {
          throw new Error(`${file}: collection frontmatter must be YAML`)
        }
        const entry = relative(base, file).split(sep).join('/')
        const id = options.generateId?.({ entry, data }) ?? defaultEntryId(base, file, data)
        if (!id) throw new Error(`${file}: collection id must not be empty`)
        const owner = owners.get(id)
        // A move can report the new path before the old one is gone from the map.
        if (owner && owner !== file && existsSync(owner)) throw new Error(`Duplicate Carve collection id ${id}: ${owner} and ${file}`)
        let html = result.html
        const imagePaths: string[] = []
        const images = localImages(html).filter(image => /\.(?:jpeg|jpg|png|tiff|webp|gif|svg|avif)$/i.test(image.src))
        const occurrences = new Map<string, number>()
        const imageOptions = images.map(image => {
          const index = occurrences.get(image.src) ?? 0
          occurrences.set(image.src, index + 1)
          const decoded = imageImportPath(image.src)
          const src = decoded.startsWith('.') ? decoded : './' + decoded
          const attributes: Record<string, unknown> = { ...image.attributes, src, index }
          for (const key of ['width', 'height']) {
            const value = image.attributes[key]
            if (value !== undefined && /^\d+$/.test(value)) attributes[key] = Number(value)
          }
          imagePaths.push(src)
          return attributes
        })
        // Astro's content layer resolves these image references through the
        // entry's filePath and imagePaths metadata on supported majors.
        for (let i = images.length - 1; i >= 0; i--) {
          const image = images[i]!
          const tag = `<img __ASTRO_IMAGE_="${JSON.stringify(imageOptions[i]).replace(/</g, '\\u003c').replace(/&/g, '\\u0026').replace(/"/g, '&#x22;')}">`
          html = html.slice(0, image.tagStart) + tag + html.slice(image.tagEnd)
        }
        const parsed = await context.parseData({ id, data, filePath: file })
        // Only a file synced before can have an older id.
        if (dependencies.has(file)) for (const [oldId, oldOwner] of owners) {
          if (oldOwner === file && oldId !== id) { context.store.delete(oldId); owners.delete(oldId) }
        }
        for (const warning of result.warnings) context.logger.warn(`${file}: ${warning}`)
        const filePath = relative(projectRoot, file).split(sep).join('/')
        context.store.set({ id, data: parsed, body: source, filePath,
          digest: context.generateDigest({ source, html, filePath }), rendered: { html, metadata: { imagePaths, frontmatter: parsed, headings: result.headings } }, assetImports: imagePaths })
        // Astro 5 forgets the images of an entry whose digest did not change; its own glob loader repeats them too.
        const assets = context.store.get(id)?.assetImports
        if (assets?.length) (context.store as { addAssetImports?: (assets: string[], filePath: string) => void }).addAssetImports?.(assets, filePath)
        owners.set(id, file)
        ids.add(id)
        dependencies.set(file, new Set(result.dependencies.map(dependency => resolve(dependency))))
        context.watcher?.add([file, ...result.dependencies])
      }
      const files = await glob(patterns, { cwd: base, absolute: true })
      for (const file of files.map(file => resolve(file)).sort()) {
        try { await sync(file) } catch (error) {
          const message = String(error)
          // Astro's own errors carry the file as their location, and a wrapper would drop their hint.
          if (message.includes(file) || (error as { type?: unknown } | null)?.type === 'AstroError') throw error
          throw new Error(`${file}: ${message}`, { cause: error })
        }
      }
      for (const id of context.store.keys()) if (!ids.has(id)) context.store.delete(id)
      if (context.watcher) {
        const watcher = context.watcher
        watcher.add([base, ...(wikiIndex?.bases.map(b => b.dir) ?? [])])
        const onUpdate = async (file: string, relink = false): Promise<void> => {
          let current = file
          const resync = async (owner: string): Promise<void> => {
            // Its own unlink event is still to come and must not stop the other entries.
            if (!existsSync(owner)) return
            current = owner
            await sync(owner)
          }
          try {
            if (wikiIndex?.covers(file)) {
              const before = wikiIndex.snapshot()
              wikiIndex.invalidate()
              // A target that appears, disappears or changes its slug moves links in other entries.
              if (relink || wikiIndex.snapshot() !== before) {
                for (const owner of new Set(owners.values())) if (owner !== file) await resync(owner)
              }
            }
            const inside = relative(base, file)
            const knownDependency = [...dependencies.values()].some(deps => deps.has(file))
            if (!knownDependency && (isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`))) return
            const matches = await glob(patterns, { cwd: base, absolute: true })
            const affected = new Set([...dependencies].filter(([, deps]) => deps.has(file)).map(([owner]) => owner))
            if (matches.some(match => resolve(match) === file)) affected.add(file)
            for (const owner of affected) await resync(owner)
          } catch (error) {
            const message = String(error)
            context.logger.error(message.includes(current) ? message : `${current}: ${message}`)
          }
        }
        const enqueue = (task: () => Promise<void>): Promise<void> => {
          const run = queue.then(task)
          queue = run.catch(() => {})
          return run
        }
        const onAdd = (file: string): Promise<void> => enqueue(() => onUpdate(resolve(file), true))
        const onChange = (file: string): Promise<void> => enqueue(() => onUpdate(resolve(file)))
        watcher.on('add', onAdd)
        watcher.on('change', onChange)
        const onUnlink = (path: string): Promise<void> => enqueue(async () => {
          const file = resolve(path)
          for (const [id, owner] of owners) if (owner === file) { context.store.delete(id); owners.delete(id) }
          dependencies.delete(file)
          await onUpdate(file, true)
        })
        watcher.on('unlink', onUnlink)
        cleanup = () => { watcher.off('add', onAdd); watcher.off('change', onChange); watcher.off('unlink', onUnlink) }
      }
    },
  }
}
