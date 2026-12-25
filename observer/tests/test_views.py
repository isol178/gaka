import json
from pathlib import Path

import pytest
from PIL import Image

from gaka_observer import change_bbox, crop, thumbnail, tones
from gaka_observer.cli import main
from gaka_observer.views import RatioBox


def test_thumbnail_keeps_aspect() -> None:
    out = thumbnail(Image.new("RGB", (1024, 512)), 256)
    assert out.size == (256, 128)


def test_tones_keep_big_shapes_and_drop_fine_detail() -> None:
    img = Image.new("RGB", (512, 256), (120, 130, 125))
    img.paste((250, 250, 240), (0, 0, 256, 256))
    img.paste((10, 10, 20), (384, 0, 512, 256))
    img.paste((0, 0, 0), (100, 100, 104, 104))  # a speck: gone when squinting
    out = tones(img)
    assert out.size == (128, 64)
    assert out.mode == "L"
    assert [out.getpixel((x, 26)) for x in (10, 25, 80, 120)] == [255, 255, 128, 0]
    assert {v for _, v in out.getcolors() or []} == {0, 128, 255}
    assert out.tobytes() == tones(img).tobytes()


def test_tones_of_a_picture_without_contrast_are_flat() -> None:
    img = Image.new("RGB", (64, 64), (120, 120, 120))
    img.paste((140, 140, 140), (0, 0, 32, 64))
    assert tones(img).getcolors() == [(64 * 64, 128)]


def test_crop_uses_ratios() -> None:
    out = crop(Image.new("RGB", (200, 100)), RatioBox(0.5, 0.5, 0.25, 0.5))
    assert out.size == (50, 50)


@pytest.mark.parametrize(
    "box",
    [RatioBox(1, 0.5, 0.2, 0.2), RatioBox(0.5, 1, 0.2, 0.2), RatioBox(1, 1, 0, 0)],
)
def test_crop_at_far_edge_is_never_empty(box: RatioBox, tmp_path: Path) -> None:
    out = crop(Image.new("RGB", (200, 100)), box)
    assert out.width >= 1
    assert out.height >= 1
    out.save(tmp_path / "edge.png")  # an empty crop raises here


def test_cli_observe_writes_requested_views(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    before = tmp_path / "before.png"
    after = tmp_path / "after.png"
    a = Image.new("RGB", (100, 100), (255, 255, 255))
    a.save(before)
    b = a.copy()
    b.paste((0, 0, 0), (10, 20, 30, 60))
    b.save(after)
    args = ["observe", str(after), str(tmp_path / "out"), "--thumbnail", "--max-side", "50"]
    args += ["--tones"]
    args += ["--focus", "1", "1", "0.2", "0.2", "--previous", str(before)]
    assert main(args) == 0
    data = json.loads(capsys.readouterr().out)
    assert set(data) == {"metrics", "thumbnail", "tones", "focus", "changed_region", "changed"}
    assert data["changed_region"] == {"x": 0.1, "y": 0.2, "w": 0.2, "h": 0.4}
    with Image.open(data["thumbnail"]) as t:
        assert t.size == (50, 50)
    with Image.open(data["changed"]) as c:
        assert c.size == (20, 40)


def test_change_bbox_finds_modified_region() -> None:
    a = Image.new("RGB", (100, 100), (255, 255, 255))
    b = a.copy()
    b.paste((0, 0, 0), (10, 20, 30, 60))
    assert change_bbox(a, b) == RatioBox(0.1, 0.2, 0.2, 0.4)
    assert change_bbox(a, a.copy()) is None


def test_change_bbox_rejects_size_mismatch() -> None:
    with pytest.raises(ValueError, match="size mismatch"):
        change_bbox(Image.new("RGB", (2, 2)), Image.new("RGB", (3, 3)))


def test_cli_metrics_outputs_json(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = tmp_path / "x.png"
    Image.new("RGB", (8, 8), (255, 255, 255)).save(path)
    assert main(["metrics", str(path)]) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["luminance_mean"] == 1.0
