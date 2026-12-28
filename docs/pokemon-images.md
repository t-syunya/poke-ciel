# 対戦画面のポケモン画像（2026-12-09）

対面には PokéAPI Sprites の official-artwork、手持ちには Champions の icons を使用する。運営者の選択に基づき、利用者のブラウザが GitHub の固定URLから直接読み込む。画像の同梱と実行時の PokéAPI 呼び出しは行わない。

## 提供元の比較

いずれも無償で閲覧できる。無料取得、一括取得の可否、再配布の根拠はそれぞれ個別に評価する。

|提供元|収録範囲・表示適性|更新・出典と判断|
|---|---|---|
|[PokéAPI Sprites](https://github.com/PokeAPI/sprites)|世代、作品、用途別。下表の通常・特殊・メガ・リージョンは両系列で透過を確認。Champions 専用系列あり。|Git のコミットとファイルを固定可能。各系列の原典・作者を個別確認。全図鑑・全フォルムの画像充足は未確定。|
|[Pokémon Showdown](https://play.pokemonshowdown.com/sprites/)|世代別、正面・背面、アニメ、アイコン。対戦用に幅広いが、世代や制作元の混在に注意。|ZIP とディレクトリがあり取得しやすい。Showdown ID は照合の手掛かり。クライアントのライセンスから画像利用の範囲は判断できず、Champions との全件一致も未検証。|
|[Pokémon Database](https://pokemondb.net/sprites/garchomp)|全国図鑑から作品別に比較でき、通常とメガの目視照合に向く。作品によって欠損。|個別ページは直リンク時の指定コード・リンクバックと自前ホストの案内あり。安定した一括更新契約と権利者による許諾は未確認。|
|[Bulbagarden Archives](https://archives.bulbagarden.net/)|作品・フォルム別のファイル履歴や原典調査に向く。個別ファイルで画風・透明背景・サイズが異なる。|ファイルページごとの出所と権利表示を確認する必要があり、統一系列の同期には不向き。[著作権案内](https://archives.bulbagarden.net/wiki/Archives:Copyrights)|
|[The Complete Pokédex Dataset](https://github.com/cristobalmitchell/pokedex)|配布元公称1,025種・1,578フォームはデータの件数。画像の件数や Champions 対応率とは別。複数系列を収録。|Git と生成手順あり。データは CC BY-NC-SA 4.0、コードは MIT。第三者素材の条件を別掲し、原典への追跡がもう一段必要。[条件](https://github.com/cristobalmitchell/pokedex/blob/main/DATA_LICENSE.md)|
|[PokéSprite](https://msikma.github.io/pokesprite/)|統一感のあるボックス用ドット絵。サイトが明示する範囲は第8世代まで。小型表示の比較候補。|Git 管理。画像は Nintendo / Creatures / GAME FREAK、コード等は MIT と明記。新規 Champions フォルムの主軸には採用しにくい。|
|[公式図鑑](https://www.pokemon.com/us/pokedex)|公式の名称・姿の照合先。|画像の一括配布契約と再利用許諾を確認できず、配信元には選ばない。|

固定版の Git tree で各ディレクトリ直下の数値名の PNG を集計した。official-artwork は1,347件で、全国図鑑番号1〜1,025をすべて含む。Champions の icons は386件で、同範囲が253件、10,000以上のIDが133件。後者は全国図鑑全体をカバーしない。ファイルの存在だけでは現行ルールでの使用可否や画像とフォルムの対応までは確定しない。

## 64 CSS px での比較

現在の手持ち12枠と対面2枠はいずれも64px角。下表は候補PNGをメモリ上で64×64に縮小し、半透明の縁を除いた輪郭の幅×高さを測定した結果。元画像はイラスト475px角、アイコン128px角で、8枚とも透過領域がある。再現には固定版の `sprites/pokemon/{other/official-artwork,versions/generation-ix/champions/icons}/番号.png` を使い、Lanczos縮小後のアルファ値128以上の外接矩形を取る。[固定版](https://github.com/PokeAPI/sprites/tree/d7b009d97244ac1454f6ef44ed808ad5b9f8edab)

|フォルム（配布元ID）|イラスト|アイコン|
|---|---:|---:|
|ガブリアス（445）|56×58|62×62|
|メガガブリアス（10058）|58×42|62×60|
|ウォッシュロトム（10009）|58×45|44×26|
|アローラライチュウ（10100）|46×52|60×62|

メガガブリアスのアイコンは64pxの枠を広く使う一方、ウォッシュロトムは同じ系列でも高さ26pxに留まる。名前を常時併記する。4例の測定では色・輪郭だけで識別できるか、全種を収録しているかは判断できない。対象ルールのマスターを母集団にし、各フォルム×用途の有無を照合してから公開範囲を決める。

## 権利確認と配信

Pokémon Support はキャラクター・名称・デザインの使用依頼を審査できず、プロジェクトへの使用・関連付けを控えるよう求めている。非営利の表示やクレジット、配布リポジトリの MIT・CC0 等は画像の利用根拠にならない。ファン制作物でも原著作物の権利と制作者の条件が残る。この方式について権利者からの個別許諾は取得していない。サービスロゴは文字のままとし、非公式であることを画面に表示する。[Pokémon Support](https://support.pokemon.com/hc/en-us/articles/360000634094-Can-I-use-Pok%C3%A9mon-images-or-materials)

外部直リンクは保管・配信コストを抑えられるが、第三者へのアクセス情報送信、配布元の帯域負担、差し替え・停止・直リンク条件に依存する。画像は必要な枠から遅延読み込みし、参照元は送らない。GitHub には利用者のIPと画像パスが届く。Workers Static Assets による自前配信なら外部通信を省けるが、複製・再配布・撤回時の配信キャッシュ管理が必要になる。

## 台帳の更新と撤回

`apps/web/src/pokeApiSprites.json` に用途別の Showdown フォルムIDと PokéAPI の画像番号を登録する。`pokemonImages.ts` が固定コミットと用途のディレクトリを結合する。対戦データからURLを受け取らない。2026-12-09 に固定版の Git tree のPNG名、[PokéAPIの番号表](https://github.com/PokeAPI/pokeapi/blob/5787c890a4d0650e4c624bf1d17e5e7286b4500c/data/v2/csv/pokemon.csv)、[Showdownの図鑑](https://play.pokemonshowdown.com/data/pokedex.json)を照合し、イラスト1,335件・アイコン386件を登録した。図鑑番号が同じでもメガ・リージョン等の対応は個別に取る。イッカネズミは両データで基本形の扱いが異なるため、3びきと4ひきを別々に照合した。

個別撤回は対象用途の項目を削除し、提供元の一括停止は `enabled` を false にしてリリースする。差し替え時は次の固定版でファイルの有無とフォルムを再照合する。未登録・読込失敗時は名前と記号を表示する。GitHub 上の原本や既に端末が取得した画像は PokéCiel から削除できない。

対戦画面では、手持ち6枠と対面2枠の表示名を同じカタログ種族IDから解決し、画像も同じ種族IDを台帳へ照会する。対象を切り替えたときは画像要素をURL単位で差し替え、読込中も旧対象の画像を残さない。未登録・読込失敗時は同じ解決名と記号を表示する。
