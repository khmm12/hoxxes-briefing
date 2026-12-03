# Season 7 generator evidence

## Extracted game settings

`season7-settings.json` is independent input extracted from Steam build
`27111607` (app `548430`, depot `548431`, manifest `8466834278379558959`).
It is not a snapshot of the Rust generator's output.

The source is `FSD/Content/Paks/FSD-WindowsNoEditor.pak`. `repak` 0.2.3 extracted
the `.uasset` / `.uexp` pairs, and `unreal_asset` 0.1.16 decoded them as UE 4.27:

- `Game/GameData/GD_DeepDives`: ordered Warning and Anomaly pools;
- `GameElements/DeepDives/Templates/DD_Normal` and `DD_Hard`: mission order,
  weights, duration/complexity restrictions, uniqueness and modifier counts;
- the 17 referenced `GameElements/Missions/Warnings/**/WRN_*` assets:
  forbidden Objectives and Anomalies.

Paths are relative to `FSD/Content/`. Objective soft references are normalized
to asset names; forbidden lists are sorted, while generation pool and template
order is retained. Mission tuples contain name, weight, allowed durations,
allowed complexities, once per Dive, once per pair. Count tuples contain
weight (as a decimal string), minimum and maximum.

`sourceSha256` hashes the 40 source files in lexicographic path order, feeding
each complete `FSD/Content/…` path, a NUL byte, then its raw file bytes. Game
binaries, Steam account metadata and credentials are not committed.

The exhaustive native test checks all 131,072 effective pair seeds against the
allowed mission profiles, modifier counts and forbidden combinations, confirms
that every allowed Warning and Anomaly occurs, and converts every result through
the facade. Pool order, weights and template uniqueness were also compared
directly with the pinned upstream source; the black-box sweep does not prove
those settings or the game's RNG implementation identical.

## Season 7 replay

`season7-3562671059.json` records the upgraded generator's output for the
official event endpoint's December 3, 2026 `SeedV2`. Both native Rust and the
committed WASM artifact must reproduce this complete pair, including High
Gravity on Elite Stage 1. This is a regression fixture, **not an independent
runtime observation**. Asset agreement does not prove every generated field
correct. Keep `BRIEFING_CONFIDENCE=unverified` for deployment until both actual
Deep Dives have been checked.

The High Gravity label, description and UI glyph also come from this build:
`WRN_HeavyImpact`, `Game/Text/MutatorDescriptions` (`W_HeavyImpact_Desc`), and
`UI/Art/Icons/Icons_MissionMap/Mismap_Warnings/MisMap_Mutator_HeavyImpact_Framed`.
The glyph is a monochrome vector trace with its outer warning frame removed.

Historical reports in `../briefing/` are not rewritten to match a new season.
The August 27 pair still matches and remains an observational regression anchor.
The September 3 pair no longer matches Season 7's Warning selection and remains
historical evidence and UI test data rather than a current-generator assertion.
