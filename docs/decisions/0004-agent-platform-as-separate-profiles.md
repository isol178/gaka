---
status: "accepted"
date: 2026-12-25
decision-makers: [Haruki Inaba, Claude]
consulted: []
informed: []
---

# 0004. Agent Platform への接続は別プロファイルにし、リージョンを固定する

<!-- 起票シグナル: S2,S4 -->

## Context and Problem Statement

API キーの前払いクレジットではなく、Google Cloud の従量課金で Claude と Gemini を使いたい。Agent Platform（旧 Vertex AI）を通せば両方をプロジェクトの請求先にまとめられるが、同じモデルでも認証方式と課金先が変わり、リージョンによって単価も変わる（`global` 以外は 10% 高い。出所: [Claude のエンドポイント](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)、[Agent Platform の料金表](https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing)）。どちらの接続先を使うかをどこで指定するか、決める必要があった。

## Decision Drivers

- どちらに課金されるかが、実行前にも、実行後の記録からも分かる
- `pricing` を使う費用の集計、`--budget-usd`、ライブ評価の費用の上限が実際の単価とずれない
- 既存の API キーでの接続と、評価スイートの意味を変えない
- 公式 SDK を使い、`sdk.ts` に閉じ込める（ADR 0003）

## Considered Options

- 接続先ごとに別のプロファイルを作り、リージョンもプロファイルに書く
- 1つのプロファイルのまま、環境変数で接続先を切り替える
- `anthropic-vertex` のような新しい `adapter` の値を足す

## Decision Outcome

Chosen option: "接続先ごとに別のプロファイルを作り、リージョンもプロファイルに書く", because プロファイルの id だけで接続先と単価が決まり、課金先の取り違えと費用計算のずれを防げるから。to achieve 課金先と費用の追跡しやすさ, accepting 同じモデルのプロファイルが2つになり、値の更新が2か所になること。

- 能力プロファイルの `googleCloud` に、プロジェクト ID を読む環境変数の名前（`projectEnv`）とリージョン（`location`）を書く。`apiKeyEnv`、`baseUrl` との併用はスキーマで拒否する
- 用意するプロファイルは id の末尾を `-gcp` とし、リージョンを `global` にする
- プロジェクト ID は個人の環境に依存するので、プロファイルには書かず環境変数から読む
- API キーのプロファイルでは `enterprise: false` を明示する。省略すると、`@google/genai` は環境変数 `GOOGLE_GENAI_USE_ENTERPRISE` に従って接続先を切り替えるため

### Consequences

- Good, because どの接続先を使ったかが、`recap.md`、`cassette.json`、ライブ評価の結果に残るプロファイルの id で分かる（`session.json` には id が残らない）
- Good, because 環境変数に API キーが残っていても、`-gcp` のプロファイルでは使われない
- Good, because リージョンと単価を同じファイルで管理できる
- Bad, because モデルの単価や画像トークンの値を変えるとき、2つのプロファイルを直す必要がある
- Bad, because リージョンを変えるには、環境変数ではなくプロファイルの編集が要る
- Bad, because `@anthropic-ai/vertex-sdk` への依存が増える

### Confirmation

- `packages/harness/test/adapters.test.ts` の「Google Cloud Agent Platform」が、送信先の URL、API キーを送らないこと、`apiKeyEnv` などとの併用の拒否、環境変数で接続先が変わらないことを検査する
- `packages/evals/test/evals.test.ts` が、`GOOGLE_CLOUD_PROJECT` がないときにライブ評価をスキップすることを検査する
- `location` と `pricing` の組み合わせが正しいことは自動では検査できない。プロファイルを変えるときに料金表と照合する

## Pros and Cons of the Options

### 接続先ごとに別のプロファイルを作り、リージョンもプロファイルに書く

- Good, because 接続先、リージョン、単価の対応がファイルに残る
- Good, because 同じ評価の中で2つの接続先を比べられる
- Bad, because プロファイルの内容が重複する

### 1つのプロファイルのまま、環境変数で接続先を切り替える

- Good, because プロファイルが増えず、評価スイートを変えずに切り替えられる
- Bad, because 同じ id の結果に2つの接続先が混ざり、課金先を記録から判別できない
- Bad, because リージョンを環境変数で変えると、`pricing` と実際の単価がずれる

### `anthropic-vertex` のような新しい `adapter` の値を足す

- Good, because 接続先の違いが `adapter` に表れる
- Bad, because リクエストの組み立てと応答の対応づけは同じなのに、アダプターの種類だけが増える
- Bad, because リージョンと単価の対応を残すには、結局プロファイルも分ける必要がある

## More Information

- **Confidence**: 中。送信内容はテストで確かめたが、実際の Agent Platform への呼び出しはまだ試していない
- **Re-evaluation triggers**: 実際の呼び出しで認証や応答の違いが見つかった場合。プロファイルの重複で値の更新漏れが起きた場合。CI のライブ評価でも Agent Platform を使う場合（Workload Identity 連携などの認証が要る）
- **References**:
  - `docs/decisions/0003-official-sdks-for-major-providers.md`（公式 SDK を使う方針。この ADR でも変えない）
  - `packages/harness/src/model/sdk.ts`、`packages/harness/schema/capability-profile.schema.json`
  - `docs/development.md` の「Google Cloud の Agent Platform で使う」（初期設定の手順）
