import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parse, compileStyle } from '@vue/compiler-sfc'

function listVueFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...listVueFiles(full))
    else if (entry.endsWith('.vue')) out.push(full)
  }
  return out.sort()
}

test('no <style scoped> block uses the broken :global(...) .x selector trap and all compile cleanly', () => {
  const files = listVueFiles('src')
  assert.ok(files.length > 0, 'expected Vue SFC files under src/')

  // In Vue 3 <style scoped>, writing `:global(A) .child` drops `.child` during
  // compilation and applies the declarations directly to `A` (e.g. [data-bs-theme="dark"]).
  const GLOBAL_TRAIL_RE = /:global\([^)]*\)\s*[.#[:a-zA-Z*>+~]/

  for (const file of files) {
    const src = readFileSync(file, 'utf8')
    const { descriptor, errors } = parse(src, { filename: file })
    assert.equal(errors.length, 0, `${file} failed to parse: ${errors.map(e => e.message).join('; ')}`)

    for (const [idx, style] of descriptor.styles.entries()) {
      if (!style.scoped) continue
      const stripped = style.content.replace(/\/\*[\s\S]*?\*\//g, '')
      assert.doesNotMatch(
        stripped,
        GLOBAL_TRAIL_RE,
        `${file} <style scoped> #${idx + 1} uses :global(...) followed by a selector (silently dropped by Vue scoped CSS)`
      )

      const compiled = compileStyle({
        source: style.content,
        filename: file,
        id: `data-v-guard${idx}`,
        scoped: true
      })
      assert.equal(
        compiled.errors.length,
        0,
        `${file} <style scoped> #${idx + 1} failed compileStyle: ${compiled.errors.map(e => String(e)).join('; ')}`
      )
    }
  }
})
