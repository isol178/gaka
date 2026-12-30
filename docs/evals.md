# Evals

Gaka の評価は3層に分かれる（理由は [ADR 0002](decisions/0002-three-tier-evals.md)）。

| 層 | 確かめること | モデル | 実行 | CI のゲート |
|---|---|---|---|---|
| deterministic | スキーマ、描画の決定性、観察指標 | 使わない | 毎 PR | する |
| replay | ループ全体（再試行、レイヤー置換、観察条件、画像トークン予算） | 記録した応答 | 毎 PR | する |
| live | 絵の質と効率（モデル × 観察条件） | 実モデル | 手動・毎週 | しない |

```bash
pnpm eval:offline                                    # deterministic + replay
pnpm eval run --suite evals/suites/replay.json       # スイートを指定
pnpm eval run --tier replay --case retry-then-done-C # ケースを指定
pnpm eval:live --suite evals/suites/live-haiku.json --max-cost-usd 2  # ライブ評価（料金が発生する）
```

結果は `evals/results/<runId>/` に出る（git の管理外）。

- `results.jsonl`: 1ケース（ライブでは1回の実行）につき1行
- `summary.json`: 合否の集計と、ライブ評価のセルごとの平均
- `cassettes/<suite>/<case>/<変種>.json`: ライブ評価で各役割が返した応答（リプレイ用カセット）
- `sessions/<suite>/<case>/<変種>/`: ライブ評価の各版の絵と `session.json`
- `report.md`: 人が読むための表。CI ではジョブサマリーに貼られる

## スイートの書き方

スイートは `evals/suites/*.json`。スキーマは `evals/schema/suite.schema.json`（エディタで補完が効く）。

| kind | 層 | 中身 |
|---|---|---|
| `schema` | deterministic | ディレクトリ内の DSL がすべて有効（または無効）か |
| `render-determinism` | deterministic | 同じ DSL を2回描いてピクセルが一致するか |
| `metrics` | deterministic | 観察指標（明度・彩度・エッジ密度など）が範囲内か |
| `replay-session` | replay | カセットでループを回し、状態・反復回数・再試行・最終スコア・画像トークン・見せた画像を検査。`targetScore` で目標点での停止、`budgetUsd` で予算での停止（単価のある `scripted-priced` を役割に指定する）、`from`（と `note`）で途中の版からの分岐、`notes` で途中で入った指示、`style` で画風メモ、`planReviews`（と `expect.planRounds`）で計画の承認も試せる。`maxLayers` と `maxOps` で絵の大きさの上限を付けられる。`expect.changedLayersLast` で最後の反復で描き直したレイヤーを、`expect.finalLayers` で完成した絵のレイヤーの並びを、`expect.painterImagesLast` で Painter に見せた画像を検査できる。`compare` で前の版との比較を有効にし（Critic の応答に、描き直し1回につき2件を足す）、`expect.comparisonLast` で結果を検査できる |
| `live-session` | live | Painter と Critic の組 × 観察条件 × 繰り返しのすべての組み合わせを実行する |
| `critic-probe` | live | 構図の問題を入れた絵（または問題のない絵）を実モデルの Critic に1回見せ、`problem` に挙げた観点の指摘が出るかを記録する。絵は描かない |

### カセット（replay）

`evals/cassettes/*.json` は Painter と Critic の応答を順に並べたもの。`planner` の列を書くと、そのケースは Planner 付きで回る（期待値 `planned` で計画ができたかを検査できる）。ケースに `"requirements": true` を書くと、描き直しのたびに Planner が要件を決めるので、`planner` の列には計画の後に描き直しの回数分の応答を並べる。`"composition": true` を書くと、Critic に視線の順と構図も答えさせる（書かなければ、応答にあっても記録しない）。明暗を3段階に減らした画像 `tones` も、予算に余裕があれば見せる。`usage` を書くとトークン数をその値で記録する（省略時は文字数から見積もる）。

```json
{
  "description": "何を検証するためのカセットか",
  "painter": [{ "text": "<モデルの応答そのまま>", "usage": { "inputTokens": 3000, "outputTokens": 700 } }],
  "critic": [{ "text": "{\"score\": 7, \"done\": true, \"fixes\": []}" }]
}
```

ループの振る舞いを変える変更にはそれを確かめるカセットとケースを足す。既存のカセットを変えるとリプレイ評価の意味が変わるので、Claude Code のフックは Edit/Write の前に確認を求める。

### 実モデルの応答をカセットにする

`pnpm gaka paint` は `runs/<時刻>/cassette.json` に、ライブ評価は結果フォルダの `cassettes/` に、各役割の応答とトークン数をそのまま残す。追加の料金はかからない。拒否や出力上限での打ち切りは `stopReason`、呼び出しの失敗は `error` として残るので、リプレイでも同じところで止まる。

注目すべき挙動（再試行、拒否、計画どおりでないレイヤーなど）が出た実行は、カセットを `evals/cassettes/` にコピーし、`description` を書き直して `replay.json` にケースを足すと、同じ挙動を CI で確かめ続けられる。`gaka paint` は標準で前の版との比較をするので、`--no-compare` を付けずに描いた実行のケースには `"compare": true` を付ける。付けないと、比較の応答が次の講評として読まれて止まる。

## ライブ評価

ライブのスイートは4つある。`pnpm eval:live` にスイートを指定しないと、`live-haiku` と `live-mvp` を続けて回す。実験用の `live-composition-*` は、ほかのスイートの予算を使い切らないよう `"onlyWhenNamed": true` を付けてあり、`--suite` で指定したときだけ回る。

| スイート | 中身 |
|---|---|
| `live-mvp` | コンセプトの MVP 比較。大小のモデルの組み合わせ（Opus / Haiku / Gemini）× 観察条件 A/B/C |
| `live-haiku` | 安価なベンチマーク。全役割を Claude Haiku 5.5 にし、Planner あり・なし × 観察条件 A/B/C を各3回。審査役は `live-mvp` と比べられるよう Claude Opus 5.5 のまま。全体を1回実行して約 1 ドル（`config/models` の単価からの見積もり） |
| `live-composition-probes` | `evals/probes/` の13枚を Critic に3回ずつ見せる。灯台と舟の絵に4種類の問題を1つずつ入れた8枚、元の2枚、意図して対称・余白・平面にした3枚 |
| `live-composition-effect` | 4つのお題を、構図の講評なし、構図の講評あり、さらに Planner の要件ありの3通りで描く。人が一対比較する |

```bash
pnpm eval:live --suite evals/suites/live-haiku.json --max-cost-usd 2   # 安価なベンチマークだけ回す
```

GitHub Actions の `evals-live.yml` を手動で動かすときは、入力 `suite` にスイートの id（例: `live-haiku`）を書くとそのスイートだけ回る。

- `pairs` の各組に `planner` を書くと、その組は Planner 付きで回る。変種名は `planner>painter/critic/条件#回` になる
- `pairs` の各組に `composition` と `requirements` を書くと、構図の講評と、Planner が決める要件を有効にする。変種名には `+composition`、`+requirements` が付く
- `critic-probe` の `found` は、指摘の観点が合ったことしか示さない。Critic に絵を見せられなかった実行には付かない（画像非対応ならスキップ、予算に収まらなければエラー）。入れた問題を本当に指しているかは `fixes` の文を人が読んで確かめる
- `repeatedFixes` は、続けて同じレイヤーに出た修正指示の数。同じ指摘が繰り返された回数の代わりに使う
- 各セル（Painter / Critic / 観察条件）で、ループの最終スコアとは別に、`judge` に指定したモデルが最終画像を同じ基準で採点する（`judgeScore`）。ループ内の Critic に自分の結果を採点させると甘くなるため
- 効率の指標: 反復回数、再試行回数、入出力トークン、画像トークン（観察条件の比較に使う `imageTokens` は Critic の分だけ。Painter の分は `painterImageTokens`）、費用（`config/models` の単価から計算）
- `--max-cost-usd` を超えると、それ以降の実行は始めずにスキップとして記録する。API キーがない組もスキップになる
- ライブ評価は CI のゲートにしない。`evals/baselines/<suite>.json` との差をレポートに出し、人が判断する
- 結果を基準として受け入れるときは `pnpm eval:live --suite <スイート> --update-baseline` を実行し、ベースラインの変更を PR にする。ベースラインを手で編集してはいけない（Claude Code のフックが Edit/Write と代表的なシェルの書き込みを拒否する。レビューでも確認する）。1回も回らなかったスイートのベースラインは書き換えない

### 人による一対比較

`pairs` の隣り合う組の絵を、観察条件ごとに、どちらの設定かを伏せて左右に並べる。左右と順番はシードから決まる。設定の対応は `pairs-key.json` に分けて書くので、答え終わるまで開かない。どちらかの絵ができなかった問題は飛ばす。

```bash
pnpm eval:pairs page evals/results/<runId> evals/suites/live-composition-effect.json  # pairs.html を作る
pnpm eval:pairs tally evals/results/<runId> answers.json                              # ページの回答を集計する
```

## コンセプトの主要な問いとの対応

| 問い（コンセプト 12章） | 見る指標 |
|---|---|
| 何回見て直せば質が頭打ちになるか | `maxIterations` を変えたときの `judgeScore` |
| 観察戦略で質とトークンの関係はどう変わるか | 条件 A/B/C ごとの `judgeScore` と `imageTokens` |
| その傾向はモデルが変わっても成り立つか | `pairs` ごとの上記の比較 |

## 今後追加するもの

- 人による一対比較の結果から Elo を計算する
- お題との類似度スコア
- 文字組み（第2段階）のレイアウト検査ケース
