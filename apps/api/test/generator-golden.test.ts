import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { it } from 'node:test'
import { generateBriefing } from '../src/infrastructure/generator/generator-bridge.ts'

// Shared with the native Rust test: exercise the shipped WASM artifact as well
// as the source implementation. The observed August pair still matches Season 7;
// the December pair is a regression replay, not an independently observed game dump.
for (const [fixture, seed] of [
  ['briefing/2026-08-27', 32502],
  ['generator/season7-3562671059', 3562671059],
] as const) {
  it(`reproduces both complete Deep Dives for ${fixture}`, async () => {
    const expected: unknown = JSON.parse(
      await readFile(new URL(`../../../test/fixtures/${fixture}.json`, import.meta.url), 'utf8'),
    )

    assert.deepEqual(generateBriefing(seed), expected)
  })
}
