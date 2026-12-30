---
status: "accepted"
date: 2026-12-25
decision-makers: [Haruki Inaba, Claude]
consulted: []
informed: []
---

# 0005. 前の版に戻すかどうかは人が決め、比較の結果だけでは戻さない

<!-- 起票シグナル: S2,S4 -->

## Context and Problem Statement

描き直すたびに、Critic は土台にした版と新しい版を見比べる。「悪くなった」と出ても記録するだけで、次の描き直しは必ず最新の版から始まっていた。悪くなった版の上に描き重ねるのを避けるため、前の版に戻る手段が要る。戻すかどうかを、だれが、どの情報から決めるかを選ぶ必要があった。

## Decision Drivers

- 絵の好みを決めるのは人である。Critic の判断は、人の好みと一致するとは限らない
- 無人の実行（`--auto`）は、質問で止まらない
- どの版からどの版が生まれたかを、後からたどれる
- 何も指定しなければ、動作も記録も今までと変わらない

## Considered Options

- 人が選び、ハーネスは比較の結果だけでは戻さない
- 「悪くなった」と出たら、ハーネスが自動で戻す
- Painter が、描く前に自分で土台を選ぶ
- Critic が、次の土台も指定する

## Decision Outcome

Chosen option: "人が選び、ハーネスは比較の結果だけでは戻さない", because 比較は Critic の見立てであり、どちらの絵を残すかは好みを含む判断だから。to achieve 人の意図に沿った描き直し, accepting 無人の実行では、悪くなった版から続くことがあること。

- ターミナルでは「悪くなった」ときだけ尋ねる。`gaka note --base <番号>` と `gaka watch` のボタンからは、比較の結果に関係なく指定できる
- 指定が重なったら、後から届いたものを使う。ターミナルで答えを待つ間に届いた指示は、ターミナルの答えより優先する
- 戻しても反復の番号は進め、どの版も消さない。差分と比較の相手は、選んだ版にする
- 捨てた版に至る途中で人が出した指示は、選んだ版からの描き直しには引き継がない。Painter に渡らない指示を基準に、Critic が減点するのを防ぐため。残したい指示は、`--base` と一緒に書き直す
- 構図の大きな変更かどうかは、土台を決めてから、その版への修正指示で判定する。尋ねている間に別の版が指定されたら、その版の修正指示で判定し直す
- 最後の版が悪くなったら、完成とする版をターミナルで尋ねる。料金を払った結果を失わないよう、`session.json` と `cassette.json` は尋ねる前にも保存する

### Consequences

- Good, because 悪くなった版を捨てて、良かった版から描き直せる
- Good, because `session.json` の `base` と `baseBy` で、どの版からだれの判断で描き直したかが分かる
- Bad, because ターミナルから実行すると、悪くなるたびに答えを待って止まる
- Bad, because 同じ版と同じ修正指示から描き直すので、指示を添えないと似た絵になることがある
- Bad, because 実行のフォルダを `--from` に渡すと、完成とした版ではなく、最後の反復から始まる

### Confirmation

- `packages/harness/test/rewind.test.ts` が、選んだ版が Painter、差分、比較の土台になること、尋ねる相手がいなければ最新の版から続くこと、存在しない番号を拒否することを検査する
- `evals/suites/replay.json` の `person-goes-back-to-an-earlier-version` など5件が、記録した応答で同じ動作を検査する

## Pros and Cons of the Options

### 人が選び、ハーネスは比較の結果だけでは戻さない

- Good, because 好みの判断が人に残る
- Bad, because 人がいないと、悪くなった版を捨てられない

### 「悪くなった」と出たら、ハーネスが自動で戻す

- Good, because 無人でも、悪くなった版を捨てられる
- Bad, because Critic の見立てが、人の判断の代わりになる
- Bad, because 大きく変えた直後の粗い版を毎回捨てると、絵が進まない

### Painter が、描く前に自分で土台を選ぶ

- Good, because 呼び出しが増えない
- Bad, because 方針の判断と描く作業が、1つの応答に混ざる
- Bad, because 2版分の DSL を渡すので、入力が大きくなる

### Critic が、次の土台も指定する

- Good, because 絵を見比べた役が、そのまま決められる
- Bad, because 評価した役が次の方針も決めるので、見立てを疑う機会がない

## More Information

- **Confidence**: 中。記録した応答では確かめたが、実際のモデルで、戻した方が良い絵になるかは測っていない
- **Re-evaluation triggers**: Planner を描き直しのたびに呼ぶ段階で、Planner にも土台を選ばせるとき（計画の D4）。人の選択と Critic の見立てが、ほとんど一致すると分かった場合
- **References**:
  - `docs/plans/revision-loop.md`（描き直しの計画。D1〜D8）
  - `packages/harness/src/rewind.ts`、`packages/harness/src/session.ts`、`packages/harness/src/compare.ts`
