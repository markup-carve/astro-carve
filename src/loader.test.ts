import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { LoaderContext } from 'astro/loaders'
import { expect, it, vi } from 'vitest'
import { carveLoader } from './loader.js'

it('reloads includes, tracks id changes and deletions, and removes old watcher listeners', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-loader-'))
  const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
  const store = new Map<string, any>()
  const context = { config:{root:pathToFileURL(root + '/')}, store:{ get:(id:string)=>store.get(id), set:(entry:any)=>store.set(entry.id,entry), keys:()=>[...store.keys()],delete:(id:string)=>store.delete(id) }, watcher,
    parseData: vi.fn(async ({data}) => data), generateDigest: JSON.stringify,
    logger:{warn:vi.fn(),error:vi.fn()}, collection:'docs', meta:new Map() } as unknown as LoaderContext
  const change = async (event: string, path: string) => { for (const handler of watcher.listeners(event)) await handler(path) }
  try {
    writeFileSync(join(root,'page.crv'),'---\nslug: first\ntags: [one, two]\n---\n\n{{ part.txt }}\n')
    writeFileSync(join(root,'part.txt'),'First include')
    const loader = carveLoader({base:root})
    await loader.load(context)
    expect(store.get('first').data.tags).toEqual(['one','two'])
    expect(store.get('first').rendered.html).toContain('First include')
    writeFileSync(join(root,'part.txt'),'Changed include')
    await change('change',join(root,'part.txt'))
    expect(store.get('first').rendered.html).toContain('Changed include')
    rmSync(join(root,'part.txt'))
    await change('unlink',join(root,'part.txt'))
    expect(store.get('first').rendered.html).not.toContain('Changed include')
    writeFileSync(join(root,'part.txt'),'Restored include')
    await change('add',join(root,'part.txt'))
    expect(store.get('first').rendered.html).toContain('Restored include')
    writeFileSync(join(root,'page.crv'),'---\nslug: second\n---\n\nChanged page')
    await change('change',join(root,'page.crv'))
    expect(store.has('first')).toBe(false)
    expect(store.has('second')).toBe(true)
    await loader.load(context)
    expect(watcher.listenerCount('change')).toBe(1)
    rmSync(join(root,'page.crv'))
    await change('unlink',join(root,'page.crv'))
    expect(store.size).toBe(0)
  } finally { rmSync(root,{recursive:true,force:true}) }
})

it('refuses duplicate ids and propagates schema failures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-loader-schema-'))
  const context = { config:{root:pathToFileURL(root + '/')},store:{get:()=>undefined,set:()=>{},keys:()=>[],delete:()=>{}},generateDigest:JSON.stringify,
    parseData:async ({data}:any)=>data,logger:{warn:vi.fn()} } as unknown as LoaderContext
  try {
    writeFileSync(join(root,'one.crv'),'---\nslug: same\n---\n\nOne')
    writeFileSync(join(root,'two.crv'),'---\nslug: same\n---\n\nTwo')
    await expect(carveLoader({base:root}).load(context)).rejects.toThrow('Duplicate')
    context.parseData = async () => { throw new Error('schema rejected') }
    await expect(carveLoader({base:root,pattern:'one.crv'}).load(context)).rejects.toThrow('schema rejected')
    await expect(carveLoader({base:root,pattern:'../*.crv'}).load(context)).rejects.toThrow('within base')
  } finally { rmSync(root,{recursive:true,force:true}) }
})

function harness(root: string) {
  const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
  const store = new Map<string, any>()
  const context = { config: { root: pathToFileURL(root + '/') }, watcher,
    store: {
      // Astro skips an entry whose digest did not change.
      set: (entry: any) => { if (store.get(entry.id)?.digest !== entry.digest) store.set(entry.id, entry) },
      get: (id: string) => store.get(id), keys: () => [...store.keys()], delete: (id: string) => store.delete(id), addAssetImports: vi.fn(),
    },
    parseData: vi.fn(async ({ data }: any) => data), generateDigest: JSON.stringify,
    logger: { warn: vi.fn(), error: vi.fn() } }
  const change = (event: string, path: string) => Promise.all(watcher.listeners(event).map(handler => handler(path)))
  return { context, loaderContext: context as unknown as LoaderContext, store, change }
}

it('keeps the newest edit and a removal when an older validation finishes late', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-loader-order-'))
  const { context, loaderContext, store, change } = harness(root)
  const file = join(root, 'page.crv')
  const holdNext = () => {
    let release = () => {}
    let started = () => {}
    const start = new Promise<void>(done => { started = done })
    context.parseData.mockImplementationOnce(({ data }: any) => new Promise(done => { release = () => done(data); started() }))
    return { start, release: () => release() }
  }
  try {
    writeFileSync(file, 'First')
    const loader = carveLoader({ base: root })
    await loader.load(loaderContext)
    const slow = holdNext()
    writeFileSync(file, 'Old')
    const old = change('change', file)
    await slow.start
    writeFileSync(file, 'New')
    const latest = change('change', file)
    await new Promise(done => setTimeout(done, 50))
    slow.release()
    await Promise.all([old, latest])
    expect(store.get('page').body).toBe('New')

    const removed = holdNext()
    const edit = change('change', file)
    await removed.start
    rmSync(file)
    const unlink = change('unlink', file)
    await new Promise(done => setTimeout(done, 50))
    removed.release()
    await Promise.all([edit, unlink])
    expect(store.size).toBe(0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('follows a moved file and registers the images of unchanged entries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-loader-move-'))
  const { context, loaderContext, store } = harness(root)
  try {
    const source = '---\nslug: demo\n---\n\n![Photo](photo.png)\n'
    writeFileSync(join(root, 'doc.crv'), source)
    await carveLoader({ base: root }).load(loaderContext)
    expect(store.get('demo').filePath).toBe('doc.crv')
    rmSync(join(root, 'doc.crv'))
    writeFileSync(join(root, 'moved.crv'), source)
    await carveLoader({ base: root }).load(loaderContext)
    expect(store.get('demo').filePath).toBe('moved.crv')
    // Astro adds the images of schema fields to the stored entry itself.
    store.get('demo').assetImports.push('./cover.png')
    context.store.addAssetImports.mockClear()
    await carveLoader({ base: root }).load(loaderContext)
    expect(context.store.addAssetImports).toHaveBeenCalledWith(['./photo.png', './cover.png'], 'moved.crv')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('refreshes the other entries when one that shares the include is already gone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-loader-gone-'))
  const { context, loaderContext, store, change } = harness(root)
  try {
    for (const name of ['a.crv', 'b.crv']) writeFileSync(join(root, name), '{{ part.txt }}\n')
    writeFileSync(join(root, 'part.txt'), 'Before')
    await carveLoader({ base: root }).load(loaderContext)
    writeFileSync(join(root, 'part.txt'), 'After')
    rmSync(join(root, 'a.crv'))
    await change('change', join(root, 'part.txt'))
    await change('unlink', join(root, 'a.crv'))
    expect(context.logger.error).not.toHaveBeenCalled()
    expect([...store.keys()]).toEqual(['b'])
    expect(store.get('b').rendered.html).toContain('After')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('names the file a development error comes from', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-loader-error-'))
  const { context, loaderContext, change } = harness(root)
  try {
    writeFileSync(join(root, 'page.crv'), '{{ part.crv }}\n')
    writeFileSync(join(root, 'part.crv'), 'Part')
    await carveLoader({ base: root, pattern: 'page.crv' }).load(loaderContext)
    context.parseData.mockRejectedValueOnce(new Error('schema rejected'))
    await change('change', join(root, 'part.crv'))
    expect(context.logger.error).toHaveBeenCalledWith(`${join(root, 'page.crv')}: Error: schema rejected`)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.each([['title: [open', 'YAMLException: '], ['- one', 'TypeError: Carve frontmatter must be a mapping']])('starts the first load error for %j with the file', async (yaml, reason) => {
  const root = mkdtempSync(join(tmpdir(), 'carve-loader-first-'))
  const { context, loaderContext, change } = harness(root)
  const file = join(root, 'page.crv')
  try {
    writeFileSync(file, `---\n${yaml}\n---\n\nText`)
    const error: Error = await carveLoader({ base: root }).load(loaderContext).then(() => { throw new Error('loaded') }, error => error)
    expect(error.message.startsWith(`${file}: ${reason}`)).toBe(true)
    writeFileSync(file, 'Text')
    await carveLoader({ base: root }).load(loaderContext)
    writeFileSync(file, `---\n${yaml}\n---\n\nText`)
    await change('change', file)
    expect(context.logger.error).toHaveBeenCalledWith(error.message)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('keeps an Astro schema error of the first load as it is', async () => {
  const root = mkdtempSync(join(tmpdir(), 'carve-loader-astro-error-'))
  const { context, loaderContext } = harness(root)
  try {
    writeFileSync(join(root, 'page.crv'), 'Text')
    const rejected = Object.assign(new Error('schema rejected'), { type: 'AstroError', hint: 'See the schema' })
    context.parseData.mockRejectedValueOnce(rejected)
    await expect(carveLoader({ base: root }).load(loaderContext)).rejects.toBe(rejected)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it.each([['add', 'unlink'], ['unlink', 'add']])('keeps a moved entry when %s is reported before %s', async (...events) => {
  const root = mkdtempSync(join(tmpdir(), 'carve-loader-rename-'))
  const { context, loaderContext, store, change } = harness(root)
  const files: Record<string, string> = { unlink: join(root, 'doc.crv'), add: join(root, 'moved.crv') }
  try {
    writeFileSync(files.unlink!, '---\nslug: demo\n---\n\nText')
    await carveLoader({ base: root }).load(loaderContext)
    writeFileSync(files.add!, '---\nslug: demo\n---\n\nText')
    rmSync(files.unlink!)
    for (const event of events) await change(event, files[event]!)
    expect(context.logger.error).not.toHaveBeenCalled()
    expect(store.get('demo').filePath).toBe('moved.crv')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
