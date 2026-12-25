# Gaka（画架）

LLM が「描く → 見る → 直す」を繰り返して絵を仕上げるためのハーネス。必要なら Planner が先に構図・パレット・完成条件を決め、モデルは筆致 DSL（JSON）で描き、ハーネスが検証・描画・観察し、別のモデルが講評する。特定のモデルやベンダーに依存せず、画像トークンを節約しながら少ない反復で質を上げることを目指す。

- コンセプト: [docs/gaka-concept.md](docs/gaka-concept.md)
- 技術判断（ADR）: [docs/decisions/](docs/decisions/)
- 開発ガイド: [docs/development.md](docs/development.md)
- 開発プラン: [docs/roadmap.md](docs/roadmap.md)
- Evals: [docs/evals.md](docs/evals.md)

## クイックスタート

必要なもの: Node.js 22（`.node-version`）、[uv](https://docs.astral.sh/uv/)、corepack（pnpm は `packageManager` で固定）

```bash
corepack enable
pnpm bootstrap      # 依存のインストールと git フックの導入
pnpm check          # CI と同じ検査一式
pnpm eval:offline   # モデルを呼ばない評価（決定的・リプレイ）
```

実モデルで1枚描く（API の料金が発生する）:

```bash
cp .env.example .env   # ANTHROPIC_API_KEY などを設定
set -a; source .env; set +a
pnpm gaka paint --brief "夜明けの静かな山の湖" \
  --painter claude-opus-5-5 --critic claude-opus-5-5 --condition C
```

API キーの代わりに Google Cloud の Agent Platform（旧 Vertex AI）を使うと、プロジェクトの請求先に従量課金される。初期設定（[手順](docs/development.md#google-cloud-の-agent-platform-で使う)）のあと、`--painter claude-opus-5-5-gcp` のように、末尾が `-gcp` のプロファイルを指定する。

`--planner <profile>` を付けると、描く前に Planner が構図・パレット・レイヤー・完成条件を決める。計画は `plan.json`、各反復の DSL・画像・講評は `runs/<時刻>/` に保存される。モデルの応答は `cassette.json` に残り、料金をかけずにリプレイできる（[Evals](docs/evals.md#実モデルの応答をカセットにする)）。

描いている間は、ターミナル（標準エラー）に反復ごとの点数と描き直したレイヤーが1行ずつ出る。`runs/<時刻>/latest.png` は Painter の応答を描くたびに、`progress.json` は段階が進むたびに上書きされる。別のターミナルで `pnpm gaka watch` を開くと、手元のページ（`http://127.0.0.1:4173/`）で最新の実行を追える。新しい絵が届くたびに、描き直したレイヤーの命令を1つずつ描き足して見せる（筆の再生）。応答を少しずつ受け取れるモデル（いまは Anthropic のアダプター）なら、応答が届き切る前から、命令が1つ閉じるたびに描き足していく。それ以外のモデルやカセットのリプレイでは、届いた応答を筆の再生で見せる。特定の実行を見るときは `pnpm gaka watch runs/<時刻>`。

任せきりにするときは `--auto --budget-usd <ドル>` を付ける（予算なしの `--auto` は受け付けない）。費用は能力プロファイルの単価から実行中に積算し、次の反復でこれまでで一番高い反復と同じだけかかると予算を超えるなら、その前に止める。`--target-score <点>` を付けると、講評の点数がそこに届いた時点で止める（`--auto` なしでも使える）。講評の修正指示が2枚以上のレイヤーにまたがるときや、まだないレイヤーを足すときは構図の大きな変更とみなし、ターミナルで操作しているなら次の反復の前に「続けますか？ [Y/n]」と聞く。`--auto` のとき、または入力を受けられないときは聞かずに続ける。止めた理由と、大きな変更をどう判断したかは `recap.md` に残る。

描いている途中で指示を入れることもできる。見守りページの入力欄から送るか、別のターミナルで `pnpm gaka note runs/<時刻> "空をもっと暗く"` と打つ（実行のフォルダを省くと最新の実行）。指示は実行フォルダの `notes.jsonl` にたまり、次の描き直しで Painter に渡る。Critic の指示も一緒に渡すが、人の指示を優先させる。最初の絵ができる前に送った指示は、最初の描き直しで使う。どの反復で使ったかは記録に残り、`recap.md` の「途中で入った指示」に出る。

レイヤー、命令、領域の数に決まった上限はない。描き込みを抑えて費用を下げたいときは、`--max-layers <枚>` と `--max-ops <個>`（全レイヤーの命令の合計）で上限を付ける。超えた応答は、理由を添えて描き手に返す。1回の応答の長さは、能力プロファイルの `maxOutputTokens` で抑えられる。費用の予算（`--budget-usd`）は、次の反復に進む前と、使えない応答をやり直させる前に確かめる。1回の応答の費用は受け取るまで分からないので、最後の反復の分だけ超えることがある。

途中の版から描き直すときは `--from runs/<時刻>/iter-03.json` を付ける（実行のフォルダを渡すと最後の反復から）。その版の絵と講評を出発点に新しい実行を始め、`--note "<指示>"` を付けると最初の描き直しは講評の代わりにその指示に従う。お題・キャンバス（シードも含む）・計画は元の実行から引き継ぐので、`--brief` は省ける（付ければ差し替わる）。`--planner` は付けられない。レンダラーは決定的なので、同じ版からは同じ絵が出る。どの実行のどの反復から分かれたかは `session.json` に残り、`recap.md` の「系統」で元までたどれる。

毎回伝えたい好み（色の傾向、筆致、雰囲気、避けたいもの）は画風メモに書いておける。`--style <ファイル>` で渡すか、出力先から上にたどって最初に見つかった `GAKA.md` を使う（使わないときは `--no-style`）。メモは Planner と Painter の指示の末尾に毎回付き、Critic には渡さない。4000字まで。「〜の画風で」「in the style of 〜」のように特定の画家や作品をまねる書き方があると、その行を示して実行を止める。この判定は言い回しのキーワードを見るだけなので、指示の側でも「名前の挙がった画家や作品はまねない」と添えている。分岐（`--from`）では元の実行のメモを引き継がず、その時の `--style` か `GAKA.md` を使う。どのメモを使ったかは `session.json` と `recap.md` に残る。

描き始める前に計画を確かめたいときは、`--planner` と一緒に `--approve-plan` を付ける。Planner の計画（構図、パレット、レイヤー、完成の条件）をターミナルに出して答えを待つ。`y` で承認して描き始め、`n` で却下すると何も描かずに終わる。直してほしいことを書くと、その指示と元の計画を Planner に返して作り直させ、新しい計画をもう一度見せる。作り直しは3回まで。答えを待つのでターミナルが要る。`--auto --budget-usd` と組み合わせると、計画だけ人が見て、あとは任せる使い方になる。どの版をどう答えたかは `session.json` と `recap.md` の「計画の承認」に残る。

実行が終わると、何をどう描き進めたか（結果、計画、反復ごとの点数と直したレイヤー、絵の並び、トークンと費用）を `recap.md` にまとめる。モデルは呼ばないので費用はかからない。過去の実行からは `pnpm gaka recap runs/<時刻>` で作り直せる。

## 構成

```
packages/dsl        筆致 DSL の JSON Schema と検証
packages/renderer   決定的な Canvas 2D レンダラー（ブラウザと Node で共通）
packages/harness    (Planner →) Painter → Validator → Renderer → Observer → Critic のループ、モデル接続
packages/evals      3層の Evals ランナー
observer/           数値指標・サムネイル・クロップ（Python）
config/models/      モデルの能力プロファイル
evals/              評価スイート、記録した応答、ベースライン
```

## ライセンス

[MIT](LICENSE)
