# アーキテクチャ・データ設計

共通契約の具体化は[P00-14 ADR-027–031](P00-14.md)を参照。
放置対戦の期限とバックアップ一時領域の分離は同ADRを優先する。
以下のAPI・DDL・配置は設計であり製品実装済みではない。

## 論理構成

認証互換性のローカル試作は[P00-09](P00-09.md)を参照。Better Authの
DBセッションとアプリ承認状態を分離し、停止を各リクエストで判定する。
所有者条件をSQLへ含める。D1ではinteractive transactionを前提にせず、
複数更新の原子性はbatchで検証する。試作のテスト用password登録は製品へ接続しない。
実D1統合テストの実行結果と実OAuthの確認は文書中の未確認事項を参照。

React/Vite SPA(PWA) → Zustand(操作) / TanStack Query(サーバー取得) / Dexie(永続・未同期) → 計算Worker・推定Worker → 独立TSエンジン。Hono APIは認証・保存・同期・共有・統計配信のみ。Cloudflare Workers Static AssetsとAPIは同一オリジンを第一案、D1/R2へバインディング。計算をサーバーへ移さない。

```mermaid
flowchart TD
 UI[React UI] --> State[Zustand]
 UI --> Query[TanStack Query]
 State --> Local[Dexie / IndexedDB]
 State --> Calc[Calculation Worker]
 State --> Inf[Inference Worker]
 Inf --> Engine[Battle Engine]
 Calc --> Engine
 Engine --> Master[Master JSON]
 Inf --> Meta[Meta JSON]
 Local --> Sync[Revision Sync]
 Sync --> API[Hono API]
 Query --> API
 API --> DB[D1]
 API --> R2[R2]
 Jobs[GitHub Actions / Cron] --> R2
 Jobs --> DB
```

## モノレポ案（既存テンプレート優先）
```
apps/web/ (routes, features, components, stores, workers)
apps/api/ (routes, services, middleware, adapters)
packages/domain/
packages/battle-engine/ (stats, damage, modifiers, speed, probability, adapters/smogon, rulesets/champions)
packages/inference-engine/ (candidates, constraints, probability, observations, search, aggregation)
packages/pokemon-data/ (schemas, loaders, search, overrides, translations)
packages/meta-data/ (providers, schemas, normalizers, validators, snapshots)
packages/database/ (schema, migrations, repositories)
packages/sync/
packages/analytics/
jobs/update-master-data/ ; jobs/update-meta-data/ ; jobs/cleanup/
infra/ ; docs/ ; tests/ ; .github/workflows/
```
循環依存禁止、domain共通、engineはReact/Hono非依存、inference→engine、UIはアダプターAPI経由。補助候補: TanStack Router/Table、Recharts、React Hook Form、dnd-kit、Lucide、Resizable Panels、vite-plugin-pwa、Testing Library。採否・バージョンはPhase 00。

## 計算契約（概要、実装時Zod/TSで固定）
calculateStats, calculateDamage, calculateMoves, calculateMatchups, calculateSpeed, calculateKOChance, calculateBulk, validatePokemon。入力: attacker/defenderの個体＋状態スナップショット、moveId、field、context、rulesetId、dataVersion、engineVersion。出力: success/partial/unsupportedを判別可能なunion、実数ダメージ分布{damage,probability}、割合、KO確率、補正、警告、バージョン。unsupportedは数値なし。未知条件は仮定を明示。確率は正規化。命中/急所/連続等を条件付きと無条件で区別する詳細設計が必要。
Workerプロトコル: requestId、対象状態revision、calculate/infer/cancel、result/progress/error。探索の処理を分割し取消を受け付ける。古い結果は破棄。探索範囲・打切りを記録。

[P00-08](P00-08.md)の人工探索では上位→低採用率→未掲載を順に処理し、未探索件数と
打切り理由を返す。未探索を除外と扱わない。Node 2 Worker測定はブラウザの目標達成を
保証しない。製品では分割実行・取消・revision照合を統合して再測定する。

## 推定契約
Observation: id, battleId, targetPokemonId, type, payload, context(観測時点), reliability, enabled, expiresAt。ターンなし。damageはexact HP / rounded-hp-percent(before,after,full,fainted) / lower-bound / approximate range。criticalはtrue/false/unknown。個体識別は対戦内ID。前後の整数HP候補と乱数分布を照合。観測が同じイベント由来なら独立とみなさず重複尤度を避ける。持ち物消費・特性変化等は観測時点を区別する。環境周辺統計の未掲載候補をゼロ確率にしない。
InferenceResult: candidates, statRanges, fieldEstimates, observationIds/hash, contradictions, searchStatus/coverage, engine/data/ruleset/inference/meta versions, calculatedAt, expiresAt。範囲の各能力は同時成立とは限らない。近似重みを確率保証として扱わない。

## DB論理テーブル（18案、認証固有テーブルは別途）
| テーブル | 主な情報 |
|---|---|
| users / auth_identities / user_settings | 認証ID、承認、設定、Better Authに適合させる |
| pokemon_builds | id,user_id,species_id,nature_id,ability_id,item_id,stat_points JSON,moves JSON,name,memo, timestamps |
| teams / team_members | 所有者、形式・ルール・名前、slotとbuild参照 |
| battles | id,user_id,team_id nullable,team_name,format,regulation,status,result,end_reason,current_state JSON,versions,revision,tags,memo,started/finished_at |
| battle_pokemon | id,battle_id,side,slot,species_id,selection_status,選出順任意,build_snapshot JSON,revealed_info JSON |
| observations | id,battle_id,target_pokemon_id,type,payload/context JSON,reliability,enabled,expires_at |
| inference_results | battle_pokemon_id,result JSON,observation_hash,search_status,versions,expires_at |
| data_versions / meta_snapshots | version,source,format,season,regulation,observed/fetched_at,hash,R2 key |
| archived_pokemon_meta / battle_meta_refs | 内容ハッシュ・R2 key・参照期限（推定用途のみ7日） |
| groups / group_members | 単一グループ、所属、匿名集計同意 |
| team_shares / battle_shares | 所有者による明示的閲覧権限 |

最新状態JSONはactiveSlots own/opponent配列、pokemonStates、field、sides。状態ログなし。長期判明情報と一時推定は別領域にし、終了時には不要な最新状態を削減する案。PK/FK/unique(team,slot),(battle,side,slot)、owner制約、検索索引(user,started_at),(species,selection_status),(battle,target),(expires_at)等。具体DDLはPhase 00以降。IDはクライアント生成可能な衝突耐性IDを候補とする。

## 同期
UI即時→IndexedDBトランザクション→非同期送信→D1原子的更新。revision/If-Match、mutationId冪等性、編集リース/引継ぎの設計。古いrevision拒否、未同期データ保持、ユーザー解決。削除墓標や期限チェックで古い端末から期限切れデータを復活させない。Undo/Redoはローカルのみ。API候補 /api/auth, /users, /admin, /pokemon-builds, /teams, /battles, /sync, /meta, /analytics, /shares, /export, /import。認証と承認を別判定、所有権をサーバーで確認。

## R2と更新

[P00-06](P00-06.md)の結果より、Champions Battle Dataは周辺統計候補であり、
6能力配分以外の結合分布は未取得。欠損率を0にせず、未掲載候補を除外しない。
以下のmeta保持・配信は利用条件上の合理的キャッシュ範囲の確認を製品化条件とする。
帰属表示を行い、raw公開・bulk dump・恒久アーカイブは行わない。
更新失敗は旧正常版をstaleとし、初回失敗はunavailable。取得日時と集計日時を分離し、
利用不可・保持期限超過時には統計を無効化する。
master/versions/{version}/manifest.json等、master/latest.json、meta/versions/{version}/、meta/latest.json、archive/pokemon-meta/{hash}.json、engines/{version}/、regulations/。旧実行コードは信頼済みビルド・ハッシュ検証・互換性管理。R2原則非公開、認証API配信、バージョン付きキャッシュ、latest短期/再検証。更新は取得→正規化→検証→回帰→新キーへ配置→ハッシュ確認→ポインタ切替。旧正常版を保護。マスター全版保持、meta最新＋前正常版、参照分のみ別キーで7日。現行対戦参照は終了まで保護し、終了しないセッションの整理方針をPhase 00で決定。参照が残るデータを先に削除しない。

## 保持・削除
- 長期: 構築、選出、勝敗、判明技特性持ち物、メモ、タグ、旧計算/マスター/レギュレーション。通常削除30日ゴミ箱。
- 7日: 終了後の推定結果・観測条件・推定用環境参照。API閲覧/再同期/インポート時にも期限を確認、Cronで物理削除、ローカルも消去。バックアップ復元で期限切れを再削除。バックアップ媒体上の消去は保持期限に従う。
- 最新＋復旧1世代: 日次環境統計全体。過去推移なし。最新正常版は更新失敗中も維持。
- 一時: Worker探索・計算キャッシュ、Undo/Redo(終了時破棄)、仮想条件。エクスポートに期限切れデータを含めない。

## インフラ・運用
Terraform正本＋cf CLI（不足機能は検証後に互換手段をADR）、既存メインアカウント、環境別Workers/D1/R2/OAuth/Secrets。最小権限、秘密はGitに入れない、既存リソース変更禁止。GHA日次データ更新・CI/CD・定期バックアップ、Cron軽量清掃。PR自動マージ成功後main全体検証とデプロイ、失敗は公開停止。破壊的マイグレーションは別承認、後方互換を優先。Time Travel＋非公開定期バックアップ、復元時D1/R2整合性と削除期限検証。バックアップ日次7日/週次4週/月次3ヶ月は提案、費用検証後確定。Discord障害・復旧通知、ログの個人情報除外、CPU/容量/書込/読み取り/GHA費用監視。課金・初期本番構築は管理者承認。
