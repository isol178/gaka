---
status: "accepted"
date: 2026-12-29
decision-makers: [Haruki Inaba, Claude]
consulted: []
informed: []
---

# 0010. 画面から始める実行は手元の PC だけで、1件ずつ子プロセスで描く

<!-- 起票シグナル: S3,S4,S5 -->

## Context and Problem Statement

`gaka serve` の画面から描き始められるようにする（`docs/plans/web-ui.md` の P3）。描画のループはモデルの応答を待つ間も、観察（Python）と描画で CPU を使う。ループをサーバーと同じプロセスで動かすか、別のプロセスに分けるかと、誰がどこから使えるようにするかを決める必要があった。料金がかかる呼び出しを、ページのボタン1つで始められるようになるためである。

## Decision Drivers

- 描いている間も履歴や書き出しのページが応答する
- 実行が異常終了しても、サーバーと他のページは動き続ける
- 料金がかかる実行を見落としたまま始めたり、重ねて始めたりしない
- API キーの値をページに出さない。手元の PC の外から操作させない
- ターミナルの `gaka paint` と、準備、保存、止め方を共有する

## Considered Options

- 実行ごとに子プロセスで描き、サーバーが質問と答えを中継する
- サーバーのプロセスの中で `runSession` を呼ぶ
- 画面はターミナル用のコマンドを出すだけにし、描き始めはターミナルで行う

## Decision Outcome

Chosen option: "実行ごとに子プロセスで描き、サーバーが質問と答えを中継する", because 描いている間もページが応答し、実行が異常終了してもサーバーが動き続けるから。to achieve 画面から描き始め、止められること, accepting 子プロセスとのやり取りと、そのテストが増えること。

- 子プロセスは `packages/harness/src/serve/paint-child.ts`。準備と保存は `run.ts` の `preparePaint` と `runPaint` で、`gaka paint` と同じ処理を使う
- 画面から同時に動かせるのは1件だけにする。ターミナルからの実行は制限しない
- 予算の上限がない実行は始めない。ただし、すべての役割が Claude Code の workflow のときは、費用が分からず、予算を超えたかを判定できないので、上限を求めない（[0009](0009-claude-code-workflow-as-model.md)）
- 質問には番号を付け、いま聞いている質問と実行への答えだけを子プロセスに渡す
- 「区切りのよいところで止める」は `AbortSignal` で伝え、ターミナルの Ctrl+C と同じ仕組みにする。「今すぐ止める」は子プロセスを終了し、履歴には「中断」と出す。サーバーとの接続が切れたら、子プロセスは区切りのよいところで止まる
- サーバーは `127.0.0.1` だけで待ち受け、`Host` が `127.0.0.1` か `localhost` のリクエストだけに答える。書き込みは JSON で、`Origin` がこのサーバーのものに限る。ページには API キーが設定されているかと、足りない環境変数の名前だけを送る
- ページが指定できるのは画面に出している項目だけにする。実行のフォルダは常に `runs/` の下に新しく作り、画風メモのファイルや描き直しの元はパスで受け取らない

### Consequences

- Good, because 描画の負荷がサーバーの応答に影響しない
- Good, because ターミナルと画面で、止まり方と保存される記録が同じになる
- Good, because 子プロセスが異常終了しても、履歴には中断として残り、サーバーはそのまま使える
- Bad, because 子プロセスの起動のたびに `tsx` で読み込み直すので、描き始めが少し遅れる
- Bad, because ページを閉じても実行は続く。予算の上限と、反復の上限で止まる
- Bad, because 手元の PC の外から使うには、認証と API キーの扱いから設計し直す必要がある

### Confirmation

- `packages/harness/test/paint-runs.test.ts` が、実際の子プロセスで、計画の承認、古い答えと二重の開始の拒否、2種類の停止、完成までを検査する
- `packages/harness/test/serve.test.ts` が、キーの値を返さないこと、予算のない開始と他のサイトからの開始を断ることを検査する
- `evals/suites/replay.json` の `stopped-before-the-plan` と `stopped-after-first-iteration` が、区切りのよいところで止まることを検査する

## Pros and Cons of the Options

### 実行ごとに子プロセスで描き、サーバーが質問と答えを中継する

- Good, because サーバーと実行が互いに影響しない
- Bad, because メッセージの型と、接続が切れたときの扱いを決める必要がある

### サーバーのプロセスの中で `runSession` を呼ぶ

- Good, because 質問をそのまま関数で受け渡せる
- Bad, because 観察と描画の間、ページの応答が遅れる
- Bad, because 実行の例外や無限待ちが、サーバーごと止める

### 画面はターミナル用のコマンドを出すだけにし、描き始めはターミナルで行う

- Good, because 料金がかかる操作を画面に置かずに済む
- Bad, because 計画の承認や版の選択のたびに、ターミナルとページを行き来する
