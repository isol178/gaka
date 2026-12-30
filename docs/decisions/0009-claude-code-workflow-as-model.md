---
status: "accepted"
date: 2026-12-29
decision-makers: [Haruki Inaba, Claude]
consulted: []
informed: []
---

# 0009. Claude Code の workflow にモデルの応答を書かせ、費用は推定せず「記録なし」とする

<!-- 起票シグナル: S1,S4 -->

## Context and Problem Statement

お題の作例（`docs/plans/web-ui.md` の P4）を、API キーを使わず、Claude Code の workflow を使って描きたい。workflow のスクリプトはファイルもシェルも扱えず、作業はサブエージェントが行う。完了通知にはトークン数の合計が出るが、入出力の内訳はなく、Claude Code 側の指示の分も含む。描画のループをどちらに持たせるかと、分からない費用をどう扱うかを決める必要があった。

## Decision Drivers

- 検証、再試行、描画、比較の実装を二重に持たない
- ハーネスがモデルに求めるのは「テキスト（＋画像）を渡すとテキストが返る」ことだけ、という前提を崩さない
- 作例に、実際には測っていない値を載せない
- 画像を見る役割と描く役割が互いのやり取りを見ない

## Considered Options

- ハーネスがファイルに依頼を書き出し、workflow のサブエージェントが1件ずつ答える
- 描画のループを workflow のスクリプトに書き直す
- workflow は試作だけに使い、作例は API で描く

## Decision Outcome

Chosen option: "ハーネスがファイルに依頼を書き出し、workflow のサブエージェントが1件ずつ答える", because アダプターを1つ足すだけで、ループは今のまま使えるから。to achieve API キーなしでの描画, accepting API で描いた絵と同じ条件にはならず、費用も分からないこと。

- 使用量を受け取れない役割には、記録に `unmetered` を付ける。画面、振り返り、作例では 0 ではなく「記録なし」と出す
- 合計トークン数から費用を推定しない。内訳がなく、ハーネスが送っていない指示の分も含まれるため
- 予算（`--budget-usd`）を超えたかは判定できないので、併用を拒否する。実行の終わりは `--iterations` で決める
- 答えるモデルは依頼に書き、1件ごとに新しいサブエージェントを起動する

### Consequences

- Good, because ループの修正が、どのモデルにもそのまま反映される
- Good, because 役割ごとに別のモデルを選べる
- Bad, because サブエージェントには Claude Code の指示と `CLAUDE.md` も渡るので、モデルの比較には使えない
- Bad, because 指定したモデルが実際に答えたかを、ハーネスからは確かめられない。Claude Code の実行記録で見る必要がある
- Bad, because ターミナルと Claude Code の両方で起動する手間がかかる

### Confirmation

- `packages/harness/test/mailbox.test.ts` が、書き終わる前の応答を読まないこと、1回の実行を通せること、費用が「記録なし」になることを検査する
- `packages/harness/test/examples.test.ts` が、費用の分からない作例に金額を書けないことを検査する

## Pros and Cons of the Options

### ハーネスがファイルに依頼を書き出し、workflow のサブエージェントが1件ずつ答える

- Good, because 変更がアダプターと費用の表示に収まる
- Bad, because ファイルの受け渡しで、待ち時間と後始末が要る

### 描画のループを workflow のスクリプトに書き直す

- Good, because Claude Code だけで完結する
- Bad, because 再試行、版の比較、予算の実装が2つになり、片方だけが直されるおそれがある

### workflow は試作だけに使い、作例は API で描く

- Good, because すべての作例に費用の目安を載せられる
- Bad, because API キーと料金が要る

## More Information

- **Confidence**: 中。湖の絵を3反復、13件の応答で通したが、1枚でしか確かめていない
- **Re-evaluation triggers**: workflow から入出力別のトークン数を受け取れるようになった場合。workflow の仕様が変わり、サブエージェントのモデルを指定できなくなった場合
- **References**:
  - `packages/harness/src/model/mailbox.ts`、`.claude/workflows/gaka-paint.js`、`packages/harness/src/usage.ts`
  - `docs/decisions/0003-official-sdks-for-major-providers.md`
  - https://code.claude.com/docs/en/workflows
