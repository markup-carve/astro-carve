import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'

it('builds direct Carve routes with layouts and schema-validated collection routes', () => {
  const root = mkdtempSync(join(tmpdir(), 'astro-carve-build-'))
  const packageRoot = fileURLToPath(new URL('..', import.meta.url))
  const put = (path: string, value: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), value) }
  try {
    symlinkSync(join(packageRoot, 'node_modules'), join(root, 'node_modules'), 'dir')
    put('package.json', '{"type":"module"}')
    put('astro.config.mjs', `import carve from ${JSON.stringify(pathToFileURL(join(packageRoot, 'dist/index.js')).href)}; export default { vite:{build:{assetsInlineLimit:0}}, integrations: [carve({pageExtensions:true})] };`)
    put('src/layouts/Page.astro', '---\nconst { title } = Astro.props;\n---\n<html><head><title>{title}</title></head><body><slot /></body></html>')
    put('src/pages/_partial.crv', '# Imported partial\n')
    put('src/pages/partial.astro', '---\nimport html from "./_partial.crv";\n---\n<div set:html={html} />')
    put('src/pages/direct.crv', '---\ntitle: Direct\nlayout: ../layouts/Page.astro\n---\n\n# Route content\n\n|= A |= B |\n| x | < |\n^ Route caption\n\n![Route image](../content/image.png)\n\nGenerated modules end with `export default html;`\n\n![Encoded route image](../content/my%20pic.png)\n')
    put('src/content/report.crv', '---\ntitle: Report\ntags: [one, two]\npubDate: 2026-10-03\n---\n\n# Collection content\n\n|= A |= B |\n| x | < |\n^ Collection caption\n\n{{ ../fragment.crv }}\n\n![Collection image](image.png)\n\n![Encoded collection image](my%20pic.png)\n\n![Public icon](/icon.ico)\n\n![Query image](image.png?v=1)\n')
    writeFileSync(join(root, 'src/content/image.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6aAAAAABJRU5ErkJggg==', 'base64'))
    writeFileSync(join(root, 'src/content/my pic.png'), readFileSync(join(root, 'src/content/image.png')))
    put('src/fragment.crv', 'Included passage.\n')
    put('src/content.config.ts', `import {defineCollection, z} from 'astro:content'; import {carveLoader} from ${JSON.stringify(pathToFileURL(join(packageRoot, 'dist/index.js')).href)}; export const collections = { reports: defineCollection({loader: carveLoader({base:'src/content'}), schema: z.object({ title:z.string(), tags:z.array(z.string()), pubDate:z.date() })}) };`)
    put('src/pages/reports/[...id].astro', '---\nimport {getCollection, render} from "astro:content";\nexport async function getStaticPaths(){ return (await getCollection("reports")).map(entry => ({params:{id:entry.id},props:{entry}})); }\nconst {entry}=Astro.props; const {Content}=await render(entry);\n---\n<html><body><h1>{entry.data.title}</h1><Content /></body></html>')
    execFileSync(process.execPath, [join(packageRoot, 'node_modules/astro', JSON.parse(readFileSync(join(packageRoot, 'node_modules/astro/package.json'), 'utf8')).bin.astro), 'build', '--root', root], { cwd: root, encoding:'utf8', timeout:120000, stdio:'pipe' })
    expect(readFileSync(join(root,'dist/partial/index.html'),'utf8')).toContain('Imported partial</h1>')
    const page = readFileSync(join(root, 'dist/direct/index.html'), 'utf8')
    expect(page).toMatch(/src="\/_astro\/[^\"]+\.png"/)
    expect(page).toContain('<title>Direct</title>')
    expect(page).toContain('export default html;')
    expect(page).toContain('alt="Encoded route image"')
    expect(page).toContain('Route content</h1>')
    expect(page).toContain('colspan="2"')
    expect(page).toContain('<caption>Route caption</caption>')
    const collection = readFileSync(join(root, 'dist/reports/report/index.html'), 'utf8')
    expect(collection).toContain('Collection content</h1>')
    expect(collection).toContain('<caption>Collection caption</caption>')
    expect(collection).toContain('Included passage.')
    expect(collection).toMatch(/src="\/_astro\/[^"]+\.(png|webp)"/)
    expect(collection.match(/alt="Collection image"/g)).toHaveLength(1)
    expect(collection).not.toContain('alt=""')
    expect(collection).toContain('src="/icon.ico"')
    expect(collection).toContain('src="image.png?v=1"')
    expect(collection).not.toContain('__ASTRO_IMAGE_')
    expect(collection).toContain('alt="Encoded collection image"')
  } finally { rmSync(root, { recursive:true, force:true }) }
}, 150000)

/** A project that lists the package as a dependency and has it in `node_modules`, so Astro loads it as an install. */
function installedProject(run: (site: { root: string; put(path: string, value: string): void; build(): string }) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'astro-carve-installed-'))
  const packageRoot = fileURLToPath(new URL('..', import.meta.url))
  const modules = join(packageRoot, 'node_modules')
  const put = (path: string, value: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), value) }
  const link = (name: string) => symlinkSync(join(modules, name), join(root, 'node_modules', name))
  try {
    mkdirSync(join(root, 'node_modules/@markup-carve'), { recursive: true })
    for (const name of readdirSync(modules)) if (name !== '@markup-carve' && !name.startsWith('.')) link(name)
    for (const name of readdirSync(join(modules, '@markup-carve'))) link(`@markup-carve/${name}`)
    for (const path of ['dist', 'package.json']) cpSync(join(packageRoot, path), join(root, 'node_modules/@markup-carve/astro-carve', path), { recursive: true })
    put('package.json', '{"type":"module","dependencies":{"astro":"*","@markup-carve/astro-carve":"*"}}')
    const astro = join(modules, 'astro')
    const bin = JSON.parse(readFileSync(join(astro, 'package.json'), 'utf8')).bin.astro
    run({ root, put, build: () => execFileSync(process.execPath, [join(astro, bin), 'build', '--root', root], { cwd: root, encoding: 'utf8', timeout: 120000, stdio: 'pipe' }) })
  } finally { rmSync(root, { recursive: true, force: true }) }
}

it('highlights pages and collection entries in a build', () => {
  installedProject(({ root, put, build }) => {
    put('astro.config.ts', 'import carve from "@markup-carve/astro-carve"; export default { integrations: [carve({ pageExtensions: true, highlight: true })] };')
    put('src/pages/direct.crv', '```js\nconst page = 1\n```\n')
    put('src/content/report.crv', '```js\nconst entry = 1\n```\n\n```carve\n= Heading\n```\n')
    put('src/content.config.ts', 'import { defineCollection } from "astro:content"; import { carveLoader } from "@markup-carve/astro-carve"; export const collections = { reports: defineCollection({ loader: carveLoader({ base: "src/content", highlight: true }) }) };')
    put('src/pages/report.astro', '---\nimport { getEntry, render } from "astro:content";\nconst { Content } = await render(await getEntry("reports", "report"));\n---\n<Content />')
    build()
    expect(readFileSync(join(root, 'dist/direct/index.html'), 'utf8')).toContain('<pre class="shiki github-dark"')
    const entry = readFileSync(join(root, 'dist/report/index.html'), 'utf8')
    expect(entry.match(/<pre class="shiki github-dark"/g)).toHaveLength(2)
  })
}, 150000)

it('names the page or import with broken YAML when a build stops', () => {
  installedProject(({ put, build }) => {
    const output = (): string => {
      try { return `built: ${build()}` } catch (error) { const { stdout, stderr } = error as { stdout: string; stderr: string }; return stdout + stderr }
    }
    put('astro.config.mjs', 'import carve from "@markup-carve/astro-carve"; export default { integrations: [carve({ pageExtensions: true })] };')
    put('src/pages/index.astro', '---\nimport html from "../broken-import.crv";\n---\n<div set:html={html} />')
    put('src/broken-import.crv', '---\ntitle: [open\n---\n\nText\n')
    expect(output()).toMatch(/broken-import\.crv: YAMLException/)
    put('src/broken-import.crv', 'Text\n')
    put('src/pages/broken-page.crv', '---\ntitle: [open\n---\n\nText\n')
    expect(output()).toMatch(/broken-page\.crv: YAMLException/)
  })
}, 300000)
