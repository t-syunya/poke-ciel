---
id: TASK-28
title: 参考画像をもとに対戦ワークスペースの視認性と操作導線を改善
status: In Progress
assignee: []
created_date: '2026-12-07T22:50:42Z'
labels: []
dependencies: []
ordinal: 28000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
<div><h3>目的</h3><p>PCIEL-31（完了済み）の後続。対戦画面で自分のパーティ、対面とHP、技・ダメージ、相手の推定と判明情報を見渡し、次の操作を選びやすくする。既存画面を実際に開き、情報のまとまり・視線の流れ・余白や強弱を見直してUIに反映する。</p><h3>参考画像と確認方法</h3><p>画像はあくまで参考。レイアウト・列数・配置・色・寸法・画素の一致は要求しない。画面幅と操作性に応じて自由に調整する。共有元 https://chatgpt.com/s/m_6b16826a12388191b0cdbb433715004e の公開プレビューJPEG（1200×630）。着手時に以下でローカルの画像を復元し、画像ビューアで実際に開く。表示できなければ完了扱いにしない。</p><pre>mkdir -p docs/design-references
git cat-file blob e884d7dc8fffff3fcc21a48e7bad0ee875854e77 &gt; docs/design-references/battle-workspace.jpg
shasum -a 256 docs/design-references/battle-workspace.jpg</pre><p>期待値 49fbe1fc158a99ebe78a0f74c188c39af047161127463aabe892870f70c3323d 。画像はレビュー用の参照資料として保持し、製品画面には配信しない。</p><h3>受入条件</h3><p>参考にした点と実画面で改善した点をBacklog.mdのタスクに記録する。デスクトップ・狭幅の実画面を確認しスクリーンショットを検証証跡にする。既存の操作・保存再開・キーボード操作、モック表示の区別と画像の利用条件を維持する。ブラウザ起動制限がある場合はホスト側の実画面で検証する。</p><h3>Automation</h3><p>Repository: https://github.com/t-syunya/poke-ciel</p></div>

<!-- loop-work-item:a4836357-aac8-4b6f-9391-44d957f29bdf -->
<!-- SECTION:DESCRIPTION:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 すべての受入条件を満たした
- [x] #2 必要なテストを追加・更新した
- [x] #3 テストが成功した
- [x] #4 適用可能なLint・型チェックが成功した
- [x] #5 セルフレビューを完了した
- [x] #6 関連する仕様書を更新した
- [x] #7 スコープ外の変更が含まれていない
<!-- DOD:END -->

## Implementation Notes（2026-12-08）

- 参考JPEGを指定blobから `docs/design-references/battle-workspace.jpg` に復元し、
  指定SHA-256との一致と画像ビューアでの表示を確認した。
- 参考にした点: 自分のパーティ、対面HP、技比較のまとまり、自分と相手の色付きラベル、
  判明情報を左・中央の下に置く構成。画素の一致は求めず既存操作を活用した。
- コードに反映した改善: 領域へのジャンプとフォーカス先、対面カードとHP数値の強調、
  計算・実際の入力・仮想の区切り、判明情報の下段配置、推定モックのバッジ強調。
  狭幅では判明情報を推定モックより先に表示する。
- 1440pxでは対面とHPを中央で比較でき、390pxでは対面カードが縦に並ぶ。領域リンクから判明情報にフォーカスでき、その下に推定モックが表示されることを実画面で確認した。
- `make check` と対戦E2E全8件が成功した。画面3枚と操作の確認結果は [TASK-28の検証記録](../../docs/TASK-28.md) に保存した。
- Retryでは取得済みorigin/mainとの差分をレビューし、既存実装とホスト証跡を保持した。
  参照JPEGのhashと3枚のスクリーンショットを画像ビューアで再確認し、native単体556件、
  関連単体73件、Lint・型チェックの成功を確認した。再検証の実行環境は同記録に追記した。
