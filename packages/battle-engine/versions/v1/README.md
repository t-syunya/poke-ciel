# M02 初版計算コード

`manifest.json` の `m02-v1` は初版として保存する版である。`battle-engine/src`
に8計算APIと依存コード、`domain/src` に初版の入力・結果契約を保存した。
現行の `packages/battle-engine/src` や `packages/domain/src` を参照しないため、
次版の計算変更から独立して初版を選べる。公開indexの追加APIではない。

保存したコードを変更して初版の期待値を更新しない。修正は次の版として実装する。
`manifest.json` のSHA-256はバイト単位の変更を検知する回帰用であり、コードの署名や
信頼できないコードの認証ではない。登録するfactoryは信頼済みの静的importに限る。

`tests/fixtures/engine-v1` に合成マスターと入力を保存し、
`tests/__snapshots__/battle-history.test.ts.snap` に全8 APIと急所分岐の完全な出力を保存する。
期待値は初版の回帰基準であり、実機精度の認定ではない。通常ダメージと能力値には
独立整数式の照合もある。マスターはM01の実際の `generate` 検証器で正規化してから
完全一致レジストリへ渡す。検証器はNode専用のため、ブラウザWorkerにはimportしない。

再現: `node --run test`。通常のVitest探索によりCIの `make check` にも含まれる。
期待値更新オプションを通常検証では使わない。初版を保存したこの時点で次版は存在せず、
次版公開時にもこの保存ケースの再生を継続する。製品のマスター配信・版登録・実機照合は
この合成回帰fixtureの対象外である。
