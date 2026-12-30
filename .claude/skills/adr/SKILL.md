---
name: adr
description: コードを読むだけでは "なぜそうなっているか" を復元できない技術判断を ADR (Architecture Decision Record) として MADR 4.0.0 形式で記録する。ユーザーが「ADRを書いて」「決定を残して」「なぜこうしたか記録したい」と言った時、または非自明な技術選定・アーキテクチャ判断を行った/検出した時に使用する。DB認証方式の変更、ライブラリ固有の制約への対応、意図的な分離設計、複数の合理的な代替案からの選択など、半年後の自分や新メンバーがコードを見て困惑するような判断は対象。バグ修正やリファクタリングなど自明な変更には使わない。
---

# ADR (Architecture Decision Record) 起票

将来の開発者(6ヶ月後の自分を含む)が **コード・設定・コミットメッセージだけを読んでも why を復元できない判断** を `docs/decisions/YYYYMMDD-slug.md` に記録する。

ADR の目的は文書を作ることではなく、**判断の理由(why)を残すこと** である。コードから明らかに読み取れる決定は記録しない。記録すると、重要な ADR が埋もれる。本スキルは [MADR 4.0.0](https://adr.github.io/madr/) を採用し、Y-statement (Zdun et al.) の考え方を取り入れている。

## 判定軸

ADR を書くべきかは、次の1つの問いで判断する:

> このコードを6ヶ月後の自分や新メンバーが見て、**なぜこの実装になっているかを、推測ではなく根拠を示して説明できるか?**

- Yes → ADR 不要(コードから理由が分かる)
- No → ADR 起票候補(why が失われるおそれがある)

「重要だから」「大きい変更だから」では起票しない。**小さくても why が失われる判断は記録し、大きくても自明な判断は記録しない**。

## 起票シグナル(概要)

以下のいずれかに該当すれば起票候補。詳細・具体例・失敗シナリオは `references/signals.md` を参照する。

- **S1. 自然なデフォルトの放棄** — フレームワーク/言語の "普通の使い方" を意図的に避けた
- **S2. 非自明な技術制約への対応** — ライブラリ/ランタイム固有の落とし穴を回避するための設計
- **S3. 意図的な分離・抽象化** — 「なぜここだけ別扱い?」という疑問の答えがコードから分からない構造
- **S4. トレードオフを伴う代替案からの選択** — 選ばなかった案にもメリットがあった
- **S5. アーキテクチャ上重要な要件 (ASR) への対応** — セキュリティ・可用性・性能などの非機能要件
- **S6. 既存 ADR を覆す/修正する判断** — 必ず Supersede 処理

「これは ADR 対象か?」という具体的な判断に迷ったら `references/signals.md` を読む。`references/antipatterns.md` には「ADR ではないもの」の例をまとめてある。

## 自発起票とユーザー確認のフロー

エージェントは、次のいずれかの場合に起票の手順を始める:

- **明示依頼**: ユーザーが「ADR を書いて」「決定を残して」と指示した
- **自発検出**: コード変更中に S1〜S6 のシグナルを検出した

**自発検出の場合は、必ずユーザーに確認する**。承認を得る前に書き始めない。検出を伝えるときは、該当するシグナルと、why が失われると何が起きるかを具体的に示す。

```
例:
「DB 接続を IAM 認証に変更しました。これは S1 (自然なデフォルトの放棄) と
 S2 (非自明な技術制約: パスワード認証では Lambda 環境で接続プールが正しく動作しない) に
 該当します。半年後にこの判断の why が失われると、運用中に "シンプル化" の名目で
 パスワード認証に戻されるリスクがあります。ADR として起票してよいですか?」
```

## 起票手順

### 1. 判定軸チェック

着手前に次の点を確認する:

1. このコードを6ヶ月後の自分が見て、why を即座に説明できるか?
2. 新メンバーがこのコードを読んで、別の "自然な" 書き方に直そうとする可能性があるか?
3. どのシグナル(S1〜S6)に該当するか? (複数該当する場合はすべて列挙し、`--signals` に渡す)

1 が Yes かつ 2 が No なら起票不要。それ以外なら次へ。

### 2. 情報の収集

下書きに必要な情報を集める。**制約の出所(URL、Issue、実験ログ)を必ず引用元として明記する**こと。「なんとなく」「経験上」は不可。

- **Context**: 決定が必要になった背景(具体的な課題、制約、前提条件)
- **Decision Drivers**: 判断の決め手になった要因 — 性能要件、コスト制約、運用要件、セキュリティ要件など
- **Considered Options**: 検討した代替案(最低2案を推奨)
- **Pros/Cons**: 各案の良い点と悪い点
- **Confirmation**: 決定がコードベースで守られていることを検証する方法

### 3. 新規 ADR の作成

ID の決定とテンプレートの展開はスクリプトで自動化する。**プロジェクトルートを作業ディレクトリ**にして実行する（`docs/decisions/` はここに作成される）。スクリプトは本スキルに付属しており、`SKILL.md` があるディレクトリ（例: `.claude/skills/adr`）を `<skill-dir>` として絶対パスで実行する:

```bash
uv run --no-project <skill-dir>/scripts/new_adr.py "use-iam-db-auth" \
  --title "Use IAM authentication for DB access" \
  --signals "S1,S2" \
  --decision-makers "Haruki, Agent (via Claude Code)"
```

スクリプトファイルを Read する必要はない — 必要な情報は以下のオプション一覧にすべて書いてある:

| オプション | 既定値 | 説明 |
|---|---|---|
| `--title` | slug から自動生成（分かりにくいタイトルになりやすい） | **必ず明示する**。現在形の動詞＋ドメイン用語 |
| `--signals` | `""` | 判定軸チェックで特定したシグナル番号（カンマ区切り） |
| `--decision-makers` | `"Agent (via Claude Code)"` | 判断者（ユーザー名が分かれば追記する） |
| `--decisions-dir` | `docs/decisions` | ADR の格納先（デフォルトで十分） |
| `--status` | `accepted` | `proposed` / `rejected` / `deprecated` も指定可 |
| `--supersedes` | なし | 既存 ADR を覆す場合の旧 ADR の ID（例: `20260115-use-iam-db-auth`）。旧形式の番号（例: `3`）も指定可 |

スクリプトは `docs/decisions/YYYYMMDD-use-iam-db-auth.md`（`YYYYMMDD` は実行日）に MADR 4.0.0 テンプレート(`assets/adr-template.md`)を展開する。

**ADR の ID** は、拡張子を除いたファイル名（`YYYYMMDD-slug`）とする。他の文書やコードから参照するときも、この ID を省略せずに書く。連番は、並行するブランチで同じ番号が付くため使わない。既存の ADR が連番（`NNNN-slug.md`）でも、新しい ADR は日付の形式で作成し、既存のファイルは改名しない。

テンプレート各セクションの記述ガイドは `references/madr-template.md` を参照する。

### 4. 既存 ADR との整合 (Supersede)

新しい判断が既存 ADR を覆す場合:

1. **新 ADR**: front matter に `supersedes: "<旧 ADR の ID>"` を追加し、`More Information` で経緯を説明
2. **旧 ADR**: front matter の `status` を `superseded by <新 ADR の ID>` に書き換える。**本文は immutability 原則(記録済みの内容を変更しない)に従い、書き換えない**(当時の経緯を残すため)

### 5. 品質ゲート

提出前に検証スクリプトを実行する（プロジェクトルートから実行）:

```bash
uv run <skill-dir>/scripts/validate_adr.py docs/decisions/YYYYMMDD-use-iam-db-auth.md
```

このスクリプトは以下を機械的にチェックする:
- front matter の妥当性(`status`, `date`, `decision-makers` 必須)
- 必須セクションの存在(Context and Problem Statement / Decision Drivers / Considered Options / Decision Outcome / Consequences)
- タイトル行の存在と形式
- Context and Problem Statement が空でない
- Decision Drivers にプレースホルダーでない項目が最低1つある
- Considered Options が最低2項目
- Decision Outcome にプレースホルダーが残っていない
- Consequences に "Bad, because" が最低1項目

以下は **error ではなく warning** として報告される（スクリプトは exit 0 で通過するが、本スキルでは **記述を強く推奨する**）:
- 起票シグナルコメント（`<!-- 起票シグナル: ... -->`）
- Confirmation セクション
- More Information に Confidence の記載

warning が残っている場合は、該当箇所を追記する。`uv run <skill-dir>/scripts/validate_adr.py --strict docs/decisions/YYYYMMDD-use-iam-db-auth.md` でエラーが出ないことを品質の目安とする。

機械的にチェックできない品質基準(出所の妥当性、Confirmation の実効性、inverted pyramid 文体)は人間/エージェントの目視確認による。チェックリストは `references/madr-template.md` の末尾にある。

### 6. ユーザーへの提示

作成した ADR をユーザーに提示し、承認を得る。承認後、**関連するコード変更と同じコミット/PR に含める** ことを推奨する(コードと判断の記録を一緒にレビューできるため)。

## 禁止事項

- 既存 ADR を **削除または変更** すること。変更してよいのは status だけとする(immutability 原則)
- 新しい ADR に連番を付けること、既存 ADR を改名すること
- Context や代替案を省略すること
- 制約の出所を「なんとなく」「経験上」で済ませること
- 1つの ADR に複数の独立した決定を書くこと(複数フェーズの判断は分割する)

## 参考資料の索引

- `references/signals.md` — 起票シグナル S1〜S6 の詳細、失敗シナリオ、具体例
- `references/madr-template.md` — MADR 4.0.0 各セクションの記述ガイドと品質チェックリスト
- `references/antipatterns.md` — 「ADR ではないもの」の代表例と理由
- `references/bibliography.md` — 出典・参考文献(Nygard, Zdun, Fowler, AWS, Azure 他)
- `assets/adr-template.md` — MADR 4.0.0 テンプレート本体(`new_adr.py` が読む)
- `scripts/new_adr.py` — ID の決定とテンプレートの展開
- `scripts/validate_adr.py` — フォーマット検証
