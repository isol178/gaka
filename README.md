# Gaka（画架）

LLM が「描く → 見る → 直す」を繰り返して絵を仕上げるためのハーネス。Planner が先に構図・パレット・完成条件を決め、描き直しのたびに指摘を要件へ直す。モデルは筆致 DSL（JSON）で描き、ハーネスが検証・描画・観察し、別のモデルが講評する。特定のモデルやベンダーに依存せず、画像トークンを節約しながら少ない反復で質を上げることを目指す。

[![Gaka で描いた作例を並べた画像](https://isol178.github.io/gaka/sheet.webp)](https://isol178.github.io/gaka/)

1枚ずつのお題と大きな画像は、[作例のギャラリー](https://isol178.github.io/gaka/)で見られる。リポジトリに置くのは DSL（[`config/examples/`](config/examples/)）だけで、画像は `main` が変わるたびに GitHub Actions が描いて公開する。

## クイックスタート

Node.js 22.18 以上を入れてから、次を実行する。

```bash
./scripts/setup.sh  # 足りないツールの確認、依存とフォント（約16MB）の取得、git フックの導入
pnpm check          # CI と同じ検査一式
pnpm eval:offline   # モデルを呼ばない評価（決定的・リプレイ）
```

`setup.sh` は、[uv](https://docs.astral.sh/uv/)（必須）と `ffmpeg`（動画と GIF の書き出しだけに使う）がなければ、Homebrew で入れるかを1つずつ尋ねる。`--check` を付けると、足りないものを調べるだけで何も変えない。

実モデルで1枚描く（API の料金が発生する）:

```bash
cp .env.example .env   # ANTHROPIC_API_KEY などを設定
set -a; source .env; set +a
pnpm gaka paint --brief "夜明けの静かな山の湖" \
  --painter claude-opus-5-5 --critic claude-opus-5-5 --condition C
```

`--condition` は、描いた絵を Critic（講評するモデル）にどう見せるかを選ぶ（[観察条件](docs/usage.md#観察条件)）。

API キーの代わりに Google Cloud の Agent Platform（旧 Vertex AI）を使うと、プロジェクトの請求先に従量課金される。初期設定（[手順](docs/development.md#google-cloud-の-agent-platform-で使う)）のあと、`--painter claude-opus-5-5-gcp` のように、末尾が `-gcp` のプロファイルを指定する。

API キーを使わず、Claude Code のプランの使用量で描くこともできる（[手順](docs/development.md#claude-code-の-workflow-で描く)）。

描いた絵と記録は `runs/<時刻>/` に保存される。描いている間は、別のターミナルで `pnpm gaka watch` を実行し、表示されたアドレスをブラウザで開くと、途中の絵を見られる。

## できること

| したいこと | コマンド | 詳細 |
|---|---|---|
| お題から描く | `pnpm gaka paint` | [描く前の設定](docs/usage.md#描く前の設定) |
| 予算を決めて任せきりにする | `pnpm gaka paint --auto --budget-usd <ドル>` | [自動実行と予算](docs/usage.md#自動実行と予算) |
| 描いている様子を見る | `pnpm gaka watch` | [進み具合の確認](docs/usage.md#進み具合の確認) |
| 途中で指示を出す、前の版に戻す | `pnpm gaka note` | [描いている途中の操作](docs/usage.md#描いている途中の操作) |
| ブラウザから描く、履歴を見る、絵を評価する | `pnpm gaka serve` | [ブラウザの画面](docs/usage.md#ブラウザの画面) |
| PNG、JPEG、SVG に書き出す | `pnpm gaka export` | [画像の書き出し](docs/usage.md#画像の書き出し) |
| 描く過程を MP4、GIF に書き出す（`ffmpeg` が必要） | `pnpm gaka export --format mp4` | [描く過程の動画と GIF](docs/usage.md#描く過程の動画と-gif) |
| 途中の版から新しく描き直す | `pnpm gaka paint --from` | [途中の版からの分岐](docs/usage.md#途中の版からの分岐) |

## ドキュメント

- 使い方: [docs/usage.md](docs/usage.md)
- コンセプト: [docs/gaka-concept.md](docs/gaka-concept.md)
- 技術判断（ADR）: [docs/decisions/](docs/decisions/)
- 開発ガイド: [docs/development.md](docs/development.md)
- 開発プラン: [docs/roadmap.md](docs/roadmap.md)
- Evals: [docs/evals.md](docs/evals.md)

## 構成

```
packages/dsl        筆致 DSL の JSON Schema と検証
packages/renderer   決定的な Canvas 2D レンダラー（ブラウザと Node で共通）
packages/harness    Planner → Painter → Validator → Renderer → Observer → Critic のループ、モデル接続
packages/evals      3層の Evals ランナー
observer/           数値指標・サムネイル・クロップ（Python）
config/models/      モデルの能力プロファイル
evals/              評価スイート、記録した応答、ベースライン
```

## ライセンス

[MIT](LICENSE)
