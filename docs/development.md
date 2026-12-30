# 開発ガイド

## セットアップ

| ツール | バージョン | 備考 |
|---|---|---|
| Node.js | 22（`.node-version`） | 22.18 以上。`script` 命令のワーカーを TypeScript のまま起動するため |
| pnpm | 10.33.2（`packageManager`） | `corepack enable` で自動的に揃う。pnpm 12 は Node 22 同梱の corepack で起動しない（`docs/tips/`） |
| uv | 最新 | Python 3.13 は uv が取得する（`observer/.python-version`） |
| ffmpeg | 最新 | なくてもよい。描く過程を動画と GIF に書き出すときと、そのテストだけに使う |

```bash
./scripts/setup.sh          # --check を付けると、足りないものを調べるだけ
```

`setup.sh` は上のツールがあるかを調べ、pnpm がなければ `corepack enable` で有効にする。uv と ffmpeg がなければ、Homebrew で入れるかを1つずつ尋ねる。Node.js はバージョン管理ツールの使い方が人によって違うので、入れずに知らせるだけにしている。必要なツールがそろうと `pnpm bootstrap` を実行する。何度実行してもよい。

ツールがそろっていれば、`pnpm bootstrap` だけでもよい。`pnpm bootstrap` は `pnpm install`、`pnpm fonts`、`uv sync --project observer`、`lefthook install` を順に実行する。

`pnpm fonts` は文字の描画に使う4つのフォント（約16MB）を `packages/renderer/fonts/` に取得する。リポジトリに入れると履歴が重くなるので、git の対象から外している。取得元の版とハッシュ値は `scripts/fetch-fonts.ts` に固定してある。一致しないファイルなら中止する。フォントがないまま文字を描こうとすると、OS のフォントで代用せずにエラーにする。

## よく使うコマンド

| コマンド | 内容 |
|---|---|
| `pnpm check` | CI と同じ検査一式（生成した型が最新か、Biome、tsc、Vitest、Ruff、mypy、pytest、ADR、フック、ワークフロー） |
| `pnpm check:fast` | Biome、tsc、Ruff だけ |
| `pnpm test` / `pnpm test:watch` / `pnpm test:coverage` | TypeScript のテスト |
| `pnpm test:examples` | お題の作例をすべて描けるか、スクリプトの線が保存したときと同じかを確かめる。時間がかかるので、普段のテストには含めない。CI では作例、DSL、レンダラーを変えたときと、リリースの PR で実行する |
| `pnpm py:test` / `pnpm py:lint` / `pnpm py:typecheck` | Python（observer）の検査 |
| `pnpm fonts` | 文字の描画に使うフォントを取得（取得済みなら何もしない） |
| `pnpm gen` | DSL スキーマから TS の型を再生成 |
| `pnpm eval:offline` | 決定的・リプレイ評価 |
| `pnpm eval:live --suite <スイート> --max-cost-usd 5` | 実モデルでのライブ評価（料金が発生する） |
| `pnpm gaka paint ...` | 実モデルで1枚描く |
| `pnpm prompts` | 各役割に送るプロンプトの一覧を `dist/prompts/index.html` に生成（モデルは呼ばない）。`--open` を付けるとブラウザで開く（macOS） |
| `pnpm gaka replay --case <replay のケース id>` | カセットを間隔を空けて再生し、`runs/` に実行として残す。モデルは呼ばないので料金はかからない。アトリエなどの画面を試すときに使う。`--interval-ms` で間隔（標準は 1500）、`--cassette <ファイル> --brief "..."` で任意のカセット。`--iterations` `--retries` `--image-budget` `--budget-usd` などはケースの設定より優先し、使わないオプションはエラーにする。途中で終わると終了コード 1 |
| `pnpm gaka serve` | `http://127.0.0.1:4173/app/` で履歴とアトリエを開く。縮小した画像、作例の絵、実行の記録から抜き出した要約と詳細は `.cache/gaka/` に保存する。消しても、次に開いたときに作り直す |
| `pnpm gaka export runs/<時刻> [--format png\|jpeg\|svg] [--scale 2]` | 実行の版を画像に書き出す（`runs/<時刻>/exports/` に保存） |
| `pnpm gaka example runs/<時刻> --id <id> --title "..." --category <種類>` | 終わった実行をお題の作例として `config/examples/<id>.json` に保存する。標準は完成とした版で、`--version <反復>` でほかの版を選べる。費用と反復回数は、版を選んでも実行全体のものを記録から取る。スクリプトの線の座標は省き、計算し直した結果を確かめるハッシュ値を残す |
| `pnpm site:build` | `config/examples/` の作例をすべて描き、GitHub Pages で公開するギャラリーを `dist/site/` に作る。描く過程の動画（MP4）も作るので、`ffmpeg` を使う。手元に `ffmpeg` がなければ、動画のないページになる。`dist/site/index.html` をブラウザで開くと、公開する前に見た目を確かめられる |
| `pnpm bench:serve [--runs 200] [--script-every 10] [--old-records]` | `gaka serve` の速さを測る。一時フォルダに試験用の実行を作り、一覧、詳細、画像の時間と容量、その間に別のリクエストが待つ時間を表にする。`--script-every` は `script` 命令で大きくなった絵を混ぜる間隔で、0 なら混ぜない。`--old-records` は、`script` の線を数値ごとに改行していた以前の形式で記録を書く。モデルは呼ばない |
| `pnpm screens [--out dist/screens] [--runs 200]` | `gaka serve` の全画面を Chromium で開き、3つの幅で、明るい配色と暗い配色の画像を `dist/screens/` に保存する。`index.html` を開くと並べて見られる。横のはみ出し、見出しへのフォーカス、キーボードでの操作に問題があれば失敗する。応答が少しずつ届く実行も作り、描き足した絵が正しいことを確かめ、画面に出るまでの時間を測る。動画の書き出しも確かめる（手元に `ffmpeg` がなければ省く）。画像の見た目では合否を決めない。初回は `pnpm exec playwright install chromium` でブラウザを入れる。CI では画面かレンダラーを変えた PR で実行し、画像を成果物 `screens` に残す。モデルは呼ばない |
| `pnpm bundle:check` | レンダラーと DSL の検証をブラウザ用にまとめられるか（Node 専用の import が混ざっていないか）を確かめる |
| `pnpm adr:new <slug> --title "..."` | ADR の雛形を `YYYYMMDD-<slug>.md` の名前で作る |

## Git の運用

- `main` へ直接 push しない。ブランチを切って PR を出す
- コミットメッセージは Conventional Commits（`feat(harness): ...`）。commit-msg フックで commitlint が検査する
- pre-commit: 変更ファイルに Biome と Ruff をかける。スキーマを変えたら生成した型が最新か、ADR を変えたら ADR の形式も検査する
- pre-push: `pnpm check`

## CI/CD

| ワークフロー | 起動 | 内容 |
|---|---|---|
| `ci.yml` | PR、main への push、merge queue | TypeScript（生成した型が最新か、Biome、tsc、カバレッジ付きテスト、ブラウザ用バンドル）、Python、オフライン評価（結果をジョブサマリーに出す）、リポジトリ全体の検査（actionlint、shellcheck、フックのテスト、ADR、コミットメッセージ） |
| `evals-live.yml` | 手動、毎週月曜 | 実モデルでのライブ評価。`live-evals` 環境の秘密情報を使い、結果を成果物として 90 日保存する。手動実行では入力 `suite` と `case` で対象を絞れる |
| `codeql.yml` | PR、main、毎週 | JS/TS、Python、Actions の静的解析 |
| `release.yml` | main への push | release-please がリリース PR を作り、マージでタグと CHANGELOG を作る |
| `examples.yml` | 作例、DSL、レンダラー、ギャラリーを変えた PR、リリースの PR、手動 | 作例をすべて描けるかを確かめる。描いたギャラリーを成果物 `gallery` として 14 日保存するので、マージの前にダウンロードして見られる |
| `pages.yml` | main への push、手動 | 作例を DSL から描き、[ギャラリー](https://isol178.github.io/gaka/)として GitHub Pages に公開する（オプトイン）。描いた画像と動画はコミットしない |

Dependabot が npm・uv・GitHub Actions の更新を週1回まとめて PR にする。Actions はコミット SHA で固定している。

### 初回にリポジトリ側で設定すること

1. **ブランチ保護**: `main` で、ステータスチェック `TypeScript (lint, types, tests)`、`Python observer (ruff, mypy, pytest)`、`Evals (deterministic + replay)`、`Repo hygiene (workflows, hooks, ADRs, commits)` を必須にする
2. **ライブ評価**: Settings → Environments で `live-evals` を作り、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`（必要なら `OPENAI_API_KEY`）を登録する。必要なら実行前の承認者を設定する。週1回の定期実行はリポジトリ変数 `LIVE_EVALS_SCHEDULED=true` を設定したときだけ動く（1回あたり既定で最大 5 USD）
3. **Pages（任意）**: Settings → Pages の Source を「GitHub Actions」にし、リポジトリ変数 `PAGES_ENABLED=true` を設定する。次に main が変わったときに公開される。すぐに公開するときは、Actions の Pages で「Run workflow」を押す。README の作例の画像は Pages から読み込むので、初回の公開が終わるまでは表示されない
4. **release-please**: Settings → Actions → General で「Allow GitHub Actions to create and approve pull requests」を有効にする。さらに、contents と pull-requests の書き込み権限を持つ fine-grained PAT（または GitHub App のトークン）を `RELEASE_PLEASE_TOKEN` として登録する。既定の `GITHUB_TOKEN` で作られた PR では他のワークフローが起動しないため、1. の必須チェックがいつまでも揃わず、リリース PR をマージできない

## Claude Code

`CLAUDE.md` がプロジェクトの指示、`.claude/settings.json` が権限とフック、`.claude/skills/` が開発スキル。フックの内容は `CLAUDE.md` の「フック」節を参照。フックを変えたら `pnpm hooks:test` を通す。

個人用の上書きは `.claude/settings.local.json` に書く（git の管理外）。

## Google Cloud の Agent Platform で使う

末尾が `-gcp` のプロファイルは、Claude も Gemini も Agent Platform（旧 Vertex AI）を通して呼ぶ。料金は Google Cloud プロジェクトの請求先に従量課金され、`ANTHROPIC_API_KEY` と `GEMINI_API_KEY` は使わない。

1. 課金を有効にしたプロジェクトで Agent Platform の API を有効にする: `gcloud services enable aiplatform.googleapis.com --project <プロジェクト ID>`
2. 呼び出すアカウントに `roles/aiplatform.user`（Agent Platform User）を付ける
3. Claude を使うなら、[Model Garden](https://cloud.google.com/model-garden) で使うモデルを有効にし、規約に同意する
4. ローカルの認証情報（Application Default Credentials）を用意する: `gcloud auth application-default login`
5. `.env` の `GOOGLE_CLOUD_PROJECT` にプロジェクト ID を書く

リージョンはプロファイルの `googleCloud.location` で決まる。既定は `global`。`us` や `eu` などに変えると単価が 10% 上がるので、`pricing` も合わせて直す。

`evals-live.yml` は Google Cloud の認証に対応していない。CI のライブ評価では API キーのプロファイルを使う。

## Claude Code の workflow で描く

末尾が `-workflow` のプロファイルは、API を呼ばずに依頼をファイルに書き出し、応答が置かれるのを待つ。応答は Claude Code の workflow（`.claude/workflows/gaka-paint.js`）が、依頼1件につき1つのサブエージェントに書かせる。検証、再試行、描画、比較はほかのプロファイルと同じくハーネスが行う。料金の代わりに、Claude Code のプランの使用量を使う。

1. Claude Code の `/config` で Dynamic workflows を有効にする
2. ターミナルで描き始める。Planner は省くと Painter と同じプロファイルになる

   ```sh
   pnpm gaka paint --auto --iterations 3 --brief "..." \
     --painter claude-haiku-5-5-workflow --critic claude-haiku-5-5-workflow
   ```

   役割ごとに別のモデルにできる。例えば `--planner claude-haiku-5-5-workflow --painter claude-opus-5-6-workflow` とすると、Painter だけを Opus 5.6 が受け持つ

3. ターミナルに出た `/gaka-paint <mailbox フォルダ>` を、同じリポジトリで開いた Claude Code で実行する

`pnpm gaka serve` の「描き始める」画面からも始められる。すべての役割で末尾が `-workflow` のモデルを選ぶと、予算の上限なしで始まり、同じコマンドがアトリエに出る。

- トークン数を受け取れないので、使用量と費用は「記録なし」になる。`--budget-usd` は使えないので、終了時期は `--iterations` で決める
- サブエージェントには Claude Code 側の指示と `CLAUDE.md` も渡るので、API で描いた絵と同じ条件にはならない。モデルの比較には使わない
- 計画の承認などで人の返事を待つ間も、ワークフローは次の依頼を待つ。約2時間依頼が届かなければ終わる。途中で終わったときは同じコマンドをもう一度実行すると、未回答の依頼から再開する。前のワークフローが動いている間は二重に実行しない
- 1件の応答を30分待っても届かなければ、実行は失敗で終わる

## 新しいモデルを追加する

1. `config/models/<id>.json` に能力プロファイルを書く（スキーマは `packages/harness/schema/capability-profile.schema.json`）
   - `adapter` は Anthropic なら `anthropic`、OpenAI なら `openai`、Google なら `google`（いずれも公式 SDK）。自前の SDK を持たない OpenAI 互換サーバー（Ollama、vLLM、llama.cpp など）は `openai-compatible` と `baseUrl`（HTTP で接続）
   - 公式 SDK のある別のプロバイダーを足すときは、`packages/harness/src/model/sdk.ts` にアダプターを足し、スキーマの `adapter` に値を追加する（ADR 0003）
   - Agent Platform を通すときは、`adapter` を `anthropic` か `google` にし、`apiKeyEnv` の代わりに `googleCloud`（`projectEnv` と `location`）を書く。`apiKeyEnv`、`baseUrl` とは併用できない
   - `pricing` は提供元の料金表の値を書く（費用の集計と、ライブ評価の費用の上限の判定に使う）
   - 1回の応答の上限（思考を含む出力トークン数）は `maxOutputTokens` に書く。省くと、Anthropic は 16,000、ほかは提供元の既定になる
   - 画像のトークン単価は `imageTokensPerMegapixel` に書く。小さい画像を一律の料金で数える提供元（Gemini は 1枚 258 トークン）は `imageTokensMinPerImage` も書く
   - 画像を読めないモデルは `vision: false`。Critic に使うと数値だけの観察に切り替わる
2. `pnpm test` でプロファイルの検証が通ることを確かめる
3. `evals/suites/live-mvp.json` の `pairs` に足す（安価なモデルなら `live-haiku.json` のような安価なベンチマーク用スイートを作ってもよい）
