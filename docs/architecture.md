# アーキテクチャ・データ設計

M07の推定コアは、個別制約評価後の診断として観測時点の計算等価群を返す。
検証済み完全計算の分布、全能力値、種族・レベル・性格・技・特性・持ち物と
適用根拠が同じ場合に限り近似重みを合算する。元候補と個別根拠を保持し、
無観測・未検証・未対応・部分対応・不明条件では集約しない。
将来の状態の等価性を意味せず、探索省略や候補除外に使わない。
診断群はWorker応答・保存・製品表示に接続済み（[M07](M07.md)）。

M08の育成・構築支援は自由計算の検証済みM01 masterとM02-v2の版固定を使う。
`packages/planning` はブラウザの専用計算Workerで33配分、速度、最大6対6の
攻撃技、選出候補の同一対象への独立合算、タイプ補完を評価する。推定Workerとは分離する。
比較枠はM04の個体を自由計算経由で複製でき、登録個体・実際の対戦には書き込まない。
requestIdと世代を照合し、入力変更・版変更・終了でWorkerをterminateする。
満タンだけ配分変更後の最大HPへ追従し、損傷済みHPは保持、不整合を拒否する。
未対応の数値は抑止し、確定条件は分布端点で判定する。小さい配分の未対応を越えて
最小配分を断定しない。タイプ補完と仮想選出は事実の選出と分離する。
M06の最新環境は既存の認証済みAPIから必要種族だけを読み、出典/集計日/旧版/欠損を
仮定した型と並べる。統計の結合確率・自動候補除外・端末への新規保存は行わない。
入力上限、合算の仮定、再現と未検証範囲は [M08受入照合](M08.md) に記録する。

M05の開始時コピー作成は、最初に認証所有者とsession世代を固定する。
構築・カタログ・個体の各非同期読取後とコピー作成前に再照合し、途中の
ログアウト・所有者切替・同一所有者での再認証ではコピーを返さない。
呼出元の画面生存検査も維持し、読取途中で別所有者の後続読取を開始しない。

M05の開始前再検査では、個体側のルール指定に関係なく、対戦に固定した
`versions.rulesetId`で自軍の全開始時構築をM01のルール判定へ渡す。
空枠を除き、人数・重複個体・種族・持ち物・技・特性・配分の判定結果と理由を
そのまま返す。この判定は対戦と選出を変更せず、保存済み対戦の復元経路では再検査しない。
選出画面への接続は別作業で行う。

M05の自動同期は各周期で所有者別IndexedDBのeditorを読み直す。
認証後の回収は一覧照会前にも所有者と呼出元の生存を検査する。未認証・終了済みなら
IndexedDBを読まず、空一覧を回収成功として扱わない。照会完了後も同じ検査を行う。
開いた画面や認証時の一覧のsnapshotを送信原本にせず、別タブが確定した最新編集を送る。
読取失敗・保存行消失・ID不一致では画面の旧値へfallbackしない。
読取前後にsession世代・所有者・画面の生存を確認し、終了した画面から新規送信を開始しない。
編集中の画面・Undoは自動置換しない。古い画面の保存には引き続きsequence CASを要求する。
これは複数タブ間の完全な送信直列化ではなく、読取後に競合する書込には既存outbox/CASと
次の同期周期での最新意図の再読取を適用する。
同期原本の一覧・draft照会にも非同期境界があるため、作成・編集・一時情報終了の
要求直前にもeditorを再読取し、最初に読み取った実際の対戦と一致することを確認する。
照会中の編集・行消失・読取失敗・画面終了では要求を開始せず、次周期へ委ねる。
最終読取後と要求の間を別DBに跨ってロックするものではない。
照会した同期原本と値が一致して送信不要の場合も、同期済みを返す前にeditorを
再読取する。照会中の別タブ編集を古い値の一致で同期済みと表示しない。

M05の終了済み対戦は読み取り専用サマリーを表示する。勝敗・理由・メモ・タグ・終了日時と、
双方6枠の種族、選出と順序、開始時の技、判明技・特性・持ち物を長期保存値から表示する。
未確認と「なし」を区別し、カタログ取得失敗時は保存IDを表示する。計算用の仮定は補完しない。

M05の同期欄は対戦の保存操作を個体管理用の修正・再送操作へ渡さない。
対戦の比較内容を保持し、同じ開始時コピーの採用は対戦ワークスペースへ案内する。
同じ開始時コピーのtrash/restore競合は、editor採用後に保存操作を取り下げられる。
サーバー版がゴミ箱にある場合も、明示採用でeditorをsequence CAS保存してから、
同期原本をtrashedへ更新し競合要求を取り下げる。未終了の端末状態はUndoに保持し、
終了版の採用では履歴・仮想を破棄する。サーバーの復元要求は作らず自動同期を停止する。
保存失敗・比較後のoutbox変更・ログアウトでは要求を取り下げない。
開始時コピー不一致と404/410でサーバー版を取得できない競合は、明示した別IDへの
端末復旧で解消する。所有者別editorの同一transactionで元記録にrecoveredAsを付け、
履歴・仮想を保持した新しいeditorを保存する。元記録は削除せず読み取り専用にする。
自動同期と認証後回収はrecoveredAs付き元記録を送信しない。送信前再照合でも検査する。
その後sessionの比較token・世代・outbox照合を経て元要求だけを取り下げる。
新しいeditorは通常の回収・同期でrevision 0から作成する。DB間の原子性はなく、
途中失敗では元要求を残し、再比較後は同じ復旧先IDを使用する。復旧先の後続編集を
再コピーで上書きしない。長期保存値だけをコピーし、一時領域は参照もコピーもしない。
サーバーの開始時コピー検査・所有権検査は維持するため、参照元が更新・削除済みなら
新規コピーのクラウド作成も拒否され得る。端末復旧をクラウド保存成功とは表示しない。

データ管理は同期状態・競合比較・一時情報・保存済み構築編集を共通カードで表示する。
状態表示はログイン待ち、同期中、同期失敗、同期待ち、要確認、同期済みを区別し、
失敗時は端末の未同期データを保持したまま既存同期処理を再試行できる。
再試行中は操作を無効化し、同じ同期処理を重複実行しない。競合一覧は広幅で2列、
800px以下で1列にし、長い日本語や識別子を各カード内で折り返す。

M05の端末editorの通常保存は、保存済みrevisionからの前進・巻戻しを拒否する。
サーバーの版はローカル操作やUndoの成果ではなく、明示採用のadopt経路だけで更新する。
この検査はsequence CASと同じIDB transactionで行い、拒否時には保存行を変更しない。
初回のクラウド読込は保存済みeditorがないため、取得済みrevisionで新規保存できる。

M05の保存済み編集は、応答消失後も同じmutation ID・payload・リースを再送する。
対戦専用session単体でwire bytesの一致と成功時だけのoutbox解消を検査する。
ページ再読込を挟むIndexedDB復元のPlaywright試験も追加した。
通常ホストの対戦E2E・実D1成功記録とネイティブ検証の区別はdocs/M05.md冒頭を参照。
mock receiptの成功を実サーバーの冪等性・実ブラウザ成功と扱わない。

M05の長期対戦復元と一時情報の保持期限は独立する。別SQLite接続による製品store結合試験で、
終了後7日の直前/期限ちょうど、CASによる一時payload削除、長期対戦のゴミ箱復元後も
期限切れenvelopeが復活しないことを検査する。実D1/ブラウザ結合の代替とはしない。

M05の現在の特性・持ち物は、実際と仮想それぞれの手動状態から編集する。
現在の持ち物なしと不明を区別し、現在値の編集で開始時構築・長期判明情報を変更しない。
不明へ戻すと計算は判明値・仮定を参照する。実際の変更はUndo/Redo対象、仮想は独立下書きとする。

M05のHPゲージは正確HPと割合HPを別の単位で扱う。割合ゲージは最大HP不明でも
0〜100%を手動編集でき、rounded-percentのまま保存する。最大HPへ換算せず、
満タン/瀕死も自動判定しない。実際と仮想はそれぞれの編集先だけを更新する。

M05の端末復元は、認証所有者別IndexedDBの対戦一覧からも開始できる。
開始日時順の一覧選択は構築IDを解除し、既存editorの履歴・仮想をそのまま読み込む。
一覧取得では保存行とクラウドを更新しない。技一覧の全習得技展開は判明技との
和集合とし、カタログ未収録の判明技も未対応として残す。

M05の編集競合は対戦ワークスペースから端末最新状態とサーバー版を明示比較して再送する。
再送前に所有者別editorのsequenceを再照合し、別タブの変更後は再比較を求める。
開始時コピー不一致と終了済みサーバーは拒否し、既存CAS・リース・新規mutationIdを使う。
Undo/Redoと仮想状態は変更せず、後続の端末編集は応答後の同期で送信する。
未終了の端末対戦には同じ開始時コピーのサーバー版を明示採用できる。
採用時はeditorをsequence CASで先に保存し、競合outboxを既存transactionで撤回する。
両DBを跨ぐ原子性はない。途中停止では採用済みeditorと未解消outboxを保持して再比較を求め、
旧editorの自動再送を防ぐ。未終了の採用はUndoと互換な仮想を保持し、終了版は履歴・仮想を破棄する。
同じ開始時コピーのcreate競合も明示採用できる。作成要求のedit再送は許可しない。
終了済み端末にも同じ開始時コピーの終了済みサーバー版を採用できる。
この採用では履歴・仮想を作らず、未終了版への復帰は拒否する。通常の終了後編集は禁止を維持する。
端末保存には通常saveと別のadoptを使い、同じIDB transaction内でsequenceと
保存済みeditorから導出した採用後editor全体を照合する。終了結果同士の採用も
この経路に限り保存でき、履歴改変や通常編集の迂回は拒否する。
採用保存の失敗時は元editorと比較を保持し、採用操作全体を再試行する。
通常編集用candidateには変換せず、再試行でもsessionの比較検証とoutbox解消を経由する。
競合画面は `battleConflictActions` で開始時コピー・終了状態・サーバー資源ID/版を
検査し、実行できない採用・再送を無効にして理由を表示する。サーバー終了時は
採用のみ、端末のみ終了時は編集競合の終了結果再送のみを許可する。
画面の可否判定は権限付与ではなく、実行時のsession比較token・世代・outbox・
editor sequence CAS検証を置き換えない。
trash/restore競合もoperationを保持して対戦ワークスペースで比較する。
同じ開始時コピーのサーバー版の明示採用で保存操作を取り下げられる。
保存操作を編集要求へ変換して再送しない。採用順序・sequence CAS・終了制約は編集競合と共通。
異なる開始時コピーのcreate競合、サーバー版消失時は上記の別ID復旧を選べる（docs/M05.md）。
create競合のサーバー照会・状態照会が404/410の場合も比較結果にoperationを保持する。
消失した作成要求を編集競合として表示せず、採用・編集再送は拒否して端末原本を保持する。

M06の永続参照は種族object保存の待機後にも、M03所有者・revision・元日時と
元の参照期限を照合してから挿入する。待機中の編集・期限到達では在庫を追加せず、
未参照objectは通常清掃へ委ねる。挿入後の復元時にも権威を照合する。
SQLとM03を跨ぐ原子性や媒体履歴の期限保証を提供するものではない。

新規一時情報の送信は所有者別のpayloadを含まないledgerで制御する。
enqueue前に要求全体のhashとready、POST前にunknownを永続化する。
unknownまたはledgerなしの旧createは再送・比較・保存payloadの表示を拒否する。
確定拒否だけが既存拒否記録へ置き換わり、明示比較・採用を許可する。
不正ACKや切断時の原本は既存の本人による明示破棄/CAS経路まで保持する。
表示直前にはcacheとoutboxを同一snapshotで再照合し、照会中の別接続の更新を拒否する。
編集/終了の同一wire再送、配信用一時媒体の有効化拒否は維持する。
今回の検証と未確認事項は[M03再照合](M03-current-validation.md)冒頭を参照。

一時端末キャッシュ/outboxの期限処理は、ローカル期限で候補を抽出し、
payloadなしのサーバー終端情報とrevisionを照合してから同一IDB transactionで削除する。
書込時に両原本の完全一致を再検査し、create・旧形式・通信失敗・競合では保持する。
`temporary-local.mjs` のflushPendingに接続する。開いている一時storeは未同期0件でも
認証済みtickからretireCachedを呼び、キー列挙と終端照合だけを行う。再送は行わない。
再起動後の未開封storeも、認証確認後の未同期0件tickで短命の保守接続を開く。
編集用接続と分離し、世代が変わったopen完了は清掃せず閉じる。要求前後にも世代を照合し、
401/403でsessionを隠す。成功・失敗の双方で保守接続を閉じ、自動再送は行わない。
offline保持、
旧形式/createと媒体履歴の保証は残る。詳細と検証は
[M03端末保持](M03-retention-validation.md)を参照。

CDのローカルホスト入口は `scripts/deploy/host.mjs`。ホスト起動時に固定した
保護機構/transportから環境・SHA・run IDに束縛した権限を取得し、
`publishTerraformRelease` の承認/成果物検証・staging・保存plan・最終main照合へ接続する。
呼出者が渡せるのは対象の3項目のみ。承認証跡や公開adapterは受け取らない。
ホスト保護機構は環境保護と分散排他を提供し、applyでleaseを原子的に照合する責務を持つ。
repo内のSetはlease解放までのプロセス内直列化だけを行う。解放ACKを要求し、
適用応答不明時の自動再試行・rollback・traffic再開は行わない。
実ホストの外部transport/保護機構の設定と本番公開は別承認であり、今回は合成adapterによる
3環境のディスクstaging統合試験のみ。実Terraform applyを実行しない。

配信用Workerのdefault exportは `createDeploymentWorker` を使う。
物理媒体の履歴消去を保証するadapterが未実装のため、一時APIの全methodと
一時cleanup cronをstorageアクセス前に拒否する。環境変数の確認済み申告では
有効化できない。長期API・Assetsと明示した長期backupの既存policy検査は維持する。
ローカルの `createApi` / `createWorker` は独立一時DBの統合試験に使えるが、
配信のdefault exportとして使わない。これは未確認媒体の有効化防止であり、
端末の全保存面の期限消去や実媒体消去を実装済みとするものではない。

PWAの待機版監視はinstallingとwaitingの両Workerを追跡する。installerなしで
再起動した画面も、待機版の状態変更で適用可否を再検査する。状態変更とupdatefoundで
現在のWorker集合に監視を付け替え、旧Worker・停止後の通知と二重監視を防ぐ。
この監視は表示の更新だけを担い、更新同意・outbox・対戦・他タブの検査は既存経路に従う。

旧版shellのローカル組立は `scripts/pwa/stage-legacy-shell.mjs` で行う。
信頼済みで組立中に変更されない公開archiveを入力とし、原本を変更せず、
新規ディレクトリへ生成SW・manifest/iconを添えて保存する。既存出力やsymlinkを
拒否し、書込失敗時は途中出力を残す。成功応答前の出力を配信してはならない。
配信adapter、旧版UIの更新同意・outbox保護、実ブラウザの往復試験は別の残件である。

一時createが期限切れ行または墓標と競合した場合、所有者限定のretirement APIは
payloadを取得せず終了metadataだけを返す。正確な原要求の409拒否とこのmetadataを
確認した利用者の明示操作で、端末のcache/outboxを同一transactionから撤回できる。
確認tokenは要求/cacheのhashと終了metadataだけを保持する。確認後もサーバー状態、
cache、原要求、取消しを再検査し、不一致では原本を保持する。サーバーの対戦は編集しない。
通常GETの404や応答不明は終了状態の採用根拠にならず、期限切れpayloadを比較表示しない。
通常の保留要求破棄はcacheを保持し、終了状態の採用とは区別する。

一時同期の競合でサーバー版を採用する際は、cache保存とoutbox撤回のcommit後に
永続cacheを再読取する。別接続による新版・墓標・未知版・消失を検出したら成功を
返さず、期限とcloseも再検査する。撤回済み要求は復活させず、サーバーへ再送しない。
最終読取後の分散排他は保証しない。読取失敗と撤回commit失敗は区別する。

PWAはService Workerを `updateViaCache: none` で登録する。接続復帰と画面の
再表示時、onlineかつvisibleなら `registration.update()` で公開版を再確認する。
処理中のイベントは一回の保留確認にまとめ、成功・失敗の完了後に再確認する。
完了時にoffline・非表示・監視停止なら保留確認を行わない。
イベントなしの失敗は自動再試行せず、現在の画面を維持して次の復帰を待つ。
アンマウント時は監視を解除し、遅延完了から新しい確認を開始しない。
更新の発見と適用は別であり、この確認からactivate-approvedは送らない。
既存の対戦・outbox・他タブ・Web Locksによる適用条件を維持する。
これは通常経路で旧buildへ戻れることや未同期データ保持の往復検証の代替ではない。

一時同期の競合比較を閉じると、表示controllerのhideからsessionを経由して
保存層の比較tokenと準備中の世代を同期的に失効する。非表示・期限到達・
選択変更・アンマウントも同じ経路を使う。DB open待機中のキャンセルはsessionが
照合し、遅れて比較を開始しない。比較準備・再保存・サーバー版採用が権威取得や
IDB読取を待っている場合も既存のtoken照合で拒否する。原要求・cacheは保持し、
再操作には新たな比較を必要とする。失効自体は保存領域openや通信を開始しない。
すでにcommit済みの操作を取り消すものではない。
通常表示への再読込と新しい比較の開始でも古い比較確認を同期的に失効する。
比較応答の検証失敗では現在の表示世代だけを失効し、古い非同期処理から別世代の
確認を取り消さない。採用・再保存のwrite開始では操作用tokenを維持する。
writeの入力検査または実行が失敗した場合は、現在の世代の比較tokenを失効し、
内部の比較snapshotも除去する。通信結果不明の原要求は保存層に保持し、
再操作には新たな比較を要する。古い世代の失敗では新しい確認を失効しない。

一時同期の競合比較は、原本・最新版のhash計算後にも編集payload固有の期限を
再検査する。比較snapshotとtokenを発行する時点で期限丁度・超過なら拒否し、
cache・outbox原本・サーバーrevisionを保持する。元envelopeが有効であっても
期限切れpayloadの比較表示を許可しない。時計後退時も単調時計の経過を適用する。
hash計算後には永続outboxも再読取し、別接続による要求の置換・撤回があれば
比較snapshotとtokenを発行しない。再読取待機後にも期限と比較世代を検査する。
これは読取完了後の他接続の変更を排他する保証ではなく、採用・再保存時の
transaction内の原本照合も引き続き必要とする。

一時編集の再送は権威GETの待機後、POST直前にも編集payload固有のexpiresAtを
検査する。元envelopeの有効期限だけでは送信を許可しない。期限丁度・超過では
送信せず、同じmutationIdを含むoutbox原本とcacheを保持する。時計後退中も
接続内の単調時計で期限を進める。createは既存のvalidateCreateで同じ再検査を行う。

一時編集の新規outbox保存は、IDBの読取待機後にも権威の書込期限と編集payload
固有のexpiresAtを検査する。待機中にpayloadが期限へ到達した場合はtransactionを
abortし、既存cacheと他の未送信要求を保持する。時計後退時も接続内の単調時計で
経過時間を加算する。これは期限切れ保存行の清掃や媒体消去を代行しない。

一時同期の競合比較は、保存済み要求を同じwireで再送してから行う。成功応答なら
通常のack処理へ戻り、通信断や任意の409だけでは競合解決を許可しない。
製品APIの409/temporary_conflictと、編集元より進んだ権威revisionを確認した
edit/finishだけに、編集元・端末要求・最新版の比較snapshotを渡す。create衝突は
既存対戦へのeditに変換しない。比較tokenと原本/権威のSHA-256だけを当該DB接続の
メモリに保持し、再保存時に再読取して照合する。生payloadの比較用コピーを残さない。
再保存の権威取得・hash計算・IDB待機中に別の比較が開始された場合も、比較の
同一性を更新前とtransaction内で再検査し、古いtokenによる要求の置換を拒否する。
比較取得自体にも接続内の世代を割り当てる。後から開始した比較が成功・失敗の
どちらで終わっても、先に開始した比較の遅延応答はtokenを発行しない。
これにより遅い旧比較が新しい比較を上書きしたり、失敗後に復活したりしない。

明示的な再保存はtoken・所有者・権威の完全一致・元要求の表示期限・最新版の
未終了30日期限・payload固有期限を検査し、IDB transaction内でも期限と原本を
照合して、新しいmutationId/baseRevisionの要求を原子的に保存する。
送信はcommit後だけに行う。commit失敗では旧要求を保持し、送信結果不明では
新要求を保持して同じwireで再送する。比較後の他端末更新は再確認を要求する。
比較の表示はPWA更新lockの対象であり、権威変更・期限・offline・画面非表示で
破棄する。元envelopeと端末payloadの独自期限も表示時に検査する。
任意の破棄/サーバー版採用、create衝突の解決、期限切れ/不正行の清掃は本経路に
含めない。これは全保存面の保持・消去やPWA切戻しの完成を意味しない。

PWAの公開shell/asset読取はcache優先とし、Cache Storageの読取例外や旧世代の
publication破損・cache欠落では同一requestをnetworkへ渡す。network失敗はそのまま
呼出元へ伝え、再帰的な再試行を行わない。読取障害でcacheの修復・世代変更をしない。
cacheに非成功応答が残る場合も同じfallbackを使う。navigation、現行asset、前世代assetの
いずれも成功応答だけを採用し、networkの非成功応答はそのまま返す。保存済み応答は
書き換えず、offline時には保存済みエラーで代替せずnetwork失敗を伝える。
APIと非公開pathは従来どおりService Workerでcache取得しない。activation時の
完全性検査は引き続き失敗を拒否し、読取用fallbackを公開判定には適用しない。

一時情報の新規編集・終了要求は、権威取得後とIndexedDB outbox読取成功時の双方で
未終了30日の書込期限を検査する。別タブのtransaction待機中に期限へ達した場合も
新しい要求を保存しない。終了後7日（未終了は30日+7日）の表示期限と区別する。
既存cacheと未送信要求は保持し、応答不明の要求の同一wire再送経路は変更しない。

保存済み推定結果は未終了かつ権威照合済みの一時情報画面からJSONで編集する。
新規保存と同じ共通schema検査でsnapshotを作り、成功時だけ既存の
TemporaryView.editと所有者別永続outboxへ渡す。不正入力では表示と下書きを保持する。
下書きはPWA更新lockの対象とする。outbox永続化前の失敗や権威照合の失敗・変更では、
送信権限を失効させて下書きを保持する。同じrevisionを再確認できれば編集を再開する。
新規入力はoutbox永続化後に消去し、以後の通信失敗は保存済み要求を再送する。
表示期限・offline・非表示では下書きを破棄する。
保存操作は再計算や推定Workerの実行を意味しない。権威metadataはサーバーが管理する。

観測編集の現在HPは両側それぞれ未確認nullと確認済みのHP契約を区別する。
変化前後HPとは独立して入力し、仮想個体や満タン/瀕死を自動変更しない。
不正な現在HP下書きは保存を止める。未確認へ戻す操作は下書きを初期化する。
既存TemporaryViewの入力snapshot・期限判定とSyncSessionの永続outboxを使う。

M03のPWA更新判定では、構築outboxに加えて検証済み所有者の一時DBの
outbox全行数を毎回readonly transactionで再取得する。一時画面を開いていない
再起動直後も対象とし、期限切れ・未知版・破損行を未解決として保持する。
読取失敗や不正件数ではreadyを発行せず、遅延応答はsession世代を照合する。
件数確認用接続は成否にかかわらず閉じる。この照合は一時情報の送信や削除を行わず、
編集/終了UI・自動flush・競合解決の接続とは区別する。

共通契約の具体化は[P00-14 ADR-027–031](P00-14.md)を参照。
放置対戦の期限とバックアップ一時領域の分離は同ADRを優先する。
以下のAPI・DDL・配置は設計であり製品一式の実装完了を示さない。
製品API・新規migration・同期adapter・PWAの実装済み部分と未完了条件は
[M03の承認後記録](M03.md#承認後の再試行2026-12-02)を参照。

一時情報の同期済み端末cache adapterは `packages/sync/src/temporary-local.mjs`。
所有者別の独立IndexedDBを使い、表示用readの都度、既存一時APIの権威envelopeを
no-storeで再取得し完全一致を要求する。通信不能時や期限到達時には返さず、
期限のない旧長期DBの一時payloadを補完・移行しない。refreshはIDB transaction内で
新revision/未知形式を保護し、遅れた応答による上書きを拒否する。
接続内では壁時計の最大値に加え単調時計の経過時間を使い、壁時計後退中も
保持期限までの時間を進める。初回sampleより前の経過時間は加算せず、単調時計の
後退・非有限値や安全整数範囲外の時刻は拒否する。
認証失効とcloseは進行中処理を失効する。
同DBのversion 2は既存envelopesを変更せずoutboxを追加する。
adapterのenqueueは権威照合済みの未終了対戦に対するedit/finishを一対戦一件で保存し、
既存の未送信要求を置換しない。flushは元のmutationId・baseRevision・payloadを保持して
一時sync APIへ再送する。enqueueとflushの双方で同じJSON符号化処理を使い、
UTF-8で64KiBを超える要求は拒否する。再open後の保存済み要求も権威取得の通信前に
上限を検査し、拒否時には原本を保持する。
元envelopeの期限と最新権威を通信前に検査し、応答のID・revisionと
再取得した権威の確認後に、同じIDB transactionでcache投影とoutbox削除をcommitする。
応答消失・409・不正応答・commit abortでは要求を保持し、時刻・冪等キーを補完しない。
並行refreshの新revision・墓標・未知形式の原本を上書きしない。
SyncSessionのsaveTemporaryはedit/finishを永続化してflushし、retryTemporaryは
保存済み要求だけを再送する。共通編集lockでtickと同時書込を排除し、通信前に
PWA更新許可を取り消す。入力はDB接続前にsnapshotし、各await後の世代検査で
logout後の送信とready発行を拒否する。失敗時は元要求を保持し更新許可を戻さない。
画面操作・自動flush・競合解決は未接続である。画面への接続時には
再open後も一時outboxを更新許可判定に含めること、作成・競合解決・期限消去を実装することが必要。
`SyncSession.loadTemporary` は認証確認済みの所有者でこのcacheを遅延openし、
権威APIからrefreshしたenvelopeを再検査して凍結snapshotで返す。同時openを共有し、
hideはcacheをcloseする。旧世代のopen・読取・401/403は新世代へ作用しない。
open失敗は再試行可能。
`TemporaryInfo` は認証確認済みready時だけ表示し、このsession経由で一時情報を開く。
表示中は250ms間隔で共通契約の期限を確認し、5秒間隔で権威APIを再照合する。
再照合中/失敗、offline/pagehide/非表示、session失効ではpayloadを隠す。
offlineや画面非表示からの復帰は利用者の再確認を必要とする。
`TemporaryView` は単調時計の経過分と壁時計の最大値を使い、時計後退で表示期限を
延長しない。要求世代を照合し、hide後や別要求より遅れた応答で表示を戻さない。
表示側も初回sampleを起点とし、文書起動から初回表示までの経過を加算しない。
端数を保持して期限を検査し、負値・非有限値・後退した単調時計と累積時刻の
安全整数範囲超過は表示拒否とする。
controllerはsessionごとに保持し、closeや対戦の選び直しで時刻の最大値をリセットしない。
session変更時には旧controllerの要求を失効させて交換する。
タイマーは実行可能時の検査であり、ブラウザ停止中の物理消去保証ではない。
サーバー側の変更/失効検知には再照合間隔がある。一時outbox・媒体清掃は未接続。

長期DBの隔離復元後は `verifyRestoredTombstones` で復元先の実行時metadataと
現行DBの最新墓標を再照合できる。これは読取り専用の管理関数で、切替や排他は行わない。
archiveに存在しなかったIDも含め、現行の全墓標が復元先に完全一致で残ることを要求する。
D1のbackup読取・隔離復元batch・復元先と現行墓標の読取は、全statementの
`success: true` とresults配列を必須とする。欠落応答・疎配列・曖昧な成功値を
復旧根拠として扱わず、保存・復元完了報告・切替を停止する。復元batchの応答が
不明でも実書込みが未実行とは限らないため、自動rollbackや再開は行わない。
欠落は新世代からの再復元が必要であり、墓標を捨てて旧端末の再作成を許可しない。
運用側は両DBの書込み停止を切替完了まで維持する必要がある。詳細と制限は
[バックアップ手順](../packages/database/BACKUP.md)を参照。製品切替経路への接続は未完了。

長期backupはテーブル許可リストに加え、resourcesの長期資源契約（build・個体・
ボックス・パーティ・対戦）、冪等記録の互換mutation/長期payload契約・trash/restore形式と
成功応答を検査する。未知形式や旧一時情報を含む世代は
保存・隔離復元・世代清掃前に全体を拒否する。既存DBやarchiveを自動修正しない。
これは新たな媒体への流入防止であり、既存媒体の期限消去を完了するものではない。

長期構築用IndexedDBのstate/outboxは `pokemonId` または `battleId` を持つpayloadを
原本のまま隔離する。旧判明情報・一時envelope・不正な混在payloadも対象とする。
stateは全statusについてqueue読取り前に検査し、outboxはbatch全体を送信前に検査する。
読取・enqueue・競合置換・応答保存・PWA更新許可を停止し、自動補完・移行・削除はしない。
別タブからの旧形式挿入もtransaction内で再検査する。権威metadataのない一時情報を
長期構築用queueで扱わないための遮断であり、一時情報の端末保存・offline期限適用や
冪等同期の実装ではない。既存媒体に保持されたbytesの期限消去は別途必要である。

製品Workerは `DATABASE_MAINTENANCE="true"` のとき、新規API要求を認証処理前に
503/no-store/Retry-Afterで拒否し、定期バックアップと一時DB清掃も開始しない。
不正な設定値は停止として扱う。省略または厳密な `"false"` の場合だけ通常処理する。
停止設定は判定ごとに一度だけ読み取り、読取り例外も停止として扱う。
APIには内部例外を含まない503を返し、定期入口は `database_maintenance` で拒否する。
静的Assetsは提供を継続する。`databaseMaintenance` のboolean設定はhash検証済み成果物から
Terraformの `database_maintenance` へ引き継ぐ。既定は無効で、今回実適用は行っていない。
これは新規処理の受付停止であり、開始済み要求・旧Worker版の排出や分散排他ではない。
管理用 `packages/database/src/cutover.mjs` は、両DBの停止→排出→停止確認→
墓標再照合→停止再確認→切替→再開の順序を接続する。保護ホストが渡すfenceの
全応答は厳密なtrueを必須とし、失敗後に自動再開・rollbackしない。
同環境の並行実行はfence解放完了まで拒否し、解放の失敗も報告する。
既存の照合関数を直接使うため、復元後・排出中に確定した削除も切替前に検出する。
実際の停止、全書込み元の排出、物理DBの同定、分散排他、切替時のfence有効性の
原子的検査は保護ホストの責務であり、そのadapterは未実装。自動実行経路やHTTP入口は
追加しない。関数のローカル検証を実切替の承認・保証として扱わない。

## 論理構成

同期の破損payload照合では、JSON変換で情報が失われるIndexedDB値を同一編集と
判定しない。NaN/Infinity、負のゼロ、undefined、Map/Set/Date、疎配列、循環参照は
書換えずに拒否する。通常のJSONとして表現できる破損編集は、原本が一致するときだけ
従来のblocked経路で保持する。この検査は読取りのstate/outbox対応照合にも適用し、
不明な保存内容を未同期0件の根拠にしない。

PWAの協調版は起動前にorigin共通のWeb Locks共有lockを保持する。
製品画面の待機版検出は登録直後とinstallerのstatechangeで再確認する。
待機版がなくなった場合は画面のWorker参照と適用ボタンも解除し、古い待機版を
適用対象に残さない。後続の待機版が検出された場合は再表示する。
updatefoundでinstallerが置き換わった場合と画面終了時は、旧installerの
statechange監視を解除する。失敗した旧版の遅延イベントから画面を更新しない。
同じ画面の並行起動は取得中のPromiseを共有し、共有lockを一つだけ保持する。
起動待機中のcloseは取得の完了を待って解放し、取得失敗後は次の起動で再試行する。
並行closeは解放処理を共有する。解放中のstartは完了を待って共有lockを再取得し、
解放中の更新開始は拒否する。解放前のハンドルを再起動の成功根拠にしない。
更新時は安全な同期状態を確認した画面の同期UIを停止し、共有lockを返して
非待機の排他lockを要求する。他タブがあれば拒否して共有lockを再取得する。
排他中に開いた協調版タブは起動・認証・同期を待つ。Service Workerも要求元の
Client.idに対応した同名排他lockと単一windowを確認してからskipWaitingする。
明示失敗時は共有lockを戻し、同期を再確認する。更新終了時に排他lockの解放は成功し、
共有lockの再取得だけが失敗した場合は失敗を伝播しつつ更新中フラグを解除する。
次回の明示起動で共有lockを取得してから再試行できる。排他lockの解放失敗時は
更新中の保護を維持する。応答timeout時は更新の成否が
不明なので排他と同期停止を保ち、再読込またはタブを閉じる操作を待つ。
Web Locks非対応環境の通常起動は許可するが強制更新は拒否する。
lockを持たない旧版からの初回移行は強制適用せず、全タブを閉じて開き直す。
旧版payloadの移行・rollbackや非協調版タブとの競合解消を保証するものではない。

M03の新規製品環境は `infra/product/worker.tf` で同一originのWorker・Assetsと
長期D1/R2のbindingを定義する。Terraform管理環境へWrangler deployを重ねない。
コードとAssetsはレビュー済みの不変buildから入力し、secretは別経路で投入する。
workers.dev/preview/custom domainの公開とcronは自動有効化しない。
この定義のTerraform検証と保護されたCDへの接続は未完了であり、実適用は行っていない。
`scripts/deploy/terraform.mjs` はhash・環境・SHAを照合した成果物を新規隔離先へ
展開し、Worker/AssetsとTerraform変数を接続する。既存ファイルを上書きせず、
現定義にない複数ESMは拒否し、任意の日次backup設定は保持する。
`publishTerraformRelease` は公開承認・hash検証→展開・注入plan→承認/検証記録の再取得→最終main/CI照合→
同じ保存planの注入applyを接続する。実state/binding照合とCLI/保護ホスト接続は残り、
既定の外部操作は行わない。
共通の `publishVerifiedRelease` は準備後に信頼済み `readEvidence` を再度呼び、
承認・検証の撤回、環境/SHA変更、検証済み成果物hashの変更、取得失敗を拒否する。
準備adapterを使わない場合も成果物取得後に再確認する。再取得後の記録はsnapshot化し、
最終main読取とdispatchの間には追加の非同期処理を置かない。
この再確認は保護ホストの分散排他やdispatch時点の承認失効検査を代行しない。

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

M07の内部推定コアは `packages/inference/src`。既存公開契約の供給済み候補を
上位・低採用率・未掲載順に探索し、未探索を除外扱いしない。
同一eventIdは観測ID順に最初の適用可能な観測を一度だけ尤度へ反映する。
未検証計算・partial・未検証丸め・対象役割不明は候補保持とし、理由を内部reportに返す。
候補生成・根拠表示・速度観測保存・製品Worker起動・一時保存結合は未実装。
具体的な受入照合と残件は [M07](M07.md) を参照。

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

グループ所属・共有権限・匿名集計同意のテーブルは初版の設計対象から外す。本人確認と所有者によるアクセス制限は維持する。

最新状態JSONはactiveSlots own/opponent配列、pokemonStates、field、sides。状態ログなし。長期判明情報と一時推定は別領域にし、終了時には不要な最新状態を削減する案。PK/FK/unique(team,slot),(battle,side,slot)、owner制約、検索索引(user,started_at),(species,selection_status),(battle,target),(expires_at)等。具体DDLはPhase 00以降。IDはクライアント生成可能な衝突耐性IDを候補とする。

## 同期

LocalStore.settleはtransaction開始前に再試行回数と予定時刻の非負安全整数性、
HTTP状態の整数範囲100〜599を検査する。pending応答には回数と予定時刻を必須とする。
flushも時計の非負安全整数性を送信前と再試行保存前に検査し、不正値なら原本を保持する。
再試行回数と予定時刻は最大安全整数で飽和させ、加算overflowによって次回の互換性検査が
自分で保存したqueueを拒否することを防ぐ。mutation IDとpayloadは再試行で変更しない。

LocalStoreのenqueueはreadwrite transaction内でstateとoutboxの双方向対応も照合する。
未同期stateだけが残った場合やoutboxと一致しない場合は書込み前にabortし、
後続編集による未送信情報の上書きを防ぐ。検査はentriesと共通化する。
settleとreplaceConflictも、対象資源だけでなく全資源のstate/outboxの双方向対応を
書込み直前の同一transactionで照合する。通信・リース取得中に別資源に孤立行や
不一致が生じた場合も、両storeの原本を保持してabortする。
LocalStoreはsettleのmutation・応答とreplaceConflictの比較対象を呼出し時に複製する。
replaceConflictも同一readwrite transaction内のstateと競合outboxのresourceId・status・
正規化payloadを照合し、リース取得中のstate欠落・別編集・状態変更を検出したら、
stateとoutboxを書き換えずabortする。field順序だけの違いは別編集と扱わない。
settleの反映直前にも、同一readwrite transactionのstateが送信したoutboxの
resourceId・status・payloadと一致することを確認する。通信中にstateだけが欠落・
変更された場合は両storeを変更せずabortし、遅延応答による再作成・上書きを防ぐ。
同期前と更新許可判定のoutbox読取りでは、同じreadonly transactionで取得した
未同期stateに対応するresourceId・status・payloadのoutbox行があることも検査する。
逆方向にも全outbox行に対応する未同期stateを要求する。state欠落や同期済みstateに
残存したoutboxから送信して、確認できない編集を再作成・上書きすることを防ぐ。
欠落や不一致は原本を保持して読取りを失敗させ、送信・ready通知を禁止する。
現行payloadは契約で正規化して比較し、同じ破損payloadは従来のblocked処理へ渡す。
破損payloadのJSON比較では、Symbol属性・非列挙属性・accessorも拒否する。
JSON変換で無視される属性を失った値と原本を同一と判定しない。
孤立行の自動削除・自動移行は行わない。
state読取りや別タブのtransaction待ちの間に呼出し元が引数を変更しても、
削除するmutation ID、保存するrevision/status、比較してよい行を変更できない。
これは同一transaction内の比較を補完し、旧版データの自動移行は行わない。
例外として、既存outboxのschemaVersion=1 envelopeが明示するbaseRevisionと、
厳密に検証できるschemaVersion=0構築payloadの組合せは互換送信する。
同じmutationIdのpayload・リース・revisionを変えず、応答不明ならそのまま保持する。
サーバーも元のwire要求を冪等記録として照合し、CASが成功した保存payloadだけを
現行構築へ投影する。現行payloadに変えて同じキーを送ると409になる。
端末は正しいresourceId・次revisionの応答を確認し、state/outboxを同じIDB
transactionで更新できた時だけ現行payloadにする。abortなら両原本を保持する。
競合は旧payloadを比較表示し、利用者が確認した再試行だけ新しいキーで現行化する。
revision欠落・未知版・孤立行・一時情報は互換送信しない。旧版実buildのrollbackや
非協調版の同時実行までを、この互換経路の保証とは扱わない。
PWA更新許可は直前のready通知だけでは維持しない。SyncSessionはidentity確認と
保存操作の開始時、通信やIndexedDB書込みより前にonUnsafeを通知し、Reactは更新を
無効化する。表示中の件数やdraftは保持する。直接enqueueも保存操作のlockに含め、
commit待機中のtick・二重enqueue・リース更新を拒否する。失敗時は更新不可のままとし、
次の正常な確認と件数のpublishで更新可否を再判定する。これは同じタブの保護であり、
全タブの合意・更新lockの代替ではない。

PWAのshell世代は公開ファイル・bundleだけでなく、生成するService Workerの
制御コードも含めて決定する。キャッシュ名部分を固定placeholderとしてhashし、
得た世代名を最後に埋め込む。更新制御だけの変更でも旧世代と区別し、再現可能な
ビルドを維持する。この世代分離は複数タブの更新lockやデータ移行の代替ではない。

outboxの互換性はmutation envelopeとpayload双方のschemaVersionで判断する。
明示されたpayload版が現行1以外なら、旧画面は全キューの送信とstate/outbox更新を
拒否する。旧payloadを暗黙移行したり新payloadを破損扱いにして書き換えない。
payload版が欠落した破損行は既存の検証でblockedにし、内容は保持する。
outboxが空でも別版のstateが残り得るため、LocalStoreは全transactionで先にstateを
検査する。既知のv0構築は、同期済みかつ行に安全整数の確認済みrevisionがある場合だけ、
既存domainのmigrateBuildでメモリ上の現行形式へ投影する。revisionは行の値を維持し、
元の保存bytesもoutboxも変更しない。未同期v0、revision欠落、不正な構築、ID不一致は拒否する。
この限定的な読取り互換は、未送信payloadの移行や旧shell全体のrollback保証ではない。
上記以外の別payload版または未知statusがあればqueueの読取・更新前にabortし、
送信とready通知も防ぐ。検査と操作は同一transaction内で行い、別タブの版変更を照合する。
同期済みstateは構築または判明情報の現行domain契約全体とresourceIdの一致も検査する。
構築の同期済み行に外側のrevisionがある場合は、payloadのrevisionとの一致も要求する。
不一致・不正値はqueueアクセス前にtransactionをabortし、原本を保持する。
外側revisionを持たない既存の現行行は、検証済みpayloadのrevisionを維持して読める。
版の欠落・不正値・未知field・ID不一致を含む同期済み行は、outboxが空でも更新許可を
発行せず、そのまま保持する。自動移行は行わない。未同期の破損payloadについては
従来のblocked処理と原本保持を維持する。

UI即時→IndexedDBトランザクション→非同期送信→D1原子的更新。revision/If-Match、mutationId冪等性、編集リース/引継ぎの設計。古いrevision拒否、未同期データ保持、ユーザー解決。削除墓標や期限チェックで古い端末から期限切れデータを復活させない。Undo/Redoはローカルのみ。API候補 /api/auth, /users, /admin, /pokemon-builds, /teams, /battles, /sync, /meta, /analytics, /shares, /export, /import。認証と承認を別判定、所有権をサーバーで確認。

端末のflushは200でも成功応答を`resourceId`と`revision`だけのobjectに限定し、
対象IDと安全整数のbaseRevision+1を照合する。未知項目・欠落・型違い・別revisionは
未確定応答として同じmutationIdとpayloadを保持し、backoff後に再送する。
キー順序は問わない。この検査がoutbox削除とsynced状態保存より前にある。

競合解決では、比較表示時のoutbox行を独立した不変snapshotとして保持する。
再試行時のリース要求前と、置換するIndexedDB書込みtransaction内で同じsnapshotを
照合する。別タブが版・状態・再試行情報・revision・token・payloadを変更した場合は
旧比較の置換を拒否し、state/outboxを保持して再比較を要求する。

製品 `Resources.mutate` はD1 batchの2件すべてに `success: true` と
results配列を要求し、欠落・疎配列・失敗・不完全な結果を成功扱いしない。
書込み成功後の応答障害でも次回は同じmutationIdで再送し、revisionを重複更新しない。
初回再送照合とbatch後の読取りの双方で、保存応答のJSON形状・resourceId・
baseRevision+1を確認する。破損は503/no-storeとなり、SQL診断や応答内の未知項目を
公開しない。承認・所有者・墓標の検査は再送にも適用する。

## R2と更新

現在の製品入口は承認済みDBセッション向けの `GET /api/master`。
非公開 `DATA` binding からmanifestとpayloadのSHA-256を検証して配信し、
API応答は `no-store`。利用条件の確認前は厳密な合成fixture
`{species: string[]}` だけを許可し、実マスターや一時情報は受け付けない。
`Snapshots.restoreInto` は別バケットの公開ポインタが存在しない場合だけ復元し、
全内容の再検証後に条件付きで公開する。製品全体のバックアップ・期限削除は未実装。

[P00-06](P00-06.md)の結果より、Champions Battle Dataは周辺統計候補であり、
6能力配分以外の結合分布は未取得。欠損率を0にせず、未掲載候補を除外しない。
以下のmeta保持・配信は利用条件上の合理的キャッシュ範囲の確認を製品化条件とする。
帰属表示を行い、raw公開・bulk dump・恒久アーカイブは行わない。
更新失敗は旧正常版をstaleとし、初回失敗はunavailable。取得日時と集計日時を分離し、
利用不可・保持期限超過時には統計を無効化する。

[M06の実装状況](M06.md): 承認済みの認証付き `GET /api/meta` を追加した。
現時点の製品経路は常にunavailableで、実データや合成fixtureを配信しない。
合成入力の6カテゴリ正規化と表示部品は独立に単体検証する。
日次更新・immutable保存・ハッシュ確認・CAS切替は合成データ向け非公開portとして
単体検証した。個別参照の保持判定と清掃候補計画はM03の期限判定を再利用し、
最新＋前版・共有生存参照を保護する。製品Cron/保存adapterと個別7日参照の保存/清掃接続は未実装であり、
以下のmeta保存構成は引き続き目標設計として扱う。

master/versions/{version}/manifest.json等、master/latest.json、meta/versions/{version}/、meta/latest.json、archive/pokemon-meta/{hash}.json、engines/{version}/、regulations/。旧実行コードは信頼済みビルド・ハッシュ検証・互換性管理。R2原則非公開、認証API配信、バージョン付きキャッシュ、latest短期/再検証。更新は取得→正規化→検証→回帰→新キーへ配置→ハッシュ確認→ポインタ切替。旧正常版を保護。マスター全版保持、meta最新＋前正常版、参照分のみ別キーで7日。現行対戦参照は終了まで保護し、終了しないセッションの整理方針をPhase 00で決定。参照が残るデータを先に削除しない。

## 保持・削除

ローカル保持試験は[一時DB契約](../packages/database/TEMPORARY.md)を参照。
独立DBのDDL・読取ガード・掃除関数を追加したが、製品への接続と媒体履歴の
消去保証は未完了であり、本番保存を有効化していない。

- 長期: 構築、選出、勝敗、判明技特性持ち物、メモ、タグ、旧計算/マスター/レギュレーション。通常削除30日ゴミ箱。
- 7日: 終了後の推定結果・観測条件・推定用環境参照。API閲覧/再同期/インポート時にも期限を確認、Cronで物理削除、ローカルも消去。バックアップ復元で期限切れを再削除。バックアップ媒体上の消去は保持期限に従う。
- 最新＋復旧1世代: 日次環境統計全体。過去推移なし。最新正常版は更新失敗中も維持。
- 一時: Worker探索・計算キャッシュ、Undo/Redo(終了時破棄)、仮想条件。エクスポートに期限切れデータを含めない。

## インフラ・運用
製品Terraformへの成果物展開は日次バックアップの設定も保持する。
`database_backup` 未指定ならcron/BACKUP bindingを作らず、明示時のみ同一環境の
backup bucket、UTC日次cron、正の安全整数の保持期間と清掃許可を一括接続する。
`pruneExpired` 省略はfalseへ変換する。設定の生成・展開はapplyや削除の承認ではない。
一時DBはこのbackupへ接続しない。Terraform CLIによる今回の変更の検証は未実施。

製品Hono APIはインスタンスごとに同時処理を64件に制限し、認証・DB処理前に
超過を429（code=overloaded、retryable=true、Retry-After: 1）で拒否する。
成功・例外とも処理枠を解放する。製品Workerのorigin/OAuth設定読取りも同じ
try/finally内で行い、binding読取り失敗でも枠を解放し、秘密を含まない503を返す。
分散レート制限や実負荷による容量検証は未実施。

Terraform正本＋cf CLI（不足機能は検証後に互換手段をADR）、既存メインアカウント、環境別Workers/D1/R2/OAuth/Secrets。最小権限、秘密はGitに入れない、既存リソース変更禁止。GHA日次データ更新・CI/CD・定期バックアップ、Cron軽量清掃。PR自動マージ成功後main全体検証とデプロイ、失敗は公開停止。破壊的マイグレーションは別承認、後方互換を優先。Time Travel＋非公開定期バックアップ、復元時D1/R2整合性と削除期限検証。バックアップ日次7日/週次4週/月次3ヶ月は提案、費用検証後確定。Discord障害・復旧通知、ログの個人情報除外、CPU/容量/書込/読み取り/GHA費用監視。課金・初期本番構築は管理者承認。

### M03 一時保存の手動書込み

一時DBの通常readはDB応答後にもサーバー時計を照合し、待機中に期限へ達した
payloadをJSON解析前に非公開にする。時計が後退しても要求開始時刻より判定を戻さない。
明示時刻付きreadはローカル照合用の時点読取りであり、製品の通常readでは省略する。

一時DBの清掃用metadata走査は各ページの `success: true` と100件以下の配列を
必須とし、不完全な成功応答や件数超過を清掃前に拒否する。空配列も明示的成功が必要。

独立一時DBの `TemporaryBattles` はローカルadapterで作成・編集・終了を扱う。
保持時刻はサーバー時計だけから取得し、編集/終了の単一SQLで所有者・revision・
未削除・未終了・最終編集以上の時刻・放置30日未満を照合する。終了は最終編集を
延長せず、終了時刻を固定する。古いrevisionの再送と墓標の再作成は不成立となる。
ローカル復元は現行metadata・未削除・期限の単一SQL照合でpayloadだけを差替え、
revisionを進める。時刻を更新せず、期限切れ・欠落・墓標・競合は拒否する。
復元入力の期限・未来時刻はpayload評価前に検査し、JSON変換後にもサーバー時計を
照合する。変換中に期限へ達した場合はSQLを送らず、時計の後退で期限判定を戻さない。
これはSQL応答待機中の期限保証や全保存面の期限適用を代替しない。
共通の復元前判定 `mayRestoreTemporary` でも原本の未来の編集・終了時刻を拒否する。
復元成功時のrevision加算を安全整数内に収めるため、共通判定とDB adapterの双方で
最大安全整数のrevisionからの復元を拒否する。読取と期限消去は引き続き可能。
未終了対戦の計算上の放置予定時刻はこの未来時刻検査の対象に含めない。
読取のfinishedAtは原本nullを保持し、計算上の終了時刻をeffectiveFinishedAtへ分離する。
読取時刻省略時は注入したサーバー時計を使い、未来の最終編集・終了時刻を拒否する。
不正な読取ID・所有者・時刻はDB参照前に拒否し、読取による保持期限の更新は行わない。
製品認証API・ローカル保存面・importへの接続と業務payload検証は残件であり、
このadapterを本番有効化や全保存面の期限保証とは扱わない。

### M03 ログアウト時のローカル保存取消し

ローカル同期DBの終了（logout / versionchange）は接続closeに先立ち進行中の
transactionをabortする。IndexedDBの接続closeだけでは開始済み書込みがcommit
できるため、未完了のstate/outbox同時保存を取消す。完了イベントで追跡を解除し、
既にcommit済みでabortできないtransactionは巻き戻さない。終了後の新規操作と
遅延したstate検証からのqueue操作は拒否する。enqueue・競合置換・結果確定では
各outbox読取callbackでも終了を確認し、終了済みtransactionへの追加要求を防ぐ。
これは保存期限の全媒体適用とは別。

### M03 Terraform公開前検証のローカル接続

`scripts/deploy/terraform.mjs` の `publishTerraformRelease` は、公開承認と
受入証跡・成果物hashの検証後に隔離展開と注入planを行い、その後でmain/CIを
再取得する。最終head照合後は非同期の準備を挟まず、同じ保存plan handleと
成果物パスを注入applyへ渡す。実CLI・外部操作・資格情報取得は行わない。
保護ホストのstate照合、成果物の不変性、分散排他と実CD接続は残件。

### M03 R2世代ポインタの昇格前検査

R2の昇格処理は既存latestを配信・復元と同じポインタ契約で検査する。
currentは64桁のhash文字列、previousは同形式の文字列またはnullを必須とし、
欠落・余分な属性・正規表現で文字列化される配列も拒否する。不正なポインタを
次世代の昇格で正常化せず、新規object/manifestやlatestへの書込み前に停止する。
正常なポインタに対する既存のhash検証とETagによる条件付き書込みは維持する。
manifest内のpayload hashと直接loadへ渡すmanifest hashにも文字列型を要求する。
配列や文字列化できるobjectをhashとして認めず、前者は昇格時の書込み前と
保存済みmanifestの読取り時、後者はbucket読取り前に拒否する。

一時DBの復元はpayloadのgetter/toJSONを評価する前にID・所有者・revision・
保持時刻・墓標をローカル値として取得し、同じ値で事前検査・変換後期限検査・
SQL CAS・応答照合を行う。JSON変換による入力objectの変更で復元先や期限を変更しない。

ローカル同期の結果確定も、送信処理とは独立に入力を検査する。outcomeには
status/revision/httpStatus/attempts/nextAttemptAtだけを認め、mutationの識別子・
payload・baseRevisionを上書きさせない。syncedのrevisionは安全整数かつ
元baseRevision+1に限定し、他の状態にはrevisionを認めない。不正な結果では
IndexedDB transactionを開始せず、元のstate/outboxを保持する。
## M03 一時情報envelopeの読取契約（2026-12-03）

`temporaryEnvelopeSchema` はserver由来の所有者・battleId・revision・編集/終了/削除時刻と
既存の判明情報/観測/推定payloadを束ねる。型検査は権威性を証明しないため、
クライアントから受け取ったmetadataを現在のDB状態の代用にしてはならない。
墓標にはpayloadを残さず、観測のbattleIdと内部expiresAtは外側の保持期間に従う。
未終了は最終編集+30日を終了相当とし、さらに7日後の丁度から読取を拒否する。
画面の新規終了操作も最終編集+30日丁度から保存層呼出前に拒否する。
読取可能な期間とは区別し、保存済み要求の再送は既存adapterの権威・期限検証へ委ねる。

`GET /api/temporary/:battleId` は既存session/承認middlewareを通り、sessionの所有者と
独立TEMPORARY_DBに限定する。`TemporaryBattles.readEnvelope` は既存のCAS用metadataを
投影し、DB待機とpayload検査を跨ぐ時計の最大値で期限を再照合する。
期限切れ/他所有者/墓標は404、未知の保存payloadは503で非表示にし、原本は変更しない。
長期DBへfallbackしない。新経路は読取のみで、旧版の長期資源への判明情報書込の切替、
一時情報同期/import、IndexedDB・offlineへの期限適用は未実装である。

## M03終了APIの補足（2026-12-03）

`POST /api/temporary/:battleId/finish` は承認済みDB sessionの所有者と
安全整数revisionを用い、独立一時DBの原子的CASでサーバー終了時刻を確定する。
入力時刻は受け付けず、終了済み・他所有者・古いrevision・放置期限到達・時計後退は
409とする。再送で保持期間を延長しない。共通同期の冪等応答記録や端末期限適用は
別途未完了であり、本APIの成功でそれらの完成を意味しない。

## M03 一時情報importの補足（2026-12-03）

版付き一時情報は `POST /api/temporary/:battleId/import` から独立一時DBの
既存レコードへ復元する。承認済みsessionの所有者、battleId、revision、
編集/終了時刻を照合するCASのみを許可し、欠落レコードの作成や保持期限の更新はしない。
共通envelope契約と内部期限を符号化前後に検査し、処理中の時計後退で期限を延長しない。
成功時はrevisionを増加し、応答不明後の同一revision再送は409となる。
importの冪等応答記録、端末保存面への接続は引き続き未実装。

## M03 一時情報編集・終了・importの冪等同期（2026-12-03）

独立一時DBの `temporary_mutations` は所有者/mutationIdを一意とし、要求の
canonical SHA-256、battleId、元revision、サーバー受理時刻を保持する。
観測・推定payloadを複製せず、長期DB/backupへ接続しない。
新しい `POST /api/temporary/:battleId/sync` はschemaVersion=1のedit/finish/import要求を
受理する。editはpayload必須、finishはpayloadを受け付けない。importは版付きenvelopeを
必須とし、要求のID・所有者・revisionを検査する。importのみ終了済み/放置後も期限前なら
許可し、保存済み最終編集/終了時刻との一致と期限をINSERTのSQL内で照合する。
importのUPDATEはpayloadとrevisionだけを変更し、保持期限を延長しない。
所有者・revision・未終了・未削除・30日放置境界に適合する場合だけ要求記録をINSERTし、
同じ要求hash/元revision/受理時刻の記録に条件付けたUPDATEを同じD1 batchで行う。
同一要求の同時再送でもrevisionは一度だけ進む。SQL失敗は要求記録ごとrollbackする。
応答不明時は同じmutationIdとpayloadで再試行し、受理済み時刻を更新しない。
後続編集があっても元の成功応答を返し、現在のpayloadは上書きしない。
同じIDの異要求は409。再送と成功応答の前にlive envelopeを読み直し、期限/墓標を優先する。
清掃の墓標UPDATEはtriggerで要求hashも同一transaction内に削除する。
既存の手動エンドポイント契約は維持する。端末outboxとoffline表示への接続は
未完了であり、この追加だけで全保存面の期限適用は満たさない。

## 一時作成の冪等同期（M03、2026-12-03追記）

承認済みの独立一時DB同期APIはoperation=createも受理する。baseRevision=0と
共通一時payloadを要求し、session由来の所有者とサーバー時刻でrevision=0を作る。
新規行INSERTと要求hash記録をD1 batchで原子的に保存する。SQLite changes()により
新規INSERTが成功した場合だけ記録を作り、記録の失敗は行もrollbackする。
同一要求の再送は時刻を更新せず元のrevision=0を返す。既存行・他所有者・墓標の
置換を禁止し、成功応答の前に権威envelopeと期限を再検査する。端末接続は残件。

## 一時対戦の終了・再送画面（M03）

一時情報画面は検証済みで未終了の対戦だけ終了操作を許可する。
終了はSyncSessionの永続outbox経由で送信し、再送は保存済み要求だけを使う。
表示controllerは送信中にpayloadを破棄し、二重操作と定期読取を抑止する。
成功後は権威を再取得し、期限・対戦IDを検証してから表示する。
失敗時の旧表示や、閉じる/offline/pagehide後の遅延応答による再表示を拒否する。
この接続は一時作成・編集UI、自動flush、競合解決、全保存面の期限消去の完成を意味しない。
自動flushについては下記2026-12-05の追記を優先する。

## M03 判明情報の編集画面補足（2026-12-03）

`TemporaryInfo` は検証済み・未終了の判明情報について技・特性・持ち物を編集する。
技IDは空白または改行で区切り、共通schemaで検査する。対象個体・payload revisionは保持する。
持ち物は未判明object・なしnull・既知IDを明示的に選択し、未判明と持ち物なしを区別する。
既知IDを選んだまま空欄を送ると共通schemaで拒否する。
入力欄の下書きは `parseRevealedDraft` で共通schemaを検査してから編集処理へ渡す。
入力不正では送信や表示能力の破棄を開始せず、エラーと下書きを残して修正を受け付ける。
この間も編集中の更新禁止・権威再確認・期限/非表示時の破棄は継続する。
`TemporaryView.edit` は共通envelope検証と既存writeの30日期限検査を通し、
入力を固定して `SyncSession.saveTemporary(..., "edit", payload)` に渡す。
共通入口でもenvelope検証を表示能力の破棄より先に行う。不正入力は送信せず、
期限内の表示を保持する。この拒否経路も時計と表示期限を再検査し、期限到達では隠す。
新しいAPI・DDLは追加しない。永続outboxと冪等な再送の責務は既存adapterにある。

編集中はPWA更新を許可しない。5秒ごとの権威再取得は継続し、同一envelopeなら
下書きを保持する。変更・取得失敗では送信権限を取り消し、期限内の下書きは
無効化した編集欄に保持する。明示的な再確認で同じrevisionを取得した場合のみ編集を再開する。
250msの期限検査も継続する。閉じる・offline・pagehide・非表示化では下書きを破棄する。
認証確認の一時障害では画面を隠して下書きを保持し、所有者変更・ログアウトでは破棄する。
保存成功後は権威を再取得する。端末enqueueのcommit前の失敗では下書きを残し、
commit後の失敗では保存済み要求から復旧する。新規JSONもcommit通知後に消す。
権限停止後の遅延照合応答は編集権限を復活させない。
期限・所有者・revisionは送信adapterで再照合し、画面の取得時metadataだけを信用しない。
一時対戦作成、推定の編集UI、競合解決、全保存面の期限消去はこの変更では完了しない。

観測の編集は同じ画面・検証・永続outbox経路を使う。未終了の検証済み観測だけに
採用可否・信頼度と変化前後HPの操作を表示する。対戦/event/個体ID、計算文脈、payload revision、
expiresAtは取得した値を保持する。
HPは実数・表示割合・下限・概算範囲と、満タン/瀕死の未確認・はい・いいえを明示する。
`observationHp.ts` で空欄や小数・指数表記を拒否し、共通hpSchemaで整数・割合上限・
概算の上下限を検証する。不正入力は送信せず画面に表示する。
満タン/瀕死を数値から自動補完せず、観測と仮説を区別する。
編集中の更新禁止、定期権威照合、offline/非表示化/期限時の下書き破棄は判明情報と共通。
観測の文脈編集では技・天候・フィールド・急所・攻撃側/防御側の壁を入力できる。
天候/フィールドの空欄はnull、急所と壁は未確認/真/偽を明示し、既知と推測を区別する。
個体・版・状態は既存文脈から保持し、共通契約検査と永続outboxを経由する。
新規API・DDLの追加はない。観測の新規作成、個体/状態の文脈編集、
推定の再計算/編集は未実装である。


観測時の状態異常と能力ランクは攻撃側/防御側ごとに手動編集する。
状態異常は未確認nullと異常なしhealthy、ランクは未確認nullと既知0を区別する。
各ランクは−6〜+6を選択し、共通contextSchemaでも再検査する。変更対象以外のHP・
特性・持ち物・個体・版は保持し、既存TemporaryViewと永続outboxへ送る。
送信開始と失効時に下書きを破棄する。観測の個体/現在HPの編集と
推定結果への接続は引き続き未実装であり、推定結果を手入力で置換しない。


観測時の特性・持ち物も攻撃側/防御側ごとに手動編集する。
特性の空欄は未確認null、持ち物は未確認object・持ち物なしnull・既知IDを区別する。
既知への切替後の空欄は不正値として共通契約検査で送信前に拒否する。
変更は観測のcontext内だけへ適用し、仮想個体buildの特性/持ち物は書き換えない。
状態異常・ランク・HP・版・ID・期限は保持し、既存の権威照合と永続outboxを通す。

観測context内の攻撃側/防御側の種族IDとレベルも手動編集する。
種族IDは共通ID契約、レベルは整数1〜100として送信前に再検査する。
個体ID・能力値・配分・特性・持ち物・技は保持し、種族変更による再計算は行わない。
観測contextのsnapshotのみを更新し、長期build原本へは書き込まない。
観測context内の両側6能力の実数値と配分も手動編集する。
実数値は0以上の安全整数、配分は各0〜32を既存buildSchemaで検査する。
配分未確認nullと各0を区別し、指定開始時は各0、解除時はnullにする。
空欄・小数・指数表記は送信せず、下書きを保持して修正できる。
長期build原本や観測の他の文脈・版・期限は変更しない。
観測の新規作成、推定結果への接続は引き続き未実装である。

## M03 一時outboxの自動再送（2026-12-05）

SyncSessionのtickは、起動・再接続・既存5秒周期で承認済みsessionを再確認し、
長期要求を処理した後、所有者別一時outboxの要求を再送する。未送信件数の読取に
失敗した場合はofflineとしてPWA更新を許可しない。再送中はbusyにより編集と
並行tickを禁止し、終了後に永続件数を再集計してから更新可否を公開する。

TemporaryLocal.flushPendingはキーだけを列挙し、個々のflushに権威・期限の再確認、
同一wireの送信、最新権威の取得、cache/outboxの原子的確定を委譲する。
要求を補完したり新しいmutationIdを付けたりしない。期限切れ・不正・競合・通信失敗は
その要求を保持したまま次の対戦を処理する。認証失効またはDB closeは全体を止め、
旧sessionの完了を新sessionのreadyとして公開しない。
自動再送は競合解決や期限切れ媒体消去を代行しない。残件はdocs/M03.mdの最新照合を参照。

一時syncの400/404/409/410/422応答は、所有者別の独立したIndexedDB
`poke-ciel-temporary-rejections-v1:<owner>` にbattleId・要求全体のSHA-256・statusだけを
保存する。payload・比較tokenは保存しない。既存envelope/outboxのDB版2は変更せず、
旧buildによるopenを妨げない。現行buildの自動再送は一致するhashがあれば送信しない。
拒否を要求IDだけに結び付けず、別要求への置換や遅延した拒否で停止対象を取り違えない。
明示再試行と競合比較は同じ保存済み要求を再送し、新たな409応答で比較を認可する。
保存済みhashは採用・撤回・上書きの権限にはならない。要求・cacheは変更しない。
拒否台帳を読み取れない場合も自動送信しない。未知結果や429/5xxは台帳に記録しない。
拒否台帳も進行中transactionを追跡し、logout/versionchange時はabortする。
接続closeのみでは進行中の書込みが後からcommitされるため、明示取消しを行う。
完了・失敗時に追跡を解除する。既にcommitした拒否記録は保持する。
401/403では既存どおり接続を閉じる。台帳はpayloadを持たない再送抑止情報であり、
一時payloadの期限清掃、旧buildでの再送停止、分散した送信の排他を保証しない。

一時情報の新規作成は、判明情報のUUID・共通payloadを画面で検査してから
SyncSession.saveTemporary(create)へ渡す。TemporaryLocalは送信前に所有者別outboxへ
固定mutationId・baseRevision=0・payloadを保存し、既存保留要求を上書きしない。
新規の持ち物は `{kind: "unknown"}` とし、確認済みの「持ち物なし」を表すnullと
区別する。技は空、特性は未確認nullで開始し、既存保存データの補完は行わない。
未作成資源には読取権威がないため、createだけは送信前GETを要求しない。
端末queuedAtは要求の送信可能期間を30日に制限するためだけに保持し、サーバー権威や
表示許可として使わない。再送でqueuedAtやmutationIdを更新しない。
サーバーの成功応答revision=0と最新envelopeを照合した後にだけcacheへ取り込み、
outbox除去と同一transactionで確定する。失敗時は原本を保持する。
観測/推定結果はJSON入力を各共通schemaで検査して同じcreate経路へ渡す。
観測のbattleIdは選択中の対戦IDと一致させる。入力から所有者・サーバー時刻・
envelopeを補完しない。不正入力は表示能力の破棄や送信前に拒否し、下書きを保持する。
計算や推定をこの入力画面で実行したとは扱わない。成功後も下書きは明示的に閉じるまで
PWA更新を止め、offline/pagehide/非表示時には破棄する。永続outboxは既存再送経路で保持する。
一時競合解決、期限切れ要求の媒体消去は残件。

## 観測編集の入力検査補足（M03、2026-12-05）

観測編集はHP・個体の入力検査後に、共通observationSchemaで文脈全体を検査する。
技・天候・特性・持ち物などの不正入力ではTemporaryViewの表示能力を破棄せず、
下書きを保持して修正を受け付ける。検査成功時のsnapshotだけを既存edit/outboxへ渡す。
権威変更・期限到達・接続断による表示能力の破棄は従来どおり優先する。
単体と追加browser回帰の範囲・未実行事項はM03.mdの今回記録を参照。

## 一時編集の基準版の固定（M03、2026-12-05）

表示通知には共通schemaで複製したenvelopeを渡し、内部の検証済み権威snapshotと
分離する。表示側でrevision・入れ子payload・終了状態・編集時刻が変更されても、
write/edit/verify/checkの判断対象へ伝播させない。回帰検証はM03.mdを参照。

TemporaryView.editは編集元のenvelopeと検査済みpayloadを別々のsnapshotとして渡す。
終了操作も画面で確認したenvelopeを渡す。SyncSessionはDBを開く前に両方を固定し、
TemporaryLocal.enqueueはその所有者・対戦・期限を検査してから最新権威を取得する。
共通schemaで正規化したenvelope全体が一致しなければoutbox作成前に拒否する。
最新revisionへ古いpayloadを載せ替えない。取得後の競合は既存サーバーCASで拒否し、
既に永続化された要求は同じmutationIdとbaseRevisionのまま保持・再送する。
新規createには編集元がないため、この照合を要求しない。
これは競合の上書き防止であり、一時情報の比較・再編集による競合解決UIは残件。

TemporaryLocal.readは権威GETとの一致確認後にも永続cacheを再読取する。
照会中に別接続が更新・隔離・墓標化したcacheや、除去されたcacheから古いsnapshotを
返さない。最終読取のcommit後にも期限とcloseを検査し、読取失敗は呼出元へ伝える。
この経路でcache・outboxの修復や削除は行わない。読取完了後の別接続による変更や
サーバー更新を排他する保証はなく、表示側の継続した権威・期限確認も必要とする。

TemporaryLocal.refreshも保存commit後に永続cacheを再読取し、返却予定の権威envelopeと
一致しなければ拒否する。別接続による更新・墓標・隔離・除去を上書き修復しない。
再読取の失敗、期限到達、closeでも返却を拒否する。読取完了後の排他は保証しない。
一時情報画面の定期照合は表示中の権威だけを再検証する。送信失敗後の
GET成功は送信のACKではないため、警告を自動解除しない。明示確認または
成功した書込み後に再表示する。期限切れ・権威変更時の表示失効は維持する。

# 一時情報の競合要求取り下げ（M03、2026-12-05）

`TemporaryLocal.adoptConflict` は、同一wireの再送が製品APIの
`409/temporary_conflict` で拒否されたcreate/edit/finishの比較tokenだけを受け付ける。
利用者が比較画面の「端末の要求を取り下げて比較したサーバー版を採用」を選ぶと、
`SyncSession.adoptTemporaryConflict` の編集lock内で権威GETを行い、比較時の
元要求・サーバー版fingerprintを照合する。新しいmutationやPOSTは発行しない。

同一IDB transactionで元outboxの一致、比較token、所有者、期限、cacheの
revision/墓標/同revisionの内容を再検査し、確認したcache保存と要求取り下げを
一括commitする。保存失敗では比較tokenを消費せず再試行できる。終了済みでも
有効期限内のサーバー版は採用できる。期限切れ・未知の結果・比較の
更新では自動的に取り下げない。全保存面の期限処理は別の残件。

create衝突はrevision=0の既存版も比較・採用できる。比較用baselineは端末要求の
payloadとqueuedAtから作る表示用snapshotであり、サーバーの確定情報ではない。
端末の30日期限とpayload独自の期限を維持し、hash計算後とIDB読取待機後にも
再検査する。画面も30日期限に達すると比較を閉じる。createをeditへ変換する
再保存はUIとstoreの双方で拒否し、既存対戦のpayload/revisionを更新しない。

## 一時情報の端末保留要求の明示破棄（M03、2026-12-05）

再送は権威取得後のPOST直前にも永続outboxと原要求を照合する。待機中に
破棄・置換が確定した要求は送信しない。再読取失敗は送信を止め、読取後にも
期限を検査する。既に開始したPOSTの取消や別タブとの分散排他は保証しない。

`prepareDiscard` は指定対戦のoutboxのfingerprintと使い捨てtokenだけを保持する。
payloadを画面へ返さず、期限切れ・未知版・応答不明も確認できる。
`discardPending` は確認時と同じ原要求であることをhashで照合し、readwrite
transaction内でも原要求と確認tokenを照合してから、そのoutbox行だけを削除する。
別端末の要求やcache、サーバー状態は変更しない。abortでは原要求とtokenを保持する。
再確認は以前のtokenを無効にし、close/logoutもすべての確認を失効させる。

製品画面では対戦ID指定、確認、明示的な破棄の順で操作する。対戦IDの変更と
キャンセルで確認ボタンを閉じる。同時に`cancelTemporaryDiscard`から保存層の
tokenと準備中の確認世代を失効させる。画面のアンマウントでも同じ処理を行う。
保存領域のopen待ち中のキャンセルもsessionで検査し、遅れたtoken発行を拒否する。
失効処理は同期的で、DBのopen・保存・ネットワーク要求を開始しない。
要求が受理済みの可能性、破棄が取り消せないこと、
サーバーの編集は取り消されないことを確認時に表示する。未検証のpayloadは表示しない。
SyncSessionの編集lockでPWA切替を停止し、これらの操作の完了時にはtickを呼ばない。
確認や破棄によって別の保留要求の再送を発火させない。通常の周期同期は継続し、
確認後の要求変更は破棄transactionが拒否する。未同期件数の再公開は次の通常tickが行う。
これは任意の端末要求の取り下げであり、サーバーの削除や期限管理の代替ではない。

## 一時同期の破棄確認発行時の再照合

`TemporaryLocal.prepareDiscard` は非同期hash計算後に永続outboxを再読取し、
置換・撤回済みの要求には確認tokenを発行しない。読取前後でcloseと確認世代を
検査する。読取後の分散排他は保証しないため、実際の破棄では引き続き
transaction内で要求原本と確認tokenを照合する。

`TemporaryLocal.flush` はACK後のcache保存・outbox撤回commitに続いてcacheを
再読取し、保存した権威envelopeと一致する場合のみ成功とする。別接続による新版・
墓標・未知版・消失、追加読取後の期限到達・close、読取commit失敗では成功を返さない。
撤回済み要求は再作成せず、変更後cacheとサーバー原本を保持する。
最終読取後の分散排他は保証しない。

競合比較開始時と再送開始時のoutbox読取は別transactionになる。
`TemporaryConflict` は実際に送信した要求原本をprivate fieldの直列化snapshotで
応答へ結び付け、`compareConflict` は比較開始時の要求との完全一致を検査する。
別接続がAをBへ置換し、Bへの409受信前にAを戻した場合も、Bの拒否をAの拒否として
扱わない。snapshotは例外の列挙可能propertyへ公開せず、永続化もしない。
比較tokenには引き続きfingerprintだけを保持する。拒否時はoutbox・cache・
サーバー原本を変更せず、元要求への新たな拒否応答を得てから明示採用できる。

`compareConflict` は比較開始時のcacheもsnapshotとして保持する。
hash計算後にcache/outboxを同じ読取transactionで取得し、要求の一致とcacheの
不変性を検査する。既存cacheの所有者/対戦ID不一致・墓標・未知版・GETより新しい
revision・同revision異payloadも比較表示を拒否する。これにより別接続による
端末の権威変更後に、遅れたGETで古い比較表示を開かない。cacheが元々存在しない
create競合は比較可能なままとする。commit後の期限・close・比較取消しも検査する。
この経路でcache/outboxの修復・削除・再送要求の再作成はしない。
最終読取transaction後の別接続の変更や分散排他は保証しない。

一時情報の競合置換は、outboxの原要求とcacheを同じ書込transactionで検査する。
cacheの未知版・所有者/対戦ID不一致・墓標・比較対象より新しいrevision・
同revisionの異payloadは置換を拒否する。最終cache読取でも確認tokenの有効性と
書込期限を再検査し、失敗時は原要求を保持して追加送信しない。
## 旧版公開shellの組立（M03・未接続）

`scripts/pwa/legacy-shell.mjs` は信頼済み旧公開buildのHTML/asset Mapをコピーし、
現行Vite生成器のService Workerと公開manifest/iconを付けた別成果物を返す。
旧版にも現行と同じ同意・実行lock・前版cache保持方針を適用する準備であり、
archiveの変更や端末DBの移行、SWの登録解除は行わない。
旧HTML/assetも版識別に含め、private exportや既存SWの混入を拒否する。
永続staging/配信adapter、旧版UIとの更新保護、実ブラウザの通常更新往復は未接続。
VMのinstall成功をrollback受入完了とは扱わない。最新照合はdocs/M03-current-validation.md。

### M03 PWA更新の所有確認lock

更新要求元は排他実行lockと試行ごとのUUIDを含む所有確認lockを保持し、
待機Workerへ所有確認lock名を送る。Workerは二つのWeb Locks clientIdが
一致することと、唯一のwindowが要求元であることを確認してからskipWaitingする。
Web Locks clientIdとServiceWorker Client.idは名前空間が異なるため比較しない。
明示拒否では両lockを解放して共有実行へ戻す。結果不明では保持し再読込を要求する。
旧shellの文字列要求は強制更新を認可しない。同一originの協調する製品コードを
前提とし、悪意ある同一originスクリプトに対する認証機構ではない。
実ブラウザでの修正後の適用、旧版往復とrollback全体は別途検証が必要。

### M06 オフライン保存経路

`MetaStatistics` は認証済みGETの応答を `packages/meta/src/response.ts` で検査し、
合成出典と帰属、要求した種族/フォルム、版ID、6カテゴリ、欠損を確認して表示する。
割合・順位・配分の検証は正規化を再利用し、不正応答は利用不可へ戻す。
保存側のhash照合とUIの版ID形式検査は役割が異なる。
統計取得は `MetaContent` の外で行い、表示部品は結果だけを受け取る。
`MetaContent` はサマリーと6カテゴリを共通カードで表示し、正常と旧版、
カテゴリの欠損、空配列の未掲載を別の状態として示す。実データの0%は
未掲載へ読み替えず、候補を統計から除外しない。カードは広幅で2列、
800px以下で1列にし、長い日本語や識別子を折り返す。
日次更新は品質コールバックの承認後にも同じ応答検証で各種族を検査し、
取得結果を変更しない正規化コピーを公開する。保存版の読取でもhash照合に加え
出典・帰属・種族・カテゴリ・欠損の契約と種族重複を検査する。
不正な新版は旧正常版を置換せず、hashが一致しても不正な保存版は配信しない。
この経路は実ソースの利用許可を与えず、通常APIの `productionMeta` は無効を維持する。

`packages/meta/src/local.ts` の `updateLocalMeta` は、注入した合成応答を
取得制御・正規化・品質検査・日次更新へ渡す。専用ディレクトリの単一JSONを
一時ファイルからrenameして公開し、同一プロセスの複数repository instanceを排他する。
書込/rename例外時は、このtransactionが排他作成した一時ファイルを清掃する。
排他作成失敗時は既存ファイルを変更せず、清掃も失敗した場合は両方の例外を報告する。
強制終了や電源断で残ったコピー、媒体履歴の保持適用は未対応。
更新全体と清掃も排他し、ポインタ切替前のobjectが清掃で失われる競合を防ぐ。
これは単一プロセスのローカル検証用で、複数プロセス・分散実行・電源断時の
耐久性を保証する本番adapterではない。WorkerはこのNode専用moduleをimportしない。

起動時に任意の `resolveName` を渡すと、`normalizeNamedSynthetic` が合成入力の
名前を明示的な辞書で正規IDへ解決してから同じ正規化・保存経路へ渡す。
フォルムの曖昧一致や未知名の補完はせず、解決失敗時は旧正常版を維持する。
能力配分行は名前解決の対象外で、6能力の検査を維持する。実ソースを有効化する
設定ではなく、実マスターテーブルの読込と実ソース照合は別途必要。

`retainSpecies` は必要な種族/フォルムだけを別のhash objectへ抽出し、
過去の完全な統計版を対戦参照のために保持しない。最新＋前版と生存する個別参照以外は
清掃する。`restore` は保存済みの権威参照との一致・元の期限・hashを再確認する。
期限切れ参照の再導入や日時の置換を復元として認めない。日時は信頼済み呼出元が
供給する契約であり、M05の編集/終了イベントとの製品接続は未実装。
合成データ用の論理消去であり、OSの媒体履歴やバックアップの物理消去は保証しない。
実データの取得・配信は引き続き無効で、設定やbindingの追加によって有効化しない。

`LocalMetaRepository.acceptBattleEvent` は信頼済みサーバー呼出元の編集/終了を受け、
元の日時が一致する対戦の全参照を同じtransactionで更新する。終了済み・放置30日以降・
未来の編集日時・競合した元日時は更新しない。編集は最終手動編集時刻だけ、終了は
終了時刻だけを更新し、再通知では期限を延ばさない。旧日時のbackupは以後復元できない。
新しい種族参照の追加にも同一対戦の全参照との日時一致を要求する。
この内部入口はNode専用であり、認証・所有権検査を持つM05の製品イベントや
サーバーの権威レコードには未接続。呼出元の認証を置き換える機構ではない。

## M06ローカルWorker結合

`createWorker` の内部起動引数へ合成専用meta runtimeを渡すと、UTC日次入口と
認証済みGETが同じ保存版を使用する。日次cronとbackup/cleanupの衝突は処理前に
拒否する。環境変数からの有効化は行わず、deploymentはこの引数を受け取らない。
実データ・本番保存・権威対戦イベント・全保存面の期限/復元接続は別途必要。
検証と未完了範囲は [M06受入照合](M06.md) の最新節を参照する。

ローカルruntimeの `restoreBattle` は、起動時に渡されたM03の
`TemporaryBattles` で所有者・版・元日時をobject読取前後に照合する。
対戦が失効した場合、別の対戦が共有objectを保持していても返却しない。
これは読取の結合であり、編集/終了イベントの自動伝播や二保存先の分散transaction、
本番の全保存面の保持・復元を実装したものではない。

ローカルruntimeの `changeBattle` はM03の所有者付きlive読取とrevision付き
edit/finishを実行し、保存後の権威日時で当該対戦の全統計参照を更新する。
対戦書込みの確定後に参照保存が失敗した場合や並行編集を検出した場合は、確定した
対戦id/revisionとnull参照を返す。二保存先のtransactionではなく、対戦の成功を
取り消さない。既存HTTPの編集経路は置換せず、全保存経路への適用は別途必要。
権威付き読取は不一致や期限切れの参照を拒否する。

内部の `reconcileBattle` は途中失敗後に対戦の書込みを再実行せず参照を修復する。
所有者付きlive読取で指定revisionを照合し、M03の確定日時を使って全参照を
元日時のCASで一括更新する。呼出元の元日時は比較条件だけで、新しい期限には使わない。
修復済み参照への再試行は同じ日時を返す。後退・終了の取消・期限切れの復活・
清掃済み参照の再作成は拒否し、保存後にもM03を照合して並行変更を検出する。
読取/修復の時刻で期限を延長しない。公開HTTP入口は追加しない。
ローカルruntimeに `battles` と信頼済みホストの `battleOwner` 検索を渡した場合、
日次入口は保存済み参照を対戦単位で列挙し、更新/清掃の前にこの修復を試行する。
参照列挙や所有者検索より前に、直接更新入口と共通の設定検査で対象種族、
重複、応答形式、名前resolverと時刻を検証する。不正設定では修復もしない。
対象リストと更新時刻は修復前にコピーし、その値を日次更新まで引き継ぐ。
更新がnot-dueでも修復を行い、再起動後も保存済み参照から再開する。
所有者が不明・不一致・権威行が失効済みなら修復せず、保存/権威読取の例外では
入口を失敗させ、清掃へ進まず次回に再試行する。確定済みM03更新を再実行しない。
所有者検索はリクエストやbackup由来にせず、本番構成ではこの合成runtimeを接続しない。

## M06 HTTP保存後の参照伝播（ローカル合成構成）

内部注入されたmeta runtimeがある場合だけ、認証済みtemporary edit/finish/import/syncの
成功後にM03の所有者付きlive読出しと確定revisionを用いて参照を修復する。
参照保存の失敗で確定済み対戦更新の応答を失敗へ変えず、対戦更新を再実行しない。
参照の利用時には別途live権威を再照合する。既定のdeploymentには注入しない。
対戦別参照を選択・復元する公開APIは承認後にローカル構成へ実装した。

## M06 ローカル対戦別参照の接続

承認済みの独立DDL `packages/meta/migrations/0000_meta.sql` と
`DurableMetaStorage` / `DurableBattleMeta` は、合成SQLite/R2に限定した永続portの
実装である。`createDurableMetaRuntime` を既存 `createWorker` / `createApi` に
明示注入すると、合成構成で日次更新・版読取・対戦参照を永続portへ接続できる。
SQLの参照在庫を再起動後も列挙し、信頼済み所有者検索とM03のlive読取を用いて
not-dueでも元日時/revision CASで修復する。修復例外では更新・清掃を中断する。
準備本文欠損時の自動回復は未完了。
本番binding・認証DB・長期resources DB・backupへの参照追加は行っていない。
SQL内の全値CASとready条件で公開し、R2本文のhashと正規化契約を再検査する。
清掃は全datasetの最新/前版と生存対戦参照を再確認し、deletingへfenceしてから
R2を削除する。削除の途中失敗は次回に再試行し、incarnationごとのkeyとSQL照合で
古い清掃による新objectの消去を防ぐ。preparingは清掃しない。
単一writerが本文を保存済みなら他instanceが再読取からreadyへ進められるが、
本文なし/不正のpreparingは保持され続けるため、全保存面の保持保証は未達である。
対戦参照はM03のowner付きlive読取・revision・元日時・期限を復元前後に照合し、
日時を変更せずに必要な種族だけを読む。詳細と検証結果は[M06受入照合](M06.md)。

認証・承認済みの `POST /api/temporary/:battleId/meta` は `{revision, speciesId}`
だけを受け、M03の所有者付きlive対戦を確認して現在正常版の必要種族だけを保持する。
`GET` 同経路は `revision` と `speciesId` を受け、保存済み参照をサーバーで検索し、
復元前後に所有者・revision・元日時・期限を照合する。読取で日時を延長しない。
全応答はno-store。ローカルruntimeの明示注入だけで有効になり、deploymentでは無効。
二保存先をまたぐtransactionは提供せず、不一致の参照は読取拒否する。
全保存面・媒体履歴の消去と最新UIの通常ホスト検証は引き続き未完了。

M07の推定Workerホストは `packages/inference/src/host.ts` とブラウザ起動用の
`browser.ts` に分離する。固定マスター・版・候補プール・権威期限を専用Workerへ
渡し、ready後に最新の要求だけを送る。取消・要求ID・revision・版・対象・結果期限を
照合し、期限タイマー・通信失敗・明示disposeでWorkerとリスナーを解放する。
送信した観測は無効化状態でも保持期限に含め、権威期限との最短期限で破棄する。
取消・要求置換でも送信済みデータの期限を延長せず、期限切れ観測の送信は拒否する。
対戦終了・ログアウト・環境参照変更では呼出側がdisposeし、既存一時領域も失効させる。
製品画面・保存処理からの接続は未実装であり、このホストのみで7日削除完了としない。

M07の有限候補生成は `packages/inference/src/candidates.ts` に置き、固定M01
カタログと明示された能力配分から技・特性・道具を列挙する。M02の合法性・能力値
計算を再利用し、訪問予算で生成を打ち切る。`inferGeneratedCandidates` は生成の
未完了を検索へ引き継ぎ、供給済み候補を全探索しても矛盾と断定しない。
生成scopeは検索reportに残す。製品UIには別途有限profile・訪問数・供給数・完了状態を
表示し、生成未完了はhostの `poolComplete` でWorkerへ渡す。公開InferenceResultの
search.cutoffReasonにも打切りを残し、供給候補の探索終了を全生成完了と扱わない。
## M07の限定した製品Worker入口

一時情報画面の確認済み観測は、保存時の対象個体と有限に拡張した候補を独立した推定Workerで
評価できる。`observationInferenceModel.ts` が権威envelope、観測版・対象・revisionを
既存ホストに渡し、非同期カタログ取得後にも期限を検査する。取消・画面の非表示・
対象変更で旧応答を無効化しWorkerを破棄する。結果は画面の一時表示のみ。
環境候補探索・推定結果保存・7日削除全体の製品結合は未完了（`docs/M07.md`）。

観測v1は任意の `actionOrder` を持てる。省略は旧データのまま保持し、nullは
記録解除を表す。対象個体のbefore/after、同優先度、トリックルーム、両側の
おいかぜを保存する。不明条件はnullとし、独立した行動ログは作らない。
ダメージと別のイベントは `type: "speed"`, `payload: null` の観測として手動登録できる。
この種類では `actionOrder` は必須で、ダメージ計算もHP尤度評価も呼ばない。
観測の編集画面で種類を切り替え、HPを保存せず行動順だけを保存する。
同じ一時情報契約でJSON作成・同期・推定・結果保存・再読込・期限拒否を扱う。
旧damageの正規化順序は保持し、既存保存キャッシュのsource照合を壊さない。
既存一時保存の編集・revision・同期・失効・復元拒否を再利用し、観測と別の期限や
長期保存先を設けない。`observed-speed.ts` が観測時の個体・状態・天候をM02の
実効速度計算へ渡す。未対応の相手速度はnullとし、制約に使わない。
M02は未実機検証なので、観測の信頼度にかかわらず速度制約を検証済みに昇格しない。
同じeventIdのダメージと速度は既存の相関イベント抑止で二重加重を防ぐ。

M07の製品入口は既存の対戦スコープM06 GETを対戦ID・revision・種族で読む。
新しい参照の作成や最新統計への置換は行わず、M06の所有者・期限照合を再利用する。
応答を既存の `parseMetaResponse` で検証し、返された環境版をWorker要求に固定する。
`meta-prior.ts` は技周辺頻度の平均と、既知の特性・道具・性格・配分周辺頻度の
算術平均を近似スコアにする。結合確率とは解釈せず、未掲載・0%でも除外しない。
欠損・不正応答・取得失敗は未掲載重みに戻し、取得後に対戦期限を再検査する。
取消・unmountでは取得signalもabortする。
製品入口は版一致したカタログから、保存時のレベル・性格を固定し、保存配分・無配分・
各能力だけの配分端点（最大32点かつルール合計上限以下）の最大8配分を供給する。
合法な技・特性・道具の各組合せ内で配分を交互に訪問し、既定128訪問で生成して
同じM06近似重み付けへ渡す。全配分の網羅や配分の真の確率を意味しない。
利用者は生成訪問上限を128/1024/4096から選び、明示実行で探索範囲を拡張する。
選択だけでは実行中の要求を変更しない。製品入口は許容値以外を取得前に拒否する。
カタログ欠損・未対応で拡張できない場合は保存時候補を保持し、生成未完了とする。
候補列挙は推定Worker内で分割実行する。UI側は最大8配分の仕様だけを作る。
環境上位は周辺頻度による合法な近似構成であり、全合法構成の完全列挙ではない。
同一観測・推定・M06参照の終了7日境界と復元抑止は合成SQLite/R2で検証済み。
本番媒体の保持保証はM06/M10公開前ゲートとする（M07.mdの受入表を参照）。

M07のInferenceResult v1は任意のevidence配列で候補別・イベント別の適用根拠を
Worker境界を越えて保持する。旧形式は根拠なしのまま読み、根拠を捏造しない。
画面の各能力値範囲は返された候補集合から算出し、端点の同時成立を保証しない。
根拠は一時推定payloadの一部であり、長期バックアップや環境統計に転記しない。

M07の表示結果は4モード（最有力・先頭近似スコアの10%以上・全表示候補・指定候補）で
観測時の仮想計算へ明示適用できる。`inferenceCalculationModel.ts` が確認済みenvelopeと
結果の対象・revision・計算版・観測ID・期限を照合し、対象役割のbuildだけをコピー上で
置換する。`InferenceCalculation.tsx` はM05の計算runnerとM02の別計算Workerを再利用する。
モード変更・unmount・権威/観測/結果の最短期限で旧計算と表示を破棄する。
未対応や未探索から耐久保証を導かず、観測・判明情報・実際の状態を書き換えない。
最新対戦状態への適用は後述の「M07 最新状態での明示比較」に従う。
生成結果は観測と同じ一時payloadへ保存し、編集・終了で無効化する。

推定の準備段階も、権威envelopeと観測の最短期限をタイマーで監視する。
カタログやM06参照の取得待ち中でも期限一致で取消し、表示を失効させる。
非同期取得は取消signalとのraceで待機し、取消を無視するloaderがあっても
推定の準備フレームを終了し、遅い応答でWorkerや結果を復活させない。
既存のカタログ取得自体は独立して完了できる。環境参照のfetchはsignalでabortする。
手動取消・画面破棄・Worker失敗でも同じタイマーとlistenerを解放する。

### M07 分割生成の製品入口

推定Workerの初期化snapshotは任意の有限profile生成指定を受け取れる。
候補生成は同期APIと共通の遅延iteratorを使い、既定32訪問ごとに制御を返す。
Workerの取消・要求置換・期限検査は生成段階から有効とし、生成打切りは
検索完了によって解消しない。生成progressの探索数は生成訪問数であり、
`candidate-generation` を段階識別に使う。製品画面も有限profileとM06応答をWorkerへ渡し、
product-supply.tsで分割生成・重み付けを実行する。progressの任意generation診断は
生成完了後の範囲を通知し、画面は生成訪問数と候補探索数を区別する。
欠損時は保存候補へfallbackし、取消・失効は成功へ変換しない。
ブラウザ製品検証・性能測定の既存ホスト記録とsandboxでの再実行制限はM07.mdを参照。

推定画面の判明情報は観測と同じ時点の制約を手動入力し、実行時にスキーマ検証した
snapshotをWorker要求へ渡す。対象個体の不一致はカタログ読込前に拒否する。
準備中のドラフト変更は送信制約へ反映しない。長期の判明情報を消費済み持ち物などの
観測時状態へ自動転用しない。

観測v1の任意 `savedInference` は、正規化した観測原本のJSON、適用した判明情報、
推定結果を同じ一時payloadに保持する。旧形式は変更しない。結果の対象・観測ID・
計算版を照合し、期限は観測と同一とする（独立した保持期限を作らない）。保存入口は
起点revisionと観測SHA-256も照合し、非同期処理前に入力を複製する。
既存TemporaryView.editとsession.saveTemporaryの所有者・revision CASを再利用する。
観測編集で関連結果を除去し、再推定ではキャッシュをWorker入力から除く。
対戦終了の共通SQL CASも関連結果を除去する。長期バックアップへの経路は追加しない。
このキャッシュは計算の検証済み状態を昇格する証拠ではない。

推定Workerの候補供給では、認可済みM06応答の種族・版・形式を再検査し、
技・特性・道具の周辺頻度順を有限profile列挙の各軸へ適用する。
同頻度はID順、欠損・不正・版不一致は従来のカタログ順へ戻す。
外部IDで合法集合を増減せず、ゼロ頻度・未掲載・道具なしも探索対象に残す。
組合せ全体の頻度順や実在構成を保証せず、周辺頻度の積も使用しない。
分割生成の訪問予算・取消・期限・未探索診断は引き続き同じ契約を使う。

### M07 等価診断の輸送

推定v1結果の任意 `equivalenceGroups` は、個別観測・判明制約の評価後に
検証済み計算で等価と証明できた候補のIDと合算近似重みを運ぶ。
適用範囲は `evaluated-contexts` に限定し、未検証・未対応・根拠不完全では
候補を個別に保持する。Worker応答と観測に関連付ける保存結果で同じスキーマを使う。
全候補の重複のない分割と重み整合を検証し、元候補と根拠は削除しない。
画面は診断を表示するが、計算モードは引き続き個別候補を選択する。
診断は観測と同じ一時payloadで失効し、保持期間を延ばさない。

### M07 最新状態での明示比較

4モード比較は観測時と端末の同期済み最新状態を選べる。最新状態では観測の2個体・技・
急所指定を保持し、同じ対戦ID・計算版の `battleContext` を生成する。対象候補のIDは
対戦個体IDへ対応付け、不明状態を維持する。比較対象の自分側は開始時構築、相手側は
観測時構築を仮定する。Worker応答前と表示中に端末snapshotを再検査し、変更・終了・
削除・未同期編集で計算を取り消す。再計算には明示適用が必要で、観測や判明情報は更新しない。

### M07 製品推定の性能計測契約

性能試験は製品画面のsubmitから最終候補のDOM反映までを実時計で測定する。
合成HTTP fixtureのみを用い、推定Workerは製品bundleを起動する。
新しいdocumentの初回と、同じdocumentで取消後の再推定を各30回記録する。
製品は毎回Workerを作り直すため、再推定もWorkerのwarm測定ではない。
初回500ms・詳細2秒の既存予算、nearest-rank p95、最大、入力版と実行環境を記録する。
traceを無効にし、他の性能試験と直列に実行する。共有CIの測定を基準機の合格や
実機精度の証明に使わず、Worker heapと操作中の取消応答は別途検証する。

## M09 本人履歴のJSON書き出しと保存前検査

`packages/history/src/export-json.ts` の `buildHistoryExport` と
`exportHistoryJson` は、同期層が本人の認証済みコレクションから取得した終了済み
対戦だけを、`schemaVersion: 1`, `kind: "history-export"` の版付きJSONへ書き出す。
対戦の開始日時降順、同じ開始日時はID昇順とする。各対戦は既存の長期保存契約から
既知の項目だけを複製し、版、構築・個体参照、開始時構築、選出、判明情報、結果を
保持する。null、未確認選出、`{kind: "unknown"}` の持ち物を確定値へ置き換えない。

一時観測・推定、仮想計算、所有者情報など長期保存契約にない項目は出力へ含めない。
終了済み・保存契約の階層関係は既存の `battleSchema` で検証し、未終了の対戦は
書き出さない。原本は変更しない。書き出し結果の保存前検査と再取込はこの処理に
含めず、後続の検査境界で扱う。

`packages/history/src/import-json.ts` の `parseHistoryJson` は、保存・取込前の版付きJSONを
既存の長期保存契約だけで再検査し、終了済み対戦を開始日時降順・同日時はID昇順で返す。
入力を変更せず、空の履歴も受け付ける。単一JSONはUTF-8で1,048,576 bytesまでとし、
超過、JSON構文破損、任意の階層のオブジェクトキー重複、未知版、ルートや対戦内の未知キー、
非終了対戦、同一対戦IDの重複を拒否する。推定・観測・所有者・仮想計算の情報も
長期保存契約にないキーとして拒否し、既存値を推定へ置き換えない。書込処理は含めない。

同じ `import-json.ts` の `remapHistoryIds` は、検査済みの `HistoryExport` を複製し、
取込先で使う新UUIDへメモリ上で張り替える。対戦ID、パーティID、メンバーID、開始時構築IDを
それぞれ旧IDから新IDへ一意に対応させ、同じ旧IDは種別ごとに同じ新IDへ解決する。
判明情報の `pokemonId` は対応するメンバーIDへ張り替え、参照欠落・不一致、旧IDとの衝突、
割り当て済み新IDの重複、不正UUIDを拒否する。入力と既存値は変更せず、空履歴では
ID生成関数を呼ばない。結果は開始日時降順・同日時は新ID昇順に正規化する。
DB書込、所有者判定、公開API、画面は含めない。

`POST /api/history/import` は、1,048,576 bytes以下のHistoryExport v1のraw JSONを
fatal UTF-8で復号して受け付け、任意階層の重複キーを拒否する。未終了の対戦や不正入力は拒否し、
ownerはセッションだけから決める。入力を既存の `parseHistoryJson` で検査し、
`remapHistoryIds` で新IDへ張り替えた後、`Resources.importHistory` の単一INSERTで
本人へ一括追加保存する。成功時は200と `{imported,resourceIds}` を返し、空履歴は0件で成功する。
新IDで保存する対戦リソースでは、`revision` をDB列・payloadとも0に初期化する。取込元と開始時構築内の値は変更しない。
DBは承認状態をSQL内でも確認し、全件成功または全件失敗とする。既存行と入力原本は
変更せず、`resource_mutations` は作らない。ID衝突やDB・認可失敗時は全件ロールバックする。
冪等キーを持たないため、再送は新しいIDの別履歴として追加される。

`SyncSession.importHistory` は画面から確認された生JSONを同じ保存前検査に掛け、readyで
本人を確認済みのセッションからだけ `POST /api/history/import` へ送る。取込開始時に定期同期が
進行中なら終了を待ち、その同期が終わった後も ready でなければ送らない。取込中は定期同期と
重ならないようにし、成功応答の `imported` と `resourceIds` が検査済み件数・一意なUUIDに
一致する場合だけ凍結した結果を返す。送信前の拒否と4xxの非成功HTTP応答は保存失敗として返す。
5xx応答、送信時の通信例外と成功応答の読取・検査失敗は、保存済みか確認できない結果不明として返す。
POST後の同期通知失敗は保存失敗へ読み替えない。
`BattleHistory` は確認前と取消で通信せず、有効候補を未保存として更新適用を抑止する。
候補・取込失敗・実行中状態は `SyncStatus` が本人とセッション世代に紐付けて保持し、一時的な
offlineでは履歴画面を隠しても保持し、同じ本人がreadyへ復帰したときに復元する。ログアウト・本人変更・
世代変更時は破棄する。結果不明時は候補を保持し、重複保存の可能性を伝え、利用者が確認した場合だけ
再送できるようにする。
取込成功時だけ候補を消して同じ条件で履歴を再取得する。

`SyncSession.restoreCollection(resourceId, kind, expectedRevision?)` は本人を確認済みのセッションから、
`resourceId` と `kind` を固定した復元要求だけを既存のlease・CAS経路へ接続する。画面で確認した
`revision` を渡し、ローカルの `trashed` の `revision` が表示した `revision` と異なる場合またはローカルに `trashed` がない場合は
`GET /api/resources/:id/state` を取得する。操作主体の所有者を固定したまま応答の `resourceId`、
payloadの `id`・`kind`・`revision` を検証し、削除状態かつ表示した `revision` と一致するリソースだけを復元する。
削除状態でないリソース、`revision` の不一致、認証・所有確認失敗、不正応答、セッション世代変更では書き込まない。
復元以外の未同期操作がある場合は上書きしない。復元要求が通信障害でpendingの間は自動再送し、確定後に
再取得する。編集権取得の409は既存の `CollectionConflictError` として競合扱いにし、通信障害や保存失敗と
区別する。409・blockedの復元要求は、同じ `resourceId` の復元要求だけを対象に状態APIが通常状態を
確認した場合に `adoptConflict` で解消し、再書き込みしない。送信待ちや別操作の要求は保持する。
復元要求が成功した直後の初回ローカル状態読取に失敗した場合も、対象と送信待ちを保持して監視を開始する。
監視中にローカル状態を読み取れなかった場合も待機を維持して次の照合を続ける。編集権取得または状態APIの
410は、通常履歴とゴミ箱の両方で対象が不在なら期限切れと表示する。

`BattleHistory` は本人のゴミ箱にある対戦だけを復元対象にし、復元後に通常履歴とゴミ箱を再取得する。
pendingの間は送信待ちとして表示し、確定後に判定する。対象が通常履歴だけにあれば成功として通常一覧へ
戻す。追加取得は、復元成功時または競合時に初回取得した通常履歴とゴミ箱の両方に対象がなく、410で期限切れを確定する場合、
状態確認失敗時、競合以外の一般失敗時のいずれにも該当しない場合に限り、通常履歴を取得し、そこにも対象がなければゴミ箱も取得する。ゴミ箱に残る場合は上書きせず
競合として再取得した最新一覧を表示する。一覧で通常履歴だけを見つけた場合も、成功表示前に復元競合を再照合し、
状態APIが通常状態なら対象行を照合済みのpayloadに差し替え、削除状態のままなら成功にしない。
送信前の失敗、状態確認失敗、保存失敗は競合と区別して再試行を案内する。再取得に失敗した場合は元の一覧を
保持する。成功時は検索条件を空の有効な条件へ戻し、取得済みの通常一覧をモード切替のeffectで破棄しない。
復元照合で最新一覧を確定したときは、先行する通常の履歴・ゴミ箱検索を中止し、遅延応答で上書きさせない。
復元中に画面を非表示にした場合は結果を表示せず対象を保持し、再表示後に新しい画面世代で照合を再開する。
非表示前に開始した照合結果は反映しない。中止・所有者変更・セッション世代変更後は保持対象も破棄する。
この変更は公開API、DBスキーマ、依存関係を変更しない。
