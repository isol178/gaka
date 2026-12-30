---
status: "accepted"
date: 2026-12-29
decision-makers: [Haruki Inaba, Claude]
consulted: []
informed: []
---

# 0007. 描画スキルは Agent Skills の形式に従い、役割別の資料をハーネスが読み込む

<!-- 起票シグナル: S1,S3,S4 -->

## Context and Problem Statement

構図、彩色、画風などの描画技法を、後から足せる形で管理したい。今の画風メモは同じ文面が3つの役割に渡るので、Planner の決め方、Painter の描き方、Critic の見方を分けられない。一方、Agent Skills の標準形式には役割の区別がなく、詳しい資料はモデルがファイルを読んで取り込む使い方が一般的である。Gaka はモデルにファイルを読むツールを求めないので、形式と読み込み方を決める必要があった。

## Decision Drivers

- Claude Code などで標準になっている形式と互換性を保ち、独自の拡張を最小限にする
- 必要になった段階で必要な分だけを読み込む（段階的開示）
- モデルに求めるのは、テキストの JSON だけ（モデル非依存）
- 役割ごとに違うノウハウを渡しながら、狙いは共有する

## Considered Options

- Agent Skills の形式に従い、`references/` の役割別ファイルをハーネスが読み込む
- Agent Skills の形式に従い、読む資料をモデルに選ばせる
- `skill.json` と役割別ファイルからなる独自の形式を作る
- 今までどおり、画風メモに書く

## Decision Outcome

Chosen option: "Agent Skills の形式に従い、`references/` の役割別ファイルをハーネスが読み込む", because 標準の形式のまま役割ごとに渡し分けられ、ツール呼び出しも要らないから。to achieve 互換性とモデル非依存の両立, accepting モデルが自分の判断で追加の資料を読めないこと。

- 独自の拡張は、`references/` の `planner.md`、`painter.md`、`critic.md` というファイル名だけとする。`SKILL.md` に独自の項目は足さない
- `SKILL.md` の本文には、共通の狙いと、作業ごとに読む資料の案内を書く
- 一覧では名前と説明だけを使い、選ばれたら本文を、呼び出しを組み立てるときに担当の資料だけを読み込む
- 要件定義は Planner の呼び出しだが、`critic.md` を渡す。要件に描き方を書かないという ADR 0006 の決定を守るため
- `scripts/` は実行せず、`allowed-tools` は無視する

### Consequences

- Good, because スキルを足すのに、コードの変更が要らない
- Good, because `SKILL.md` に案内があるので、ファイルを読めるほかのエージェントでも同じスキルを使える
- Good, because 使わないスキルと、担当外の資料は、入力トークンを増やさない
- Bad, because `SKILL.md` の案内とハーネスの対応表が食い違っても、実行時にはハーネスの対応が優先される
- Bad, because 役割別ファイル以外の資料やスクリプトに頼る既存のスキルは、本文しか使えない
- Bad, because 呼び出しは毎回独立しているので、選んだスキルの本文を呼び出しのたびに送る

### Confirmation

- P1 のテストで、5種類の呼び出しに対応する資料だけが渡ることと、スキルなしのプロンプトが変わらないことを確かめる
- 同梱のスキルが標準の必須項目と命名規則を満たし、`SKILL.md` から3つの役割別ファイルへの案内があることを、テストで確かめる

## Pros and Cons of the Options

### Agent Skills の形式に従い、`references/` の役割別ファイルをハーネスが読み込む

- Good, because どのモデルでも同じ資料が確実に渡り、実行を再現しやすい
- Bad, because 読み込む資料の範囲が固定される

### Agent Skills の形式に従い、読む資料をモデルに選ばせる

- Good, because 任意の資料を、必要なときに使える
- Bad, because ツール呼び出しに頼るか、資料を選ばせる往復を毎回足す必要がある
- Bad, because モデルが資料を読み忘れることがある

### `skill.json` と役割別ファイルからなる独自の形式を作る

- Good, because Gaka に必要な項目を自由に決められる
- Bad, because ほかのエージェントと共用できず、書き方も覚え直す必要がある

### 今までどおり、画風メモに書く

- Good, because 追加の実装が要らない
- Bad, because 役割ごとに分けられず、技法を組み合わせて再利用しにくい

## More Information

- **Confidence**: 中。形式の互換性は仕様で確かめたが、役割別に分ける効果は測っていない
- **Re-evaluation triggers**: 役割別に分けた版が、本文にまとめた版より選ばれない場合。役割別ファイルに収まらない技法が増えた場合。Agent Skills の仕様が変わった場合
- **References**:
  - [Agent Skills の仕様](https://agentskills.io/specification)（2026-12-29 に確認）
  - [対応クライアントの実装ガイド](https://agentskills.io/client-implementation/adding-skills-support)（2026-12-29 に確認）
  - `docs/plans/painting-skills.md`
  - `docs/decisions/0006-planner-turns-findings-into-requirements.md`
