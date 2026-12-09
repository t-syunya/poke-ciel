---
id: decision-1
title: フォルム別の画像台帳と未採用時の表示
date: '2026-12-09T01:04:53Z'
status: accepted
---
## Context

<!-- SECTION:CONTEXT:BEGIN -->
対戦画面には同じ図鑑番号の異なるフォルムが現れる。配布元と画像の権利者も異なる。
<!-- SECTION:CONTEXT:END -->

## Decision

<!-- SECTION:DECISION:BEGIN -->
ShowdownのフォルムIDと用途から PokéAPI Sprites の固定URLを引く。欠損時は名前と記号を表示する。比較と運用はdocs/pokemon-images.md参照。
<!-- SECTION:DECISION:END -->

## Consequences

<!-- SECTION:CONSEQUENCES:BEGIN -->
提供元を交換しても対戦モデルと画面の呼び出し方を維持できる。収録のないフォルムは名前で識別する。
<!-- SECTION:CONSEQUENCES:END -->
