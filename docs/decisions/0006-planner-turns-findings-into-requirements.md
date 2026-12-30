---
status: "accepted"
date: 2026-12-25
decision-makers: [Haruki Inaba, Claude]
consulted: []
informed: []
---

# 0006. 描き直しのたびに Planner が指摘を要件に直し、Critic が確かめる

<!-- 起票シグナル: S2,S4 -->

## Context and Problem Statement

Critic の修正指示はそのまま Painter に渡っていた。指摘は目に見えた症状なので、同じ原因から出た指摘がばらばらに直され、的外れな指摘を退ける役割もなかった。直ったかどうかも、次の講評の文面から推測するしかなかった。指摘を受けてから描き直すまでの間に、何を直すかを決める段階が要る。それをどの役割がどのように行うかを決める必要があった。

## Decision Drivers

- 指摘の奥にある要求を読み取り、確かめられる条件にしてから描く
- 人の指示が途中で抜け落ちない
- 指摘から結果までを、後からたどれる
- モデルに求めるのはテキストの JSON だけ（モデル非依存）
- Planner が使えないときも、料金を払った実行を止めない

## Considered Options

- Planner が描き直しのたびに要件を決め、Critic が要件ごとに確かめる
- Critic が、講評と一緒に要件まで書く
- 今までどおり、Critic の修正指示を Painter に直接渡す
- 比較が「悪くなった」か「引き分け」のときだけ、Planner を呼ぶ

## Decision Outcome

Chosen option: "Planner が描き直しのたびに要件を決め、Critic が要件ごとに確かめる", because 問題を見つける役割、対応を決める役割、描く役割が分かれ、的外れな指摘を退けることも、直ったかを確かめることもできるから。to achieve 指摘の取捨選択と、結果の追跡, accepting 描き直し1回につき Planner の呼び出しが1回増えること。

- 要件には満たすべき状態と確かめ方だけを書かせる。描き方は Painter が決める
- 指摘と要件の番号はハーネスが付け、実行を通して重複させない。対応の漏れ、人の指示の見送りや後回し、件数の超過は理由を添えて再試行させる
- 要件は1回3件まで。人の指示から出た要件は数えず、必ず `must` にする
- 続けて2回満たされなかった要件は同じ文面では出させない
- 指摘と残っている要件は確認結果と未達の回数も含めて版ごとに持つ。前の版に戻したら、その版の時点の状態で決めさせる。続きから描く `--from` にも引き継ぐ
- Planner が前の版に戻すときは、離れる版を描くときに人が出した指示も引き継ぐ。人が戻すときと違い、指示を書き直す機会がないから
- Planner が選べるのは今の版と、その土台になった版だけ。人が版を選んだとき、または Critic が「良くなった」と判断したときは選べない
- Planner の判断中や、人への確認中に新しい指示が届いたら、要件を決め直させる
- 人の指示は必ず採用させる。ただし、後から別の指示が届いたときは食い違う古いほうを見送れる
- Planner が拒否するか、使える応答を返さないか、呼び出しに失敗したら、Critic の修正指示を直接渡して続ける。その回に届いた人の指示は次の Planner にも渡す
- Critic が要件の確認を正しく返せないまま再試行が尽きたら、講評の本体を使い、答えのない要件は未達、絵は未完成として続ける。描き終えて料金も払った絵を捨てないため
- 予算は Planner を呼ぶ前と、要件が決まって Painter を呼ぶ前の2回確かめる
- セッションの設定 `requirements` で有効にする。`gaka paint` では標準で有効とし、Planner を指定しなければ Painter と同じプロファイルを使う。`--no-planner` で外せる

### Consequences

- Good, because 指摘 → 要求 → 要件 → 確認結果のつながりが、`session.json`、`recap.md`、見守りページに残る
- Good, because 後回しにした指摘と、満たせなかった要件が次の描き直しで失われない
- Good, because 設定を有効にしなければ、既存のカセットとライブ評価の動作は変わらない
- Bad, because `gaka paint` の費用と時間が、Planner の分だけ増える。以前は `--planner` を付けない限り呼ばれなかった
- Bad, because Planner の解釈がずれると、Critic や人の意図と違う絵になりうる。人の指示の原文は Painter と Critic にも渡して抑える
- Bad, because Critic の応答に項目が増え、小さいモデルでは再試行が増える可能性がある

### Confirmation

- `packages/harness/test/requirements.test.ts` が、対応の漏れなどの検査、番号の付け方、後回しと未達の引き継ぎ、Planner が使えないときの動作、予算を検査する
- `evals/suites/replay.json` の `findings-share-one-need` など14件が、記録した応答で同じ動作を検査する
- 絵が良くなるかはまだ確かめていない。計画の「効果を確かめる」段階で、直接渡す場合と人が比べる

## Pros and Cons of the Options

### Planner が描き直しのたびに要件を決め、Critic が要件ごとに確かめる

- Good, because 同じ原因の指摘を1つの要求にまとめられる
- Bad, because 呼び出しと、守らせる規則が増える

### Critic が、講評と一緒に要件まで書く

- Good, because 呼び出しが増えない
- Bad, because 問題を見つける役割と対応を決める役割が同じで、的外れな指摘を退ける役割がない

### 今までどおり、Critic の修正指示を Painter に直接渡す

- Good, because 一番安く、仕組みも単純
- Bad, because 指摘が症状のまま直され、直ったかを確かめる段階もない

### 比較が「悪くなった」か「引き分け」のときだけ、Planner を呼ぶ

- Good, because 良くなっている間は費用が増えない
- Bad, because 良くなっている間も、指摘の取捨選択は必要である

## More Information

- **Confidence**: 中。記録した応答では確かめたが、実際のモデルでの効果と費用は測っていない
- **Re-evaluation triggers**: 直接渡す場合との比較で、Planner を通した絵が選ばれなかった場合。Planner が指摘を言い換えるだけになっている場合。検査による再試行が目立つ場合
- **References**:
  - `docs/plans/revision-loop.md`（描き直しの計画。D4、D9〜D17）
  - `docs/decisions/0005-person-decides-when-to-go-back.md`（人による巻き戻し。人の選択はこの ADR でも最優先とする）
  - `packages/harness/src/requirements.ts`、`packages/harness/schema/requirements.schema.json`
