import type { DocumentNode, FrontmatterNode } from '@markup-carve/carve'

/**
 * The page frontmatter: a block that opens on line 1, its attribute lines
 * included (C2-B-161, C2-B-233). A later typed block such as `---yaml` is
 * document metadata, not page data (C2-B-232).
 */
export function documentFrontmatter(children: DocumentNode['children']): FrontmatterNode | undefined {
  const first = children[0]
  return first?.type === 'frontmatter' && (first.pos === undefined || first.pos.startLine === 1) ? first : undefined
}
