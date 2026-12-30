#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""
新規 ADR をテンプレートから生成する。

使い方:
    uv run --no-project scripts/new_adr.py "use-iam-db-auth"
    uv run --no-project scripts/new_adr.py "use-iam-db-auth" --title "Use IAM authentication for DB access"
    uv run --no-project scripts/new_adr.py "use-iam-db-auth" --signals S1,S2 --decision-makers "Haruki,Claude"

オプション:
    --decisions-dir   ADR の格納先(デフォルト: docs/decisions)
    --title           タイトル文字列(省略時は slug から生成)
    --signals         該当する起票シグナル(カンマ区切り、例: S1,S2)
    --decision-makers 決定者(カンマ区切り、デフォルト: "Agent (via Claude Code)")
    --status          ステータス(デフォルト: accepted)
    --supersedes      覆す既存 ADR の ID(例: 20260115-use-iam-db-auth)。旧形式の番号も可(例: 3)

スクリプトの動作:
1. 実行日と slug から ID(YYYYMMDD-<slug>)を決定
2. assets/adr-template.md を読み込み、プレースホルダーを置換
3. <decisions-dir>/YYYYMMDD-<slug>.md として書き出し
4. supersedes が指定された場合、対象の旧 ADR の status を superseded by <新 ADR の ID> に更新
"""

import argparse
import re
import sys
from datetime import date
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
SKILL_DIR = SCRIPT_DIR.parent
TEMPLATE_PATH = SKILL_DIR / "assets" / "adr-template.md"


def make_adr_id(slug: str, today: date) -> str:
    """ADR の ID(拡張子を除いたファイル名)を返す。

    既存 ADR を数えずに決まるため、並行するブランチ間で調整しなくても衝突しない。
    """
    return f"{today:%Y%m%d}-{slug}"


def find_adr(decisions_dir: Path, ref: str) -> Path:
    """ID・ファイル名・旧形式の番号のいずれかから既存 ADR を特定する。

    見つからない場合と、複数の ADR に該当する場合は ValueError を送出する。
    """
    stem = Path(ref).name.removesuffix(".md")
    exact = decisions_dir / f"{stem}.md"
    if exact.is_file():
        return exact

    if re.fullmatch(r"\d{1,4}", stem):
        matches = sorted(decisions_dir.glob(f"{int(stem):04d}-*.md"))
        if len(matches) == 1:
            return matches[0]
        if matches:
            names = ", ".join(m.stem for m in matches)
            raise ValueError(
                f"番号 {ref} の ADR が複数あります。ID で指定してください: {names}"
            )

    raise ValueError(f"supersedes 対象の ADR {ref!r} が {decisions_dir} に見つかりません")


def slug_to_title(slug: str) -> str:
    """slug からタイトルを生成する(単純な変換)。

    例: 'use-iam-db-auth' -> 'Use Iam Db Auth'
    通常は --title で指定することが望ましい。
    """
    return " ".join(word.capitalize() for word in slug.split("-"))


def render_template(
    template: str,
    *,
    title: str,
    status: str,
    decision_makers: str,
    signals: str,
    supersedes: str | None,
    today: date,
) -> str:
    """テンプレートのプレースホルダーを置換する。"""
    rendered = template
    rendered = rendered.replace("{STATUS}", status)
    rendered = rendered.replace("{DATE}", today.isoformat())
    rendered = rendered.replace("{DECISION_MAKERS}", decision_makers)
    rendered = rendered.replace("{TITLE}", title)
    rendered = rendered.replace("{SIGNALS}", signals or "未指定")

    # supersedes が指定されたら front matter に挿入
    # \n---\n の最初の出現 = front matter の閉じ区切り（先頭の --- には前の \n がないため）
    if supersedes is not None:
        rendered = re.sub(
            r'\n(---)\n',
            f'\nsupersedes: "{supersedes}"\n\\1\n',
            rendered,
            count=1,
        )

    return rendered


def update_superseded_adr(target: Path, new_id: str) -> Path | None:
    """旧 ADR の status を superseded by <新 ADR の ID> に書き換える。"""
    content = target.read_text(encoding="utf-8")
    new_status = f'"superseded by {new_id}"'

    # front matter 内の status 行を置換（引用符の有無を問わず、行全体を書き換える）
    new_content, n_replacements = re.subn(
        r'^status:.*$',
        f"status: {new_status}",
        content,
        count=1,
        flags=re.MULTILINE,
    )

    if n_replacements == 0:
        print(
            f"Warning: {target.name} の status 行を見つけられませんでした。手動で更新してください。",
            file=sys.stderr,
        )
        return None

    target.write_text(new_content, encoding="utf-8")
    return target


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="新規 ADR を生成する")
    parser.add_argument("slug", help="ファイル名に使う slug(英小文字とハイフン)")
    parser.add_argument(
        "--decisions-dir",
        default="docs/decisions",
        help="ADR の格納先(デフォルト: docs/decisions)",
    )
    parser.add_argument("--title", help="タイトル文字列(省略時は slug から生成)")
    parser.add_argument(
        "--signals", default="", help="該当する起票シグナル(カンマ区切り、例: S1,S2)"
    )
    parser.add_argument(
        "--decision-makers",
        default="Agent (via Claude Code)",
        help="決定者(カンマ区切り)",
    )
    parser.add_argument("--status", default="accepted", help="ステータス(デフォルト: accepted)")
    parser.add_argument(
        "--supersedes",
        default=None,
        help="覆す既存 ADR の ID(例: 20260115-use-iam-db-auth)。旧形式の番号も可(例: 3)",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    # slug の妥当性チェック
    if not re.match(r"^[a-z0-9][a-z0-9-]*$", args.slug):
        print(
            f"Error: slug は英小文字・数字・ハイフンのみで、先頭は英小文字または数字にしてください: {args.slug!r}",
            file=sys.stderr,
        )
        return 1

    decisions_dir = Path(args.decisions_dir)
    decisions_dir.mkdir(parents=True, exist_ok=True)

    if not TEMPLATE_PATH.exists():
        print(f"Error: テンプレートが見つかりません: {TEMPLATE_PATH}", file=sys.stderr)
        return 1

    today = date.today()
    adr_id = make_adr_id(args.slug, today)
    output_path = decisions_dir / f"{adr_id}.md"
    if output_path.exists():
        print(
            f"Error: 既に存在します。別の決定であれば、slug を具体的にしてください: {output_path}",
            file=sys.stderr,
        )
        return 1

    superseded: Path | None = None
    if args.supersedes is not None:
        try:
            superseded = find_adr(decisions_dir, args.supersedes)
        except ValueError as e:
            print(f"Error: {e}", file=sys.stderr)
            return 1

    title = args.title if args.title else slug_to_title(args.slug)

    template = TEMPLATE_PATH.read_text(encoding="utf-8")
    content = render_template(
        template,
        title=title,
        status=args.status,
        decision_makers=args.decision_makers,
        signals=args.signals,
        supersedes=superseded.stem if superseded else None,
        today=today,
    )

    output_path.write_text(content, encoding="utf-8")
    print(f"Created: {output_path}")

    if superseded is not None:
        updated = update_superseded_adr(superseded, adr_id)
        if updated:
            print(f"Updated (superseded): {updated}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
